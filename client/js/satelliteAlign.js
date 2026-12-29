// 卫星贴图对齐纯计算模块（无 DOM/THREE 依赖，可单测）
// 实测结论（2026-12-29，用瓦片互相关标定）：
// 天地图 staticimage 的 layers=img_c（CGCS2000）是「经纬度等间隔 Plate Carrée」投影，
// 1024×1024 图像覆盖 lon ∈ [centerLon-Δ/2, centerLon+Δ/2]、lat ∈ [centerLat-Δ/2, centerLat+Δ/2]，
// 其中 Δ = 360 / 2^(z-2) 度（z=12 实测 Δlon≈Δlat≈0.3512°，z=13 实测 0.17578°，z=14 实测 0.08763°）。
// 因此它在地面上的东西宽 = Δ×111320×cos(lat) 米，南北高 = Δ×111320 米（高是宽的 1/cos(lat) 倍）。

export const PLATE_CARREE_M_PER_DEG_LAT = 111320;

/** 天地图 staticimage 在 zoom=z 时的经纬度跨度（度，经向=纬向） */
export function staticImageDegSpan(zoom) {
    return 360 / Math.pow(2, zoom - 2);
}

/** 选区（地面正方形）的经纬度包围盒：halfLatDeg 与现有 DEM 公式一致，halfLonDeg 按 cos(lat) 放大 */
export function groundSquareBBox(centerLat, centerLon, meshSize) {
    const halfLatDeg = (meshSize / 2400) * 0.05;
    const halfLonDeg = halfLatDeg / Math.cos(centerLat * Math.PI / 180);
    const halfLatM = halfLatDeg * PLATE_CARREE_M_PER_DEG_LAT;
    return {
        lonMin: centerLon - halfLonDeg,
        lonMax: centerLon + halfLonDeg,
        latMin: centerLat - halfLatDeg,
        latMax: centerLat + halfLatDeg,
        halfLatDeg,
        halfLonDeg,
        groundSideM: 2 * halfLatM // 地面南北边长 = 东西边长 = L（地面正方形）
    };
}

/** 选区东西向地面边长（米），与指南公式 L = 2*halfDeg*111320 一致 */
export function selectionSideMeters(meshSize) {
    return 2 * ((meshSize / 2400) * 0.05) * PLATE_CARREE_M_PER_DEG_LAT;
}

/**
 * 计算候选 zoom 列表（从高到低）：先按指南公式 z = floor(log2(156543*cos(lat)*1024/L)) 求理想 z，
 * floor 保证静态图覆盖 >= 选区。国内封顶 18；国外不写死 12，从理想 z（封顶 16）起逐个往下尝试，
 * 由调用方检测空白占位图后自动回退到非空白 zoom（富士山实测 z13+ 是灰白占位图，z12 为真影像）。
 */
export function candidateSatelliteZooms(centerLat, groundSideM, isOverseas) {
    const zIdeal = Math.floor(Math.log2(156543.03392 * Math.cos(centerLat * Math.PI / 180) * 1024 / groundSideM));
    const cap = isOverseas ? Math.min(16, zIdeal) : Math.min(18, zIdeal);
    const start = Math.max(10, cap);
    const list = [];
    for (let z = start; z >= 10; z--) list.push(z);
    return list;
}

/**
 * 计算选区在静态图上的 UV 子窗口（对应 vUv*uSatUvScale + uSatUvOffset，THREE 默认 flipY=true）。
 * 模型坐标约定（与 terrainWorker / demService 一致）：
 *   u=0 西边界(lonMin) → u=1 东边界(lonMax)
 *   v=0 南边界(latMin，z=-size/2，图像底部，uv.y=0) → v=1 北边界(latMax，z=+size/2，图像顶部，uv.y=1)
 */
export function computeSelectionUvWindow(centerLat, centerLon, meshSize, zoom) {
    const box = groundSquareBBox(centerLat, centerLon, meshSize);
    const delta = staticImageDegSpan(zoom);
    const imgWest = centerLon - delta / 2, imgEast = centerLon + delta / 2;
    const imgSouth = centerLat - delta / 2, imgNorth = centerLat + delta / 2;
    const offsetU = (box.lonMin - imgWest) / (imgEast - imgWest);
    const scaleU = (box.lonMax - box.lonMin) / (imgEast - imgWest);
    const offsetV = (box.latMin - imgSouth) / (imgNorth - imgSouth);
    const scaleV = (box.latMax - box.latMin) / (imgNorth - imgSouth);
    return { offsetU, scaleU, offsetV, scaleV, zoom, deltaDeg: delta, imgWest, imgEast, imgSouth, imgNorth };
}

/**
 * 天地图占位/空白图判定：富士山 z>=13 实测 mean≈228、std≈6.5、量化颜色数≈60；
 * 真卫星影像（富士山 z12 / 泰山 z12-15）实测 mean≈63-87、std≈25-33、颜色数>1000。
 */
export function isPlaceholderImageStats({ std, approxColors, byteSize }) {
    if (byteSize !== undefined && byteSize < 35000) return true;
    if (std !== undefined && std < 12) return true;
    if (approxColors !== undefined && approxColors < 150) return true;
    return false;
}

/** 地理点经纬度在静态图上的像素位置（左上角原点，供测试/验收核对地标方位） */
export function landmarkPixelInStatic(lon, lat, centerLat, centerLon, zoom, width = 1024, height = 1024) {
    const delta = staticImageDegSpan(zoom);
    const x = (lon - (centerLon - delta / 2)) / delta * width;
    // 图片顶部为北（lat 大），y 向下增大
    const y = ((centerLat + delta / 2) - lat) / delta * height;
    return { x, y };
}