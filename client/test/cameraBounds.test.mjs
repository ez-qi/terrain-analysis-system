import assert from 'node:assert';
import { test } from 'node:test';
import {
    computeCameraBounds,
    MAX_DISTANCE_FACTOR,
    DEFAULT_DISTANCE_FACTOR,
    VIEW_FOV_DEG
} from '../js/cameraBounds.js';

test('视距上限有限且随选区尺寸线性缩放（滚轮不能无限后退）', () => {
    for (const size of [1000, 2400, 5000]) {
        const b = computeCameraBounds({ size, minHeight: 100, maxHeight: 1500 });
        assert.ok(Number.isFinite(b.maxDistance) && b.maxDistance > 0, `size=${size}`);
        assert.ok(Math.abs(b.maxDistance - size * MAX_DISTANCE_FACTOR) < 1e-6);
        assert.ok(Number.isFinite(b.minDistance) && b.minDistance > 0 && b.minDistance < b.maxDistance);
    }
    const a = computeCameraBounds({ size: 2400 });
    const c = computeCameraBounds({ size: 5000 });
    assert.ok(c.maxDistance > a.maxDistance);
    assert.ok(c.far > a.far);
});

test('退到最远视距时地形仍占视口高度 30% 以上（不会缩成一点）', () => {
    const b = computeCameraBounds({ size: 5000, minHeight: 200, maxHeight: 3700 });
    assert.ok(b.terrainFractionAtMaxDistance > 0.3 && b.terrainFractionAtMaxDistance < 0.5,
        `fraction=${b.terrainFractionAtMaxDistance}`);
    // 默认机位 (0.9s,0.9s,0.9s) 必须落在 [minDistance, maxDistance] 内
    assert.ok(b.defaultDistance < b.maxDistance && b.defaultDistance > b.minDistance);
    assert.ok(Math.abs(b.defaultDistance - 5000 * DEFAULT_DISTANCE_FACTOR) < 1e-6);
});

test('远裁剪面覆盖「最远视距 + 地形包围球半径」，最远时四角不被裁掉', () => {
    const cases = [
        { size: 2400, minHeight: 0, maxHeight: 1500 },
        { size: 5000, minHeight: 304, maxHeight: 5571 },   // 富士山 1.5 倍夸张
        { size: 5000, minHeight: -50, maxHeight: 0 }
    ];
    for (const p of cases) {
        const b = computeCameraBounds(p);
        assert.ok(b.far > b.maxDistance + b.boundingRadius,
            `size=${p.size} far=${b.far} need>${b.maxDistance + b.boundingRadius}`);
        // 旧固定 far=10000 在默认 5000 选区 + 富士山高差下不够用，新公式必须超过它
        if (p.size === 5000) assert.ok(b.far > 10000, `far=${b.far}`);
        assert.ok(b.near > 0 && b.near < b.minDistance);
        // 包围球含底面与最高点：高差越大半径越大
        const flat = computeCameraBounds({ size: p.size, minHeight: 0, maxHeight: 0 });
        if (p.maxHeight - p.minHeight > 1000) assert.ok(b.boundingRadius > flat.boundingRadius);
    }
});

test('平移目标点限制在选区水平范围与地形高程范围内', () => {
    const b = computeCameraBounds({ size: 2400, minHeight: 100, maxHeight: 1500, fovDeg: VIEW_FOV_DEG });
    assert.equal(b.panLimitXZ, 1200);
    assert.ok(b.panMaxY >= 1500);
    assert.ok(b.panMinY <= 100);
    assert.ok(b.panMinY <= Math.min(-150, 100 - 250));
});