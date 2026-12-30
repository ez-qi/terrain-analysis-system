import test from 'node:test';
import assert from 'node:assert/strict';
import {
    sampleScalarBilinear, profileGradient, steepestDescentDirUV,
    sampleProfile, fitSlopeRawDeg, fitSlopeDeg, mountainP70, aspectFromGradient
} from '../js/patchProfile.js';

// 构造已知平面网格：height(u,v) = h0 + gx*(u*spanX) + gz*(v*spanZ)
function makePlaneGrid(gridSize, spanX, spanZ, h0, gx, gz) {
    const n = gridSize + 1;
    const heights = new Float32Array(n * n);
    for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
            const u = c / gridSize, v = r / gridSize;
            heights[r * n + c] = h0 + gx * u * spanX + gz * v * spanZ;
        }
    }
    return heights;
}

test('sampleScalarBilinear：与 aSlopeDeg 顶点插值口径完全一致，节点处精确取值', () => {
    const gridSize = 4, n = 5;
    const arr = new Float32Array(n * n).map((_, i) => (i * 13) % 41);
    assert.equal(sampleScalarBilinear(arr, gridSize, 2 / gridSize, 3 / gridSize), arr[3 * n + 2]);
    const mid = sampleScalarBilinear(arr, gridSize, 1.5 / gridSize, 2.5 / gridSize);
    const expected = (arr[2 * n + 1] + arr[2 * n + 2] + arr[3 * n + 1] + arr[3 * n + 2]) / 4;
    assert.ok(Math.abs(mid - expected) < 1e-9);
});

test('sampleProfile + gradient：线性平面 A→B 高程、地面米横轴与最陡下降方向精确自洽', () => {
    const gridSize = 128, size = 5000;
    const spanX = 23192, spanZ = 23192;
    // 高度随 x 下降 0.5（下坡朝东），真实坡角 atan(0.5)=26.565°
    const heights = makePlaneGrid(gridSize, spanX, spanZ, 800, -0.5, 0);
    const g = profileGradient(heights, gridSize, 0.5, 0.5, spanX, spanZ);
    assert.ok(Math.abs(g.dhdx - -0.5) < 1e-6 && Math.abs(g.dhdz) < 1e-6);
    assert.ok(Math.abs(g.slopeDeg - 26.565051) < 1e-3);
    assert.equal(aspectFromGradient(g.dhdx, g.dhdz), 'E'); // 下坡朝东 → 东坡

    const dirUV = steepestDescentDirUV(g.dhdx, g.dhdz, spanX, spanZ);
    assert.ok(dirUV[0] > 0.999 && Math.abs(dirUV[1]) < 1e-9); // 沿 +u（向东）下坡
    const halfLen = 0.15 * size, N = 64;
    const prof = sampleProfile(heights, gridSize, size, { u: 0.5, v: 0.5 }, dirUV, halfLen, N, { x: spanX, z: spanZ });
    assert.equal(prof.length, N);
    // A 端高、B 端低（真实海拔，不乘夸张）
    assert.ok(prof[0].elev > prof[N - 1].elev + 1000);
    const expectedHalfDrop = 0.15 * spanX * 0.5;
    assert.ok(Math.abs(prof[0].elev - (800 - 0.5 * (0.5 * spanX) + expectedHalfDrop)) < 1.0);
    // 横轴为地面米，两端横距 = 2 * 0.15 * spanX
    const totalMeters = prof[N - 1].fromA - prof[0].fromA;
    assert.ok(Math.abs(totalMeters - 2 * 0.15 * spanX) < 1e-6, `横轴总长 ${totalMeters} 应为地面米 ${2 * 0.15 * spanX}`);
    // 拟合坡角误差 <0.5°（默认钳到 20–45 内，26.565° 不受影响）
    assert.ok(Math.abs(fitSlopeRawDeg(prof) - 26.565051) < 0.001);
    assert.ok(Math.abs(fitSlopeDeg(prof) - 26.565051) < 0.001);
});

test('sampleProfile：非正方形地面跨度下横轴与回归坡角仍按地面米计算，边界采样钳制在 [0,1]', () => {
    const gridSize = 64, size = 2400, spanX = 8000, spanZ = 20000;
    const rawAngle = 25, m = Math.tan(rawAngle * Math.PI / 180);
    // 沿地面 z 方向下坡 gz = -m，故拟合角应还原 25°
    const heights = makePlaneGrid(gridSize, spanX, spanZ, 1500, 0, -m);
    const g = profileGradient(heights, gridSize, 0.5, 0.5, spanX, spanZ);
    const dirUV = steepestDescentDirUV(g.dhdx, g.dhdz, spanX, spanZ);
    const prof = sampleProfile(heights, gridSize, size, { u: 0.5, v: 0.5 }, dirUV, 0.1 * size, 50, { x: spanX, z: spanZ });
    assert.ok(Math.abs(fitSlopeRawDeg(prof) - rawAngle) < 0.5);
    assert.ok(prof.every(p => p.u >= 0 && p.u <= 1 && p.v >= 0 && p.v <= 1));

    // 靠近边缘点采样不越界
    const edgeProf = sampleProfile(heights, gridSize, size, { u: 0.02, v: 0.5 }, [1, 0], 0.3 * size, 32, { x: spanX, z: spanZ });
    assert.ok(edgeProf.every(p => p.u >= 0 && p.u <= 1));
});

test('fitSlopeDeg：坡度角正负方向取正幅值，并支持默认 20–45° 与自定义滑杆范围钳制', () => {
    const mk = (angleDeg, sign) => Array.from({ length: 50 }, (_, i) => {
        const fromA = i * 100;
        return { fromA, elev: 500 + sign * Math.tan(angleDeg * Math.PI / 180) * fromA };
    });
    assert.ok(Math.abs(fitSlopeDeg(mk(28, -1)) - 28) < 1e-9); // A 高 B 低同样返回正坡角
    assert.equal(fitSlopeDeg(mk(8, -1)), 20);                  // 默认下钳 20
    assert.equal(fitSlopeDeg(mk(55, -1)), 45);                 // 默认上钳 45
    assert.equal(fitSlopeDeg(mk(8, -1), 10, 45), 10);          // 自定义滑杆范围 10–45
});

test('mountainP70：只统计高程高于中位数的顶点坡角 P70/P90，不受低海拔子集坡角污染', () => {
    // 100 个顶点：50 个低海拔（h=100，slope=60°）+ 50 个高海拔（h=500，slope 从 10 到 59 度）
    const heights = new Float64Array(100), slopes = new Float64Array(100);
    for (let i = 0; i < 50; i++) { heights[i] = 100; slopes[i] = 60; }
    for (let i = 0; i < 50; i++) { heights[50 + i] = 500; slopes[50 + i] = 10 + i; }
    const res = mountainP70(slopes, heights);
    // 高海拔子集为 10..59，P70 线性插值位置 (50-1)*0.7 = 34.3 → 10+34.3 = 44.3
    assert.ok(Math.abs(res.p70 - 44.3) < 1e-9, `p70=${res.p70} 应等于 44.3`);
    assert.ok(Math.abs(res.p90 - (10 + 49 * 0.9)) < 1e-9);
    assert.equal(res.medianElev, 300);
    assert.equal(res.count, 50);
    assert.deepEqual(mountainP70([], []), { p70: null, p90: null, allP90: null, medianElev: null, count: 0 });
});

test('aspectFromGradient：8 方位与坡度朝向（下坡方向）对应正确', () => {
    assert.equal(aspectFromGradient(0, -1), 'N');  // 北侧高 → 北坡
    assert.equal(aspectFromGradient(-1, -1), 'NE');
    assert.equal(aspectFromGradient(-1, 0), 'E');
    assert.equal(aspectFromGradient(-1, 1), 'SE');
    assert.equal(aspectFromGradient(0, 1), 'S');
    assert.equal(aspectFromGradient(1, 1), 'SW');
    assert.equal(aspectFromGradient(1, 0), 'W');
    assert.equal(aspectFromGradient(1, -1), 'NW');
});

test('真实剖面形状一致性：山丘剖面中点高程高于两端，拟合直线与地形主坡向一致', () => {
    const gridSize = 100, size = 5000, span = 20000;
    const n = gridSize + 1;
    const heights = new Float64Array(n * n);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        const u = c / gridSize, v = r / gridSize;
        const d = Math.hypot(u - 0.5, v - 0.5);
        heights[r * n + c] = 300 + 1200 * Math.exp(-(d * d) / (2 * 0.06 * 0.06)); // 中心山峰
    }
    const prof = sampleProfile(heights, gridSize, size, { u: 0.5, v: 0.5 }, [1, 0], 0.1 * size, 64, { x: span, z: span });
    const midElev = prof[Math.floor(prof.length / 2)].elev;
    assert.ok(midElev > prof[0].elev + 800 && midElev > prof[prof.length - 1].elev + 800);
    // A—B 两端对称，拟合斜率接近 0；换偏心点（只跨东坡）应拟合出东坡正幅值坡角
    const eastProf = sampleProfile(heights, gridSize, size, { u: 0.56, v: 0.5 }, [1, 0], 0.04 * size, 64, { x: span, z: span });
    assert.ok(fitSlopeRawDeg(eastProf) > 5);
});
