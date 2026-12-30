import assert from 'node:assert/strict';
import test from 'node:test';
import { createTerrainHeightSampler, createTerrainHeightSamplerFromMesh } from '../js/terrainHeight.js';

function makeGrid(gridSize, size, fn) {
    const n = gridSize + 1;
    const positions = new Float32Array(n * n * 3);
    for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
            const u = c / gridSize, v = r / gridSize;
            const x = (u - 0.5) * size, z = (v - 0.5) * size;
            const i = (r * n + c) * 3;
            positions[i] = x;
            positions[i + 1] = fn(x, z, u, v);
            positions[i + 2] = z;
        }
    }
    return positions;
}

test('5C: terrainHeight 线性斜面上任意点采样与解析值一致（含格内/格边/顶点）', () => {
    const size = 1000, segs = 8;
    const h = (x, z) => 300 + 0.25 * x - 0.12 * z;
    const positions = makeGrid(segs, size, (x, z) => h(x, z));
    const sampler = createTerrainHeightSampler(positions, segs, size);
    assert.equal(sampler.valid, true);
    const pts = [[0, 0], [-500, -500], [500, 500], [500, -123], [-321.5, 77.7], [123.4, 456.7], [62.5, 0]];
    for (const [x, z] of pts) {
        const got = sampler.sample(x, z);
        assert.ok(Math.abs(got - h(x, z)) < 1e-3, `(${x},${z}) got ${got} expect ${h(x, z)}`);
    }
});

test('5C: terrainHeight 严格按网格三角剖分插值（与渲染对角线一致）', () => {
    // gridSize=1：A(-5,-5)=0, B(5,-5)=10, C(-5,5)=0, D(5,5)=0，对角线 B-C
    const positions = new Float32Array([
        -5, 0, -5,   5, 10, -5,
        -5, 0,  5,   5, 0,   5
    ]);
    const sampler = createTerrainHeightSampler(positions, 1, 10);
    // 第一三角形 (A,B,C)：tx=0.25,tz=0.25 → 0 + 10*0.25 + 0*0.25 = 2.5（双线性会是 1.875）
    assert.ok(Math.abs(sampler.sample(-2.5, -2.5) - 2.5) < 1e-6);
    // 第二三角形 (B,C,D)：tx=0.6,tz=0.6 → 10*(1-0.6) = 4（双线性会是 2.4）
    assert.ok(Math.abs(sampler.sample(1, 1) - 4) < 1e-6);
    // 对角线上两侧公式一致：tx=tz=0.5 → 5
    assert.ok(Math.abs(sampler.sample(0, 0) - 5) < 1e-6);
});

test('5C: terrainHeight 越界返回 null，边界点可采样且退化参数安全', () => {
    const size = 200, segs = 4;
    const positions = makeGrid(segs, size, (x, z) => 100 + 0.1 * x + 0.2 * z);
    const sampler = createTerrainHeightSampler(positions, segs, size);
    assert.equal(sampler.sample(100.001, 0), null);
    assert.equal(sampler.sample(0, -100.001), null);
    assert.equal(sampler.contains(100, 100), true);
    assert.ok(Number.isFinite(sampler.sample(100, 100)));
    assert.ok(Number.isFinite(sampler.sample(-100, -100)));
    assert.equal(createTerrainHeightSampler(positions, 0, size).sample(0, 0), null);
    assert.equal(createTerrainHeightSampler(positions, segs, 0).sample(0, 0), null);
    assert.equal(createTerrainHeightSampler(null, segs, size).sample(0, 0), null);
});

test('5C: terrainHeight 采样器实时反映原地修改顶点（5B 形变走 array.set 原地写回）', () => {
    const size = 500, segs = 10;
    const positions = makeGrid(segs, size, () => 100);
    const sampler = createTerrainHeightSampler(positions, segs, size);
    assert.ok(Math.abs(sampler.sample(0, 0) - 100) < 1e-6);
    // 模拟 5B writeMeshArrays：把新数组 set 进同一块 position 内存，数组引用不变
    const raised = new Float32Array(positions.length);
    for (let i = 0; i < raised.length; i++) raised[i] = positions[i];
    for (let i = 1; i < raised.length; i += 3) raised[i] += 75;
    positions.set(raised);
    assert.ok(Math.abs(sampler.sample(0, 0) - 175) < 1e-6);
    // 仅抬高局部半边（x>0）也能正确反映
    for (let r = 0; r <= segs; r++) {
        for (let c = 0; c <= segs; c++) {
            if (c > segs / 2) positions[(r * (segs + 1) + c) * 3 + 1] += 50;
        }
    }
    assert.ok(Math.abs(sampler.sample(100, 0) - 225) < 1e-6);
    assert.ok(Math.abs(sampler.sample(-100, 0) - 175) < 1e-6);
});

test('5C: render3d Mesh → createTerrainHeightSamplerFromMesh 绑定 geometry.attributes.position', () => {
    const size = 100, segs = 2;
    const arr = makeGrid(segs, size, (x, z) => 50 + 0.3 * x);
    const mesh = { geometry: { attributes: { position: { array: arr } } } };
    const sampler = createTerrainHeightSamplerFromMesh(mesh, segs, size);
    assert.ok(Math.abs(sampler.sample(20, -10) - 56) < 1e-4);
});
