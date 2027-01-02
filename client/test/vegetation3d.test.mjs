import assert from 'node:assert/strict';
import test from 'node:test';
import { createTerrainHeightSampler } from '../js/terrainHeight.js';
import { sampleScalarBilinear } from '../js/patchProfile.js';
import {
    VEG_MAX_COUNT, VEG_MAX_SLOPE_DEG, VEG_CIRCLE_MARGIN,
    vegetationMaxCountForRadius, sampleCircleTreeSites, treeShapeForIndex, vegetationShapeCounts,
    vegetationTreeCount, computeTreeTransforms, writeTreeMatrices
} from '../js/vegetation3d.js';

function makeMeshLike({ gridSize = 24, size = 4000, heightFn = (x, z) => 120 + 0.15 * x - 0.08 * z } = {}) {
    const n = gridSize + 1;
    const positions = new Float32Array(n * n * 3);
    const slopeDeg = new Float32Array(n * n);
    for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
            const u = c / gridSize, v = r / gridSize;
            const x = (u - 0.5) * size, z = (v - 0.5) * size;
            const i = r * n + c;
            positions[i * 3] = x;
            positions[i * 3 + 1] = heightFn(x, z);
            positions[i * 3 + 2] = z;
            slopeDeg[i] = 20;
        }
    }
    return { positions, slopeDeg, size, gridSize, sampler: createTerrainHeightSampler(positions, gridSize, size) };
}

test('6: 圆域树数上限随半径平方缩放：30%→150、15%→38、25%→104、5% 保底 4 棵', () => {
    assert.equal(vegetationMaxCountForRadius(0.30), 150);
    assert.equal(vegetationMaxCountForRadius(0.15), 38);
    assert.equal(vegetationMaxCountForRadius(0.25), 104);
    assert.equal(vegetationMaxCountForRadius(0.10), 17);
    assert.equal(vegetationMaxCountForRadius(0.05), 4);
    assert.equal(vegetationMaxCountForRadius(0.04), 4, '极小圆保底 4 棵');
    assert.equal(vegetationMaxCountForRadius(0.60), VEG_MAX_COUNT, '超过参考半径钳制到 150');
    assert.equal(vegetationMaxCountForRadius(0), 0);
    assert.equal(vegetationMaxCountForRadius(-0.1), 0);
});

test('6: sampleCircleTreeSites 站点确定性、全部落在选中圆内（含 0.96 内缩）、x/z 与 u/v 一致', () => {
    const size = 5000, cx = 300, cz = -420, R = 0.15 * size;
    const opts = { gridSize: 64, size, cx, cz, radiusWorld: R, maxCount: 38 };
    const sites = sampleCircleTreeSites(opts);
    assert.equal(sites.length, 38);
    for (const s of sites) {
        assert.ok(Math.hypot(s.x - cx, s.z - cz) <= R * VEG_CIRCLE_MARGIN + 1e-6, `站点越出圆内缩半径: ${s.dist}`);
        assert.ok(s.dist <= R, '所有站点必须在圆环内');
        assert.ok(s.u >= 0 && s.u <= 1 && s.v >= 0 && s.v <= 1);
        assert.ok(Math.abs(s.x - (s.u - 0.5) * size) < 1e-6);
        assert.ok(Math.abs(s.z - (s.v - 0.5) * size) < 1e-6);
        assert.ok(s.scale >= 0.85 && s.scale <= 1.2);
        assert.ok(s.rotY >= 0 && s.rotY <= 2 * Math.PI);
    }
    assert.deepEqual(sampleCircleTreeSites(opts), sites, '两次采样必须确定性一致');
    // 圆半径外不产生任何站点（与全地形采样不同）
    assert.notDeepEqual(sites.map(s => s.x), sampleCircleTreeSites({ ...opts, cx: cx + 500 }).map(s => s.x));
});

test('6: 圆域内坡度 >50° 的极陡壁不长树，仍从候选池补足 maxCount', () => {
    const gs = 32, size = 3200, cx = 0, cz = 0, R = 0.3 * size, mc = 104;
    const { slopeDeg } = makeMeshLike({ gridSize: gs, size });
    // 圆内右半（x ≥ 0）坡度 70°，左半（x < 0）坡度 15°
    for (let r = 0; r <= gs; r++) {
        for (let c = 0; c <= gs; c++) {
            const x = (c / gs - 0.5) * size;
            slopeDeg[r * (gs + 1) + c] = x >= 0 ? 70 : 15;
        }
    }
    const sites = sampleCircleTreeSites({ gridSize: gs, size, cx, cz, radiusWorld: R, maxCount: mc, slopeArray: slopeDeg });
    assert.equal(sites.length, mc, '剔除陡壁后仍应补足 104 个缓坡站点');
    for (const s of sites) {
        assert.ok(s.x < 0, `点 x=${s.x.toFixed(1)} 落在陡壁一侧`);
        assert.ok(sampleScalarBilinear(slopeDeg, gs, s.u, s.v) <= VEG_MAX_SLOPE_DEG + 1e-9);
    }
    // 全圆都是陡壁：候选池耗尽后返回空，而不是把陡壁树塞进去
    slopeDeg.fill(80);
    assert.equal(sampleCircleTreeSites({ gridSize: gs, size, cx, cz, radiusWorld: R, maxCount: mc, slopeArray: slopeDeg }).length, 0);
});

test('6: 树冠两类外形按站序交错：偶站单球、奇站双球，可见总数 T 拆分为 ceil(T/2)/floor(T/2)', () => {
    assert.equal(treeShapeForIndex(0), 'single');
    assert.equal(treeShapeForIndex(1), 'two');
    assert.equal(treeShapeForIndex(2), 'single');
    assert.equal(treeShapeForIndex(37), 'two');
    assert.deepEqual(vegetationShapeCounts(0), { single: 0, two: 0 });
    assert.deepEqual(vegetationShapeCounts(1), { single: 1, two: 0 });
    assert.deepEqual(vegetationShapeCounts(11), { single: 6, two: 5 });
    assert.deepEqual(vegetationShapeCounts(23), { single: 12, two: 11 });
    assert.deepEqual(vegetationShapeCounts(38), { single: 19, two: 19 });
    assert.deepEqual(vegetationShapeCounts(150), { single: 75, two: 75 });
    for (const T of [0, 1, 2, 11, 23, 38, 45, 104, 149, 150]) {
        const c = vegetationShapeCounts(T);
        assert.equal(c.single + c.two, T);
        // 前 T 个站点（0-based）中奇偶站数必须与拆分完全一致
        let single = 0, two = 0;
        for (let i = 0; i < T; i++) (treeShapeForIndex(i) === 'single' ? single++ : two++);
        assert.deepEqual(c, { single, two });
    }
});

test('6: count 随植被覆盖率线性且钳制：圆内上限 38 → 0/30/60/100% = 0/11/23/38；满圆 150 → 0/45/90/150', () => {
    const cap38 = vegetationMaxCountForRadius(0.15);
    assert.equal(vegetationTreeCount(0, cap38), 0);
    assert.equal(vegetationTreeCount(30, cap38), 11);
    assert.equal(vegetationTreeCount(60, cap38), 23);
    assert.equal(vegetationTreeCount(100, cap38), 38);
    assert.equal(vegetationTreeCount(-20, cap38), 0);
    assert.equal(vegetationTreeCount(250, cap38), 38);
    assert.equal(vegetationTreeCount(30, 150), 45);
    assert.equal(vegetationTreeCount(100, 150), 150);
});

test('6: 给定高度函数后 computeTreeTransforms 的 y 与当前地表完全一致（含斜坡/非格点），矩阵写入正确', () => {
    const { sampler, size } = makeMeshLike({ heightFn: (x, z) => 300 + 0.12 * x + 0.21 * z + 10 * Math.sin(x * 0.01) });
    const sites = sampleCircleTreeSites({ gridSize: 24, size, cx: size * 0.1, cz: -size * 0.05, radiusWorld: 0.15 * size, maxCount: 38 });
    const transforms = computeTreeTransforms(sites, sampler);
    assert.equal(transforms.length, 38);
    const mat = new Float32Array(38 * 16);
    writeTreeMatrices(mat, transforms);
    for (let i = 0; i < transforms.length; i++) {
        const t = transforms[i];
        const k = i * 16;
        assert.equal(t.shape, i % 2 === 0 ? 'single' : 'two');
        assert.ok(Math.abs(t.y - sampler.sample(t.x, t.z)) < 1e-9);
        assert.ok(Math.abs(mat[k + 12] - t.x) < 1e-3 && Math.abs(mat[k + 13] - t.y) < 1e-4 && Math.abs(mat[k + 14] - t.z) < 1e-3);
        assert.ok(Math.abs(Math.hypot(mat[k], mat[k + 2]) - t.scale) < 1e-6, '旋转+缩放的列长度应为 scale');
        assert.ok(mat[k + 15] === 1);
    }
});

test('6: 5B 局部原地形变抬高地面后，树只更新 y 而不改 x/z，重贴地误差为 0', () => {
    const size = 4000;
    const { positions, sampler, gridSize } = makeMeshLike({ size, heightFn: () => 100 });
    const sites = sampleCircleTreeSites({ gridSize, size, cx: size * 0.1, cz: size * 0.05, radiusWorld: 0.15 * size, maxCount: 38 });
    const before = computeTreeTransforms(sites, sampler);
    const beforeMat = new Float32Array(38 * 16);
    writeTreeMatrices(beforeMat, before);

    // 模拟 5B writeMeshArrays：在原数组圆域中心附近原地抬高
    for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i], z = positions[i + 2];
        const d2 = (x - size * 0.1) ** 2 + (z - size * 0.05) ** 2;
        positions[i + 1] += 180 * Math.exp(-d2 / (2 * (size * 0.06) ** 2));
    }
    // 实时采样器引用同一 positions，重算变换后全部贴新地表
    const after = computeTreeTransforms(sites, sampler);
    const afterMat = new Float32Array(38 * 16);
    writeTreeMatrices(afterMat, after);
    let changedY = 0;
    for (let i = 0; i < sites.length; i++) {
        assert.equal(afterMat[i * 16 + 12], beforeMat[i * 16 + 12], `第 ${i} 棵树 x 不应漂移`);
        assert.equal(afterMat[i * 16 + 14], beforeMat[i * 16 + 14], `第 ${i} 棵树 z 不应漂移`);
        const y = afterMat[i * 16 + 13];
        // instanceMatrix 为 Float32 存储，300 高度量级 ULP ≈ 3e-5，浮点舍入容差取 1e-4 世界单位
        assert.ok(Math.abs(y - sampler.sample(after[i].x, after[i].z)) < 1e-4);
        if (Math.abs(y - before[i].y) > 1) changedY++;
    }
    assert.ok(changedY > 10, `圆域中心形变后应有较多树高程变化，实际 ${changedY}`);
});

test('6: count 子集取值安全（不超过候选点数），0 棵时返回空变换', () => {
    const { sampler, size, gridSize } = makeMeshLike();
    const sites = sampleCircleTreeSites({ gridSize, size, cx: 0, cz: 0, radiusWorld: 0.15 * size, maxCount: 38 });
    assert.equal(computeTreeTransforms(sites, sampler, 11).length, 11);
    assert.equal(computeTreeTransforms(sites, sampler, 0).length, 0);
    assert.equal(computeTreeTransforms(sites, sampler, 999).length, 38);
    // 无圆域（未选中）时采样返回空
    assert.deepEqual(sampleCircleTreeSites({ gridSize, size, cx: 0, cz: 0, radiusWorld: 0, maxCount: 38 }), []);
    assert.deepEqual(sampleCircleTreeSites({ gridSize, size, cx: 0, cz: 0, radiusWorld: 0.15 * size, maxCount: 0 }), []);
});
