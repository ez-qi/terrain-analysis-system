import assert from 'node:assert';
import { test } from 'node:test';
import { slopeDegAt, selectionGroundSpans } from '../js/terrainSlope.js';

// 合成坡面：沿地面 x 方向线性倾斜 θ 度（h = h0 + tanθ · u · sideX）
function linearSlopeHeight(thetaDeg, sideX) {
    const tan = Math.tan(thetaDeg * Math.PI / 180);
    return (u) => 500 + tan * u * sideX;
}

// 双线性插值（与 terrainEngine.interpolateHeight 同逻辑，用于验证 10×10 高程网格场景）
function bilinear(u, v, grid, n) {
    const rv = v * (n - 1), cv = u * (n - 1);
    const r0 = Math.floor(rv), c0 = Math.floor(cv);
    const r1 = Math.min(n - 1, r0 + 1), c1 = Math.min(n - 1, c0 + 1);
    const fr = rv - r0, fc = cv - c0;
    const h00 = grid[r0 * n + c0], h01 = grid[r0 * n + c1];
    const h10 = grid[r1 * n + c0], h11 = grid[r1 * n + c1];
    return (h00 * (1 - fc) + h01 * fc) * (1 - fr) + (h10 * (1 - fc) + h11 * fc) * fr;
}

test('合成坡面 10°/20°/30°：按地面实际间距算出的坡角误差 < 0.5°', () => {
    const sideZ = 11132;
    const sideX = sideZ * Math.cos(35.36 * Math.PI / 180);
    for (const theta of [10, 20, 30]) {
        const hAt = linearSlopeHeight(theta, sideX);
        for (const [u, v] of [[0, 0], [0.5, 0.5], [0.25, 0.75], [1, 1]]) {
            const got = slopeDegAt(hAt, u, v, 128, sideX, sideZ);
            assert.ok(Math.abs(got - theta) < 0.5, `theta=${theta} at (${u},${v}) got ${got}`);
        }
    }
});

test('10×10 双线性高程网格上的合成坡面同样准确（默认网格 128）', () => {
    const n = 10, sideZ = 11132;
    const sideX = sideZ * Math.cos(35.36 * Math.PI / 180);
    const theta = 20, tan = Math.tan(theta * Math.PI / 180);
    const grid = new Array(n * n);
    for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
            const u = c / (n - 1);
            grid[r * n + c] = 200 + tan * u * sideX;   // 沿 x 线性
        }
    }
    const hAt = (u, v) => bilinear(u, v, grid, n);
    for (const [u, v] of [[0.3, 0.4], [0.6, 0.7], [0.5, 0.5]]) {
        const got = slopeDegAt(hAt, u, v, 128, sideX, sideZ);
        assert.ok(Math.abs(got - theta) < 0.5, `got ${got} vs ${theta}`);
    }
});

test('旧算法（把网格单位当米）会把 10° 坡放大到约 39°，新算法不放大', () => {
    const sideZ = 11132, size = 2400;
    const sideX = sideZ * Math.cos(35.36 * Math.PI / 180);
    const theta = 10, tan = Math.tan(theta * Math.PI / 180);
    // 真实地面坡 10°：h = tan10° · u · sideX（地面 x 方向 10° 坡）
    const hAt = (u) => tan * u * sideX;
    const trueDeg = slopeDegAt(hAt, 0.5, 0.5, 128, sideX, sideZ);
    // 旧 shader 等效：用网格坐标（边长 2400）求梯度 → atan(dh/dx_mesh)
    const eps = 1 / 128;
    const oldSlope = Math.atan((hAt(0.5 + eps) - hAt(0.5 - eps)) / ((2 * eps) * size)) * 180 / Math.PI;
    assert.ok(Math.abs(trueDeg - 10) < 0.5, `new=${trueDeg}`);
    assert.ok(oldSlope > 30 && oldSlope < 43, `old=${oldSlope}`);
});

test('selectionGroundSpans：南北方为 2×halfDeg×111320，东西按 cos(纬度) 缩', () => {
    const s = selectionGroundSpans(35.3606, 2400);
    assert.ok(Math.abs(s.z - 11132) < 5, `z=${s.z}`);
    assert.ok(Math.abs(s.x - 11132 * Math.cos(35.3606 * Math.PI / 180)) < 5, `x=${s.x}`);
});