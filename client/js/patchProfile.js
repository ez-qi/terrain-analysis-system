// 三维坡体点选与 A—B 真实剖面（纯函数，无 DOM / 无 THREE 依赖，可直接 Node 单测）
// 坐标约定与 terrainField.js::buildGeometryData 一致：
//   u ∈ [0,1] → x = (u-0.5)*size（西→东），v ∈ [0,1] → z = (v-0.5)*size（南→北）
//   顶点网格边数 gridSize → 每边顶点数 gridSize+1，行 r 对应 v=r/gridSize，列 c 对应 u=c/gridSize。
// 传入的高度/剖面高程均为真实海拔米数（未乘 exaggeration），横轴距离按选区地面边长折算成米。

const DEG = 180 / Math.PI;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function readUV(uv) {
    if (Array.isArray(uv)) return { u: +uv[0], v: +uv[1] };
    return { u: +(uv?.u ?? 0), v: +(uv?.v ?? 0) };
}

/**
 * 在顶点规则网格上双线性插值标量场（如真实海拔高度或顶点属性 aSlopeDeg）。
 * @param {ArrayLike<number>} values 长度 (gridSize+1)^2
 */
export function sampleScalarBilinear(values, gridSize, u, v) {
    const n = gridSize + 1;
    if (!values || values.length < n * n || gridSize < 1) return 0;
    const uu = clamp(u, 0, 1) * gridSize;
    const vv = clamp(v, 0, 1) * gridSize;
    const c0 = Math.min(gridSize - 1, Math.floor(uu));
    const r0 = Math.min(gridSize - 1, Math.floor(vv));
    const c1 = c0 + 1, r1 = r0 + 1;
    const fc = uu - c0, fr = vv - r0;
    const h00 = values[r0 * n + c0], h10 = values[r0 * n + c1];
    const h01 = values[r1 * n + c0], h11 = values[r1 * n + c1];
    return (h00 * (1 - fc) + h10 * fc) * (1 - fr) + (h01 * (1 - fc) + h11 * fc) * fr;
}

/**
 * 在 (u,v) 处用中心差分计算真实地面高程梯度（单位：米/地面米，无因次坡度）。
 * eps 与 buildGeometryData 一致取 1/gridSize，保证点坡度口径与 aSlopeDeg 同源。
 */
export function profileGradient(heights, gridSize, u, v, spanX, spanZ) {
    const eps = 1 / gridSize;
    const u0 = Math.max(0, u - eps), u1 = Math.min(1, u + eps);
    const v0 = Math.max(0, v - eps), v1 = Math.min(1, v + eps);
    const dx = Math.max((u1 - u0) * spanX, 1e-6);
    const dz = Math.max((v1 - v0) * spanZ, 1e-6);
    const dhdx = (sampleScalarBilinear(heights, gridSize, u1, v) - sampleScalarBilinear(heights, gridSize, u0, v)) / dx;
    const dhdz = (sampleScalarBilinear(heights, gridSize, u, v1) - sampleScalarBilinear(heights, gridSize, u, v0)) / dz;
    const slopeDeg = Math.atan(Math.hypot(dhdx, dhdz)) * DEG;
    return { dhdx, dhdz, slopeDeg };
}

/**
 * 局部最陡下降方向（单位 UV 向量 [du, dv]）。
 * 地面最陡下降向量为 (-dhdx, -dhdz)，换算到 UV 步长需除以地面跨度 spanX/spanZ。
 * 平地（梯度≈0）退化为正东 [1, 0]，保证剖面与 AB 线仍可生成。
 */
export function steepestDescentDirUV(dhdx, dhdz, spanX, spanZ) {
    let du = -dhdx / Math.max(spanX, 1e-6);
    let dv = -dhdz / Math.max(spanZ, 1e-6);
    const len = Math.hypot(du, dv);
    if (len < 1e-12) return [1, 0];
    return [du / len, dv / len];
}

/**
 * 沿过 centerUV、方向 dirUV 的直线采样 A—B 剖面。
 * A 端取最陡下降反方向（坡上侧），B 端取最陡下降方向（坡下侧）。
 *
 * @param {ArrayLike<number>} heights 顶点真实海拔（米），长度 (gridSize+1)^2
 * @param {number} gridSize 网格分段数（顶点间隔 = 1/gridSize）
 * @param {number} size 三维模型世界平面边长（视觉单位），halfLen 与 size 同单位
 * @param {{u:number,v:number}|[number,number]} centerUV 圆心 UV
 * @param {[number,number]|{x:number,y:number}} dirUV 剖面方向（指向 B 端，UV 单位向量）
 * @param {number} halfLen 半长（世界单位，通常 R = radiusFrac * size）
 * @param {number} N 采样点数
 * @param {{x:number,z:number}} [spans] 选区地面实际边长（米），默认正方形 {x:size,z:size}
 * @returns {Array<{s:number, fromA:number, latDist:number, elev:number, u:number, v:number}>}
 *   s：相对圆心沿 AB 方向的有符号地面距离（米）；fromA/latDist：距 A 端累计地面距离（米）；elev：真实海拔（米）
 */
export function sampleProfile(heights, gridSize, size, centerUV, dirUV, halfLen, N = 64, spans = null) {
    const { u: u0, v: v0 } = readUV(centerUV);
    let du, dv;
    if (Array.isArray(dirUV)) { du = +dirUV[0]; dv = +dirUV[1]; }
    else { du = +(dirUV?.x ?? dirUV?.u ?? 1); dv = +(dirUV?.y ?? dirUV?.v ?? 0); }
    const dLen = Math.hypot(du, dv) || 1;
    du /= dLen; dv /= dLen;

    const sx = spans && spans.x > 0 ? spans.x : size;
    const sz = spans && spans.z > 0 ? spans.z : size;
    // UV 单位步长对应的地面位移长度（米），用于把有符号投影精确换算为地面米
    const groundPerUV = Math.hypot(du * sx, dv * sz) || 1;

    const count = Math.max(2, Math.round(N));
    const out = [];
    let accFromA = 0, prevX = null, prevZ = null;
    for (let i = 0; i < count; i++) {
        const t = -halfLen + (2 * halfLen) * (i / (count - 1)); // 世界单位偏移
        const u = clamp(u0 + (t / size) * du, 0, 1);
        const v = clamp(v0 + (t / size) * dv, 0, 1);
        const gx = (u - u0) * sx, gz = (v - v0) * sz;
        // 有符号地面距离 = 地面位移向量在地面单位方向 (du*sx, dv*sz)/groundPerUV 上的投影
        const sGround = gx * (du * sx / groundPerUV) + gz * (dv * sz / groundPerUV);
        if (prevX !== null) accFromA += Math.hypot(gx - prevX, gz - prevZ);
        prevX = gx; prevZ = gz;
        out.push({
            s: sGround,
            fromA: accFromA,
            latDist: accFromA,
            elev: sampleScalarBilinear(heights, gridSize, u, v),
            u, v
        });
    }
    return out;
}

/**
 * 最小二乘线性回归拟合坡角原始值（正角度，度，未钳制）。
 */
export function fitSlopeRawDeg(profile) {
    if (!profile || profile.length < 2) return 0;
    const n = profile.length;
    let sx = 0, sy = 0;
    for (let i = 0; i < n; i++) {
        sx += (profile[i].fromA ?? profile[i].latDist ?? profile[i].s ?? i);
        sy += profile[i].elev;
    }
    const mx = sx / n, my = sy / n;
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
        const x = profile[i].fromA ?? profile[i].latDist ?? profile[i].s ?? i;
        const dx = x - mx;
        num += dx * (profile[i].elev - my);
        den += dx * dx;
    }
    if (den < 1e-9) return 0;
    return Math.abs(Math.atan(num / den)) * DEG;
}

/**
 * 线性回归坡角（度），默认钳到滑杆范围 [20, 45]（UI 可传入实际滑杆 min/max）。
 */
export function fitSlopeDeg(profile, minDeg = 20, maxDeg = 45) {
    return clamp(fitSlopeRawDeg(profile), minDeg, maxDeg);
}

function quantileSorted(sorted, p) {
    if (!sorted.length) return null;
    const pos = (sorted.length - 1) * p;
    const lo = Math.floor(pos), hi = Math.min(sorted.length - 1, lo + 1);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * 无选中坡体时的本区代表坡角：高程高于中位数的顶点坡角 P70（山地主体），并给出 P90 最陡参考。
 * 同时返回全区域坡度 P90（allP90）供对照。返回未取整的真实角度（度）。
 */
export function mountainP70(slopeDegArr, heights) {
    if (!slopeDegArr || !heights || slopeDegArr.length === 0 || heights.length !== slopeDegArr.length) {
        return { p70: null, p90: null, allP90: null, medianElev: null, count: 0 };
    }
    const pairs = [];
    const hs = [];
    for (let i = 0; i < slopeDegArr.length; i++) {
        const h = heights[i], s = slopeDegArr[i];
        if (Number.isFinite(h) && Number.isFinite(s)) { pairs.push([h, s]); hs.push(h); }
    }
    if (!pairs.length) return { p70: null, p90: null, allP90: null, medianElev: null, count: 0 };
    hs.sort((a, b) => a - b);
    const mid = hs.length >> 1;
    const medianElev = hs.length % 2 ? hs[mid] : (hs[mid - 1] + hs[mid]) / 2;
    const mountainSlopes = pairs.filter(p => p[0] > medianElev).map(p => p[1]).sort((a, b) => a - b);
    const allSlopes = pairs.map(p => p[1]).sort((a, b) => a - b);
    return {
        p70: quantileSorted(mountainSlopes, 0.70),
        p90: quantileSorted(mountainSlopes, 0.90),
        allP90: quantileSorted(allSlopes, 0.90),
        medianElev,
        count: mountainSlopes.length
    };
}

const ASPECT_CODES = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const ASPECT_ZH = { N: '北', NE: '东北', E: '东', SE: '东南', S: '南', SW: '西南', W: '西', NW: '西北' };

/**
 * 由地面高程梯度（+x 东、+z 北）求坡向（坡面朝向 = 下坡方向），返回 8 方位英文代码。
 * 梯度为零（平地）时返回 'N'（平地坡向本身无意义，UI 可另注平地）。
 */
export function aspectFromGradient(dhdx, dhdz) {
    const dx = -dhdx, dz = -dhdz; // 下坡方向（东分量、北分量）
    if (Math.hypot(dx, dz) < 1e-12) return 'N';
    const az = (Math.atan2(dx, dz) * DEG + 360) % 360;
    return ASPECT_CODES[Math.round(az / 45) % 8];
}
