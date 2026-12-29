import test from 'node:test';
import assert from 'node:assert/strict';
import {
    catmullRom1D, interpolateBilinear, interpolateHeightBicubic, makeHeightAt,
    buildGeometryData, computeTerrariumTileRange, sampleTerrariumGrid, decodeTerrariumRGB
} from '../js/terrainField.js';
import { slopeDegAt, selectionGroundSpans } from '../js/terrainSlope.js';

test('Catmull-Rom 双三次：过控制点插值且网格边长 N 按长度推断（兼容 10/20/48）', () => {
    for (const n of [10, 20, 48]) {
        const grid = new Array(n * n).fill(0).map((_, i) => (i * 37 % 211) * 1.5);
        for (let r = 0; r < n; r++) {
            for (let c = 0; c < n; c++) {
                const val = interpolateHeightBicubic(c / (n - 1), r / (n - 1), grid);
                assert.ok(Math.abs(val - grid[r * n + c]) < 1e-8, `n=${n} 节点(${r},${c}) 应等于原控制点高程`);
            }
        }
    }
});

test('Catmull-Rom 过冲钳制：尖峰邻域严格限制在 4 个包围控制点 min/max 内，未钳制版本存在过冲', () => {
    // 构造孤立尖峰（中间 1000，四周 0）——双三次未钳制时在脊线两侧会出现负值（下冲）
    const n = 7;
    const grid = new Array(n * n).fill(100);
    grid[3 * n + 3] = 900;
    let unclampedMin = Infinity, clampedMin = Infinity;
    for (let i = 0; i <= 200; i++) {
        for (let j = 0; j <= 200; j++) {
            const u = j / 200, v = i / 200;
            const a = interpolateHeightBicubic(u, v, grid, { clamp: false });
            const b = interpolateHeightBicubic(u, v, grid, { clamp: true });
            unclampedMin = Math.min(unclampedMin, a);
            clampedMin = Math.min(clampedMin, b);
            // 本网格非中心点的局部邻域最小值不超过 900，且多数平坦区域恰为 100；钳制后绝不低于周围局部 min
            assert.ok(b >= 99.999999, `钳制结果不应跌破局部低控制点 100，实际 ${b}`);
            assert.ok(b <= 900.000001, `钳制结果不应超过局部峰顶 900`);
        }
    }
    assert.ok(unclampedMin < 100 - 1, `未钳制双三次应有明显下冲过冲（实测最小 ${unclampedMin.toFixed(2)}）`);
    assert.ok(clampedMin >= 100 - 1e-6);
    // 一维基本公式自洽
    assert.ok(Math.abs(catmullRom1D(0, 10, 20, 30, 0) - 10) < 1e-12);
    assert.ok(Math.abs(catmullRom1D(0, 10, 20, 30, 1) - 20) < 1e-12);
});

test('低噪声参数与坡度一致性：aSlopeDeg 与 slopeDegAt 同源一致，噪声幅度 ≤12m', () => {
    const n = 48;
    const grid = new Float32Array(n * n).fill(0).map((_, i) => 1500 + 200 * Math.sin(i / 17));
    const heightAt = makeHeightAt(grid, 35.3606, 138.7275);
    const spans = selectionGroundSpans(35.3606, 5000);
    const segs = 128;
    const res = buildGeometryData({
        elevationGrid: grid, gridSize: segs, size: 5000, exaggeration: 1.5,
        activeLat: 35.3606, activeLon: 138.7275, sideMetersX: spans.x, sideMetersZ: spans.z
    });
    const count = (segs + 1) * (segs + 1);
    assert.equal(res.slopeDeg.length, count);
    for (let i = 0; i < count; i += 137) {
        const u = (i % (segs + 1)) / segs, v = Math.floor(i / (segs + 1)) / segs;
        const expected = slopeDegAt(heightAt, u, v, segs, spans.x, spans.z);
        assert.ok(Math.abs(res.slopeDeg[i] - expected) < 1e-4, `坡度应与 slopeDegAt 一致（Float32 精度内）`);
    }
    // 法线单位长度且朝向上（山坡缓处 ny 接近 1）
    for (let i = 0; i < count; i += 53) {
        const nx = res.normals[i * 3], ny = res.normals[i * 3 + 1], nz = res.normals[i * 3 + 2];
        assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-5);
        assert.ok(ny > 0.1);
    }
    // 噪声幅度默认 12m（fbm ∈ [0,0.9375]），山顶最大高程相对纯 DEM 网格最大值变化 <1%
    const pureMax = Math.max(...grid);
    assert.ok(Math.abs(res.maxHeight - pureMax) / pureMax < 0.01, `山顶高程变化 ${res.maxHeight.toFixed(1)} vs ${pureMax} 应 <1%`);
});

test('gridSize=256 使用 Uint32Array 不溢出；不支持 32 位索引时自动限制到 192', () => {
    const n = 20, grid = new Array(n * n).fill(800);
    const r256 = buildGeometryData({
        elevationGrid: grid, gridSize: 256, size: 5000, exaggeration: 1.5,
        activeLat: 36.25, activeLon: 117.1, sideMetersX: 23000, sideMetersZ: 23000, allowUint32: true
    });
    assert.equal(r256.indices.length, 256 * 256 * 6);
    assert.ok(r256.indices instanceof Uint32Array);
    const maxOf = arr => { let m = 0; for (let i = 0; i < arr.length; i++) if (arr[i] > m) m = arr[i]; return m; };
    assert.equal(maxOf(r256.indices), 256 * 256 + 2 * 256); // 257*257-1 = 66048
    assert.ok(maxOf(r256.indices) > 65535, '256 档顶点索引必须能超过 65535（旧 Uint16 会溢出）');

    const rNoExt = buildGeometryData({
        elevationGrid: grid, gridSize: 256, size: 5000, exaggeration: 1.5,
        activeLat: 36.25, activeLon: 117.1, sideMetersX: 23000, sideMetersZ: 23000, allowUint32: false
    });
    assert.equal(rNoExt.gridSize, 192);
    assert.ok(rNoExt.indices instanceof Uint16Array);
    assert.ok(maxOf(rNoExt.indices) <= 65535);
});

test('Terrarium 解码、瓦片范围与行方向（第 0 行 = 南侧）', () => {
    // 公式 h = R*256 + G + B/256 - 32768
    assert.ok(Math.abs(decodeTerrariumRGB(140, 128, 0) - (140 * 256 + 128 - 32768)) < 1e-9);

    const range = computeTerrariumTileRange(35.3606, 138.7275, 5000, 11);
    assert.ok(range.count >= 4 && range.count <= 12, `23km 选区 z=11 瓦片数应合理（实测 ${range.count}）`);

    // 构造合成瓦片：每个像素填固定高度 1000（南）或 2000（北），验证 sampleTerrariumGrid 行 0 为南
    const tileHeights = new Map();
    for (let ty = range.ty0; ty <= range.ty1; ty++) {
        for (let tx = range.tx0; tx <= range.tx1; tx++) {
            // 按瓦片纬度北高南低：ty 越小越北
            const h = 2000 - (ty - range.ty0) * 300;
            tileHeights.set(`${tx}_${ty}`, new Float32Array(256 * 256).fill(h));
        }
    }
    const grid = sampleTerrariumGrid(tileHeights, range, 16);
    const southVal = grid[0 * 16 + 8], northVal = grid[15 * 16 + 8];
    assert.ok(southVal < northVal, `第 0 行（南）高程 ${southVal} 应低于最后一行（北）${northVal}`);
});
