import assert from 'node:assert/strict';
import test from 'node:test';
import { createTerrainHeightSampler } from '../js/terrainHeight.js';
import { RAIN_MAX_PARTICLES, rainIntensity, rainParticleCount, rainDropHeight, createRainField } from '../js/rainField.js';

function makeTerrain({ gridSize = 16, size = 1000, heightFn = (x, z) => 200 + 0.18 * x + 0.08 * z } = {}) {
    const n = gridSize + 1;
    const positions = new Float32Array(n * n * 3);
    for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
            const u = c / gridSize, v = r / gridSize;
            const x = (u - 0.5) * size, z = (v - 0.5) * size;
            const i = (r * n + c) * 3;
            positions[i] = x;
            positions[i + 1] = heightFn(x, z);
            positions[i + 2] = z;
        }
    }
    return { positions, sampler: createTerrainHeightSampler(positions, gridSize, size), size };
}

// 可复现的线性同余随机数
function lcg(seed = 123456789) {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

test('5C: 雨强 0/8/25/60 粒子数线性分档且 0 时无粒子', () => {
    assert.equal(rainParticleCount(0), 0);
    assert.equal(rainParticleCount(-5), 0);
    const c8 = rainParticleCount(8), c25 = rainParticleCount(25), c60 = rainParticleCount(60);
    assert.equal(c8, 1600);
    assert.equal(c25, 5000);
    assert.equal(c60, RAIN_MAX_PARTICLES);
    assert.ok(c8 < c25 && c25 < c60);
    assert.ok(rainIntensity(8) < rainIntensity(25) && rainIntensity(25) < rainIntensity(60));
    assert.equal(rainIntensity(120), 1);
    assert.ok(rainDropHeight(5000, 2450) >= 120);
    assert.ok(rainDropHeight(2400, 2450) >= 120);
});

test('5C: 初始粒子全部位于地形范围内且 y ≥ 对应地表高 + 余量（贴地率 100%）', () => {
    const { sampler, size } = makeTerrain();
    const field = createRainField({ count: 300, size, sampler, dropHeight: 300, margin: 2, rng: lcg(42) });
    const st = field.stats();
    assert.equal(st.count, 300);
    assert.equal(st.checked, 300);
    assert.equal(st.groundRate, 1);
    assert.equal(st.inBoundsRate, 1);
    assert.ok(st.minClearance >= 2 - 1e-6);
    // 逐粒子独立复核
    for (let i = 0; i < field.count; i++) {
        const x = field.positions[i * 3], y = field.positions[i * 3 + 1], z = field.positions[i * 3 + 2];
        assert.ok(Math.abs(x) <= size / 2 && Math.abs(z) <= size / 2);
        const g = sampler.sample(x, z);
        assert.ok(g !== null && y >= g + 2 - 1e-6);
    }
});

test('5C: 连续下落 600 帧：粒子落地即重生、不穿地、不出界，贴地率始终 100%', () => {
    const { sampler, size } = makeTerrain();
    const field = createRainField({ count: 200, size, sampler, dropHeight: 300, margin: 2, rng: lcg(7) });
    let totalRespawns = 0;
    for (let f = 0; f < 600; f++) {
        totalRespawns += field.step(0.016, 1.0, { x: 15, z: 8 });
        if (f % 50 === 0 || f === 599) {
            const st = field.stats();
            assert.equal(st.groundRate, 1, `frame ${f} 贴地率`);
            assert.equal(st.inBoundsRate, 1, `frame ${f} 范围率`);
            assert.ok(st.minClearance >= -1e-6, `frame ${f} 最小余量 ${st.minClearance}`);
        }
    }
    assert.equal(totalRespawns, field.respawnCount);
    assert.ok(totalRespawns > 0, '600 帧内应有粒子落地重生');
});

test('5C: 5B 局部形变抬高地面后 refreshGround 把粒子重新贴到新地表（不穿地）', () => {
    const { positions, sampler, size } = makeTerrain({ heightFn: () => 100 });
    const field = createRainField({ count: 150, size, sampler, dropHeight: 250, margin: 2, rng: lcg(99) });
    for (let f = 0; f < 30; f++) field.step(0.016, 1.0);
    assert.equal(field.stats().groundRate, 1);

    // 模拟 5B writeMeshArrays：原地抬高整个地形 +180
    for (let i = 1; i < positions.length; i += 3) positions[i] += 180;
    // 未刷新前，贴地统计用实时采样器能看出部分粒子已低于新地表
    assert.ok(field.stats().groundRate < 1);
    const res = field.refreshGround();
    assert.ok(res.lifted > 0, '应有粒子被抬到新地表上方');
    const st = field.stats();
    assert.equal(st.groundRate, 1);
    assert.equal(st.inBoundsRate, 1);
    assert.ok(st.minClearance >= 2 - 1e-6);

    // 恢复原始地形（降低地面）后刷新，粒子仍在空中正常下落
    for (let i = 1; i < positions.length; i += 3) positions[i] -= 180;
    const res2 = field.refreshGround();
    assert.equal(res2.lifted, 0);
    assert.equal(field.stats().groundRate, 1);
    // 继续下落仍不穿地
    for (let f = 0; f < 200; f++) field.step(0.016, 1.0);
    assert.equal(field.stats().groundRate, 1);
});

test('5C: 雨滴统一全局生成高度——顶面由整块地形最高点决定，不随局部海拔浮动', () => {
    // 水平方向明显起坡：x=-500 地面约 25，x=+500 地面约 375
    const { sampler, size } = makeTerrain({ heightFn: (x) => 200 + 0.35 * x });
    const dh = 300, margin = 2;
    const field = createRainField({ count: 300, size, sampler, dropHeight: dh, margin, rng: lcg(2026) });
    assert.ok(Math.abs(field.maxGroundY - 375) < 1e-3, `maxGroundY=${field.maxGroundY}`);
    assert.ok(Math.abs(field.topY - (375 + margin + dh)) < 1e-3, `topY=${field.topY}`);
    // 初始播满整列：所有粒子都不超过统一顶面，且仍在当地地表上方余量之上
    for (let i = 0; i < field.count; i++) {
        const x = field.positions[i * 3], y = field.positions[i * 3 + 1], z = field.positions[i * 3 + 2];
        const g = sampler.sample(x, z);
        assert.ok(y <= field.topY + 1e-4, `初始 y=${y} 超过统一顶面 ${field.topY}`);
        assert.ok(y >= g + margin - 1e-6);
    }
    // 落地重生：无论低地还是山顶，重生高度都落在同一全局顶部区间 [topY-0.12dh, topY]
    for (let i = 0; i < field.count; i++) {
        field.spawn(i, true);
        const y = field.positions[i * 3 + 1];
        assert.ok(y >= field.topY - 0.12 * dh - 1e-4 && y <= field.topY + 1e-4,
            `重生 y=${y} 不在统一顶部区间 [${field.topY - 0.12 * dh}, ${field.topY}]`);
    }
    assert.equal(field.stats().groundRate, 1);
});

test('5C: 无采样器时退化为平地仍保持粒子在范围内且不抛错', () => {
    const field = createRainField({ count: 100, size: 500, sampler: null, dropHeight: 200, margin: 2, rng: lcg(5) });
    assert.equal(field.stats().groundRate, 1);
    field.step(0.016, 1.2, { x: 15, z: 8 });
    assert.equal(field.stats().groundRate, 1);
    assert.equal(field.step(0, 1), 0);
    assert.ok(field.step(0.016, 1) >= 0);
    assert.equal(field.stats().groundRate, 1);
});
