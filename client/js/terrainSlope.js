// 坡度计算（纯数学，无 DOM/THREE 依赖，可单测）
// 用高度函数中心差分 + 地面实际间距计算每顶点真实坡角（度）。
// 说明：地形网格平面边长是 2400 单位，而选区实际覆盖约 11 km，
// 若按网格坐标求梯度会把坡度放大约 4.64 倍，因此必须用地面米数作分母。

/**
 * @param {(u:number, v:number)=>number} heightAt 高度函数（返回真实海拔米数，未乘 exaggeration）
 * @param {number} u 0..1（x 方向）
 * @param {number} v 0..1（z 方向）
 * @param {number} gridSize 网格分段数
 * @param {number} sideMetersX 选区 x 方向地面实际长度（米）
 * @param {number} sideMetersZ 选区 z 方向地面实际长度（米）
 * @returns {number} 真实坡角（度，0~90）
 */
export function slopeDegAt(heightAt, u, v, gridSize, sideMetersX, sideMetersZ) {
    const eps = 1 / gridSize;
    const u0 = Math.max(0, u - eps), u1 = Math.min(1, u + eps);
    const v0 = Math.max(0, v - eps), v1 = Math.min(1, v + eps);
    const dx = Math.max((u1 - u0) * sideMetersX, 1e-6);
    const dz = Math.max((v1 - v0) * sideMetersZ, 1e-6);
    const dhdx = (heightAt(u1, v) - heightAt(u0, v)) / dx;
    const dhdz = (heightAt(u, v1) - heightAt(u, v0)) / dz;
    return Math.atan(Math.hypot(dhdx, dhdz)) * 180 / Math.PI;
}

/**
 * 由选区中心纬度与平面尺寸（meshSize 滑杆值）推算地面实际边长（米）。
 * 与 demService.js / terrainEngine.js 的 halfDeg 公式保持一致：
 * halfDeg = (meshSize/2400)*0.05°（当前经纬向半宽相同）。
 */
export function selectionGroundSpans(centerLat, meshSize) {
    const halfLatDeg = (meshSize / 2400) * 0.05;
    const halfLonDeg = halfLatDeg / Math.cos(centerLat * Math.PI / 180); // 地面正方形选区
    const cosLat = Math.cos(centerLat * Math.PI / 180);
    return {
        x: 2 * halfLonDeg * 111320 * cosLat,
        z: 2 * halfLatDeg * 111320
    };
}