import assert from 'node:assert';
import { test } from 'node:test';
import {
    groundSquareBBox, selectionSideMeters, candidateSatelliteZooms,
    computeSelectionUvWindow, isPlaceholderImageStats, landmarkPixelInStatic,
    staticImageDegSpan
} from '../js/satelliteAlign.js';

test('选区为地面正方形：东西地面宽度与南北地面高度相等（富士山/泰山）', () => {
    for (const [lat, lon] of [[35.3606, 138.7274], [36.25, 117.10]]) {
        const b = groundSquareBBox(lat, lon, 2400);
        const widthM = (b.lonMax - b.lonMin) * 111320 * Math.cos(lat * Math.PI / 180);
        const heightM = (b.latMax - b.latMin) * 111320;
        assert.ok(Math.abs(widthM - heightM) < 1e-6, `widthM=${widthM} heightM=${heightM}`);
        assert.ok(Math.abs(widthM - selectionSideMeters(2400)) < 1e-6);
    }
});

test('静态图实测覆盖跨度：z12=360/1024=0.35156°，z13 减半', () => {
    assert.ok(Math.abs(staticImageDegSpan(12) - 0.3515625) < 1e-9);
    assert.ok(Math.abs(staticImageDegSpan(13) - 0.17578125) < 1e-9);
});

test('zoom 反推：floor 保证覆盖不小于选区；国内封顶 18；国外不写死 12 而是含多个候选', () => {
    // 泰山 meshSize=2400 → L=11132m → 理想 z = floor(log2(156543*0.806*1024/11132)) = 13
    const ts = candidateSatelliteZooms(36.25, selectionSideMeters(2400), false);
    assert.strictEqual(ts[0], 13);
    const coverM13 = staticImageDegSpan(13) * 111320 * Math.cos(36.25 * Math.PI / 180);
    assert.ok(coverM13 >= selectionSideMeters(2400), `coverM13=${coverM13}`);
    // 很小选区国内封顶 18（300m 时理想 z 约为 18.7 → floor 18，封顶生效）
    const small = candidateSatelliteZooms(36.25, 300, false);
    assert.strictEqual(small[0], 18);
    // 富士山候选从理想 z（如 13）往下含 12，而不是固定只返回 [12]
    const fuji = candidateSatelliteZooms(35.3606, selectionSideMeters(2400), true);
    assert.ok(fuji.length > 1 && fuji.includes(12));
    assert.ok(fuji[0] >= 12);
});

test('占位图检测：富士山 z13 实测灰白图被拒，z12 真影像通过', () => {
    assert.ok(isPlaceholderImageStats({ mean: 228, std: 6.5, approxColors: 60, byteSize: 20307 }));
    assert.ok(!isPlaceholderImageStats({ mean: 63.4, std: 25.8, approxColors: 1469, byteSize: 878964 }));
});

test('UV 子窗口映射：任意点经 u*scale+offset 后，纹理坐标与像素位置精确对应同一经纬度', () => {
    const lat0 = 35.3606, lon0 = 138.7274, zoom = 12;
    const uvw = computeSelectionUvWindow(lat0, lon0, 2400, zoom);
    const box = groundSquareBBox(lat0, lon0, 2400);
    // 选 5 个点：中心、北点、南点、东点、西点
    const pts = [
        ['center', box.lonMin + (box.lonMax - box.lonMin) * 0.5, box.latMin + (box.latMax - box.latMin) * 0.5],
        ['north', lon0, box.latMax], ['south', lon0, box.latMin],
        ['east', box.lonMax, lat0], ['west', box.lonMin, lat0],
    ];
    for (const [name, lon, lat] of pts) {
        const u = (lon - box.lonMin) / (box.lonMax - box.lonMin);
        const v = (lat - box.latMin) / (box.latMax - box.latMin);
        const U = u * uvw.scaleU + uvw.offsetU;
        const V = v * uvw.scaleV + uvw.offsetV;
        // 纹理 UV（flipY=true，V=1 是图片顶部即图像 y=0）反推像素坐标
        const pxX = U * 1024, pxY = (1 - V) * 1024;
        const expected = landmarkPixelInStatic(lon, lat, lat0, lon0, zoom);
        assert.ok(Math.abs(pxX - expected.x) < 1e-6, `${name} pxX=${pxX} exp=${expected.x}`);
        assert.ok(Math.abs(pxY - expected.y) < 1e-6, `${name} pxY=${pxY} exp=${expected.y}`);
    }
});

test('南北不镜像：河口湖（富士山北侧约 35.51°）映射到纹理上半部（UV.y>北于中心、像素y更小）', () => {
    const lat0 = 35.3606, lon0 = 138.7274, zoom = 12;
    const uvw = computeSelectionUvWindow(lat0, lon0, 2400, zoom);
    const box = groundSquareBBox(lat0, lon0, 2400);
    const sampleTexV = (lat) => {
        const v = (lat - box.latMin) / (box.latMax - box.latMin);
        return v * uvw.scaleV + uvw.offsetV;
    };
    const vSummit = sampleTexV(lat0), vInsideNorth = sampleTexV(lat0 + 0.03);
    assert.ok(vInsideNorth > vSummit, '选区内北侧点的 UV.y 应大于山顶（对应 flipY 下图片更靠上）');
    const pixYInsideNorth = (1 - vInsideNorth) * 1024, pixYSummit = (1 - vSummit) * 1024;
    assert.ok(pixYInsideNorth < pixYSummit, `图像像素 y 应北点(${pixYInsideNorth}) < 顶(${pixYSummit})`);
    assert.ok(vInsideNorth > uvw.offsetV && vInsideNorth < uvw.offsetV + uvw.scaleV);
    // 河口湖（约 35.51°，距山顶约 16 km）在 ±5.56 km 选区之外：修复后其映射 UV 应超出选区子窗口北界（不会贴到山上）
    const vLake = sampleTexV(35.51);
    assert.ok(vLake > uvw.offsetV + uvw.scaleV, '河口湖应在选区北界之外，修复后不再落入山体 UV 子窗口');
});

test('与 Plate Carrée 一致的选区 UV 缩放：scaleV/scaleU = Δlat选/Δlon选 = cos(lat)', () => {
    const uvw = computeSelectionUvWindow(35.3606, 138.7274, 2400, 12);
    const ratio = uvw.scaleV / uvw.scaleU;
    assert.ok(Math.abs(ratio - Math.cos(35.3606 * Math.PI / 180)) < 1e-9, `ratio=${ratio}`);
});