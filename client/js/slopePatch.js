// 阶段 5B：局部坡体形变（纯函数，无 DOM / 无 THREE 依赖，可直接 Node 单测）
// 约定（与 terrainField.js / patchProfile.js 完全一致）：
//   u ∈ [0,1] → x = (u-0.5)*size（西→东），v ∈ [0,1] → z = (v-0.5)*size（南→北）
//   positions[i*3+1] = 真实海拔(米) * exaggeration（视觉高度）
//   spans = { x, z }：选区地面实际边长（米），所有坡度/剖面计算均以地面米为单位，避免水平压缩放大坡角。
//   Δh 公式：规范初稿写作 Δh = +w(d)*(tan(target)-tan(orig))*s。由于这里 s 定义为沿梯度下降方向的有符号投影（下坡侧为正），
//   沿下坡方向高程满足 h(s) = h0 - tan(β)*s，要让下坡方向变陡需叠加 -w(d)*(tan(target)-tan(orig))*s（正负号取决于 s 朝向约定）。

import { sampleProfile, fitSlopeDeg, fitSlopeRawDeg, profileGradient, steepestDescentDirUV } from './patchProfile.js';

const DEG = 180 / Math.PI;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// 形变目标角绝对下限（度）：缓坡（orig < 12° 的普通地形）也能向下变缓；orig 本身低于该值时取 orig，保证基线始终可达
export const MIN_BETA_DEG = 2;

/**
 * A：选中坡体时的坡角滑杆量程（纯函数，demoPanel 与单测共用）：
 *   [orig − maxDeltaDeg, orig + maxDeltaDeg] ∩ [min(orig, floorDeg), maxDeg]，两端向外取整到 0.1°，保证 orig 与基线在行程内。
 *   例：orig=5° → [2°, 20°]（旧版固定 [10°,45°] 时 77% 行程无效且一拖就跳变）；
 *   orig > maxDeg（约 45° 的极陡崖）时上限截在 maxDeg，基线可用「恢复原始地形」按钮还原。
 */
export function patchBetaRange(origDeg, { maxDeltaDeg = 15, maxDeg = 45, floorDeg = MIN_BETA_DEG } = {}) {
    const orig = Number.isFinite(origDeg) ? origDeg : 20;
    const rawLo = Math.max(orig - maxDeltaDeg, Math.min(orig, floorDeg));
    const rawHi = Math.max(rawLo, Math.min(orig + maxDeltaDeg, maxDeg));
    return {
        min: Math.floor(rawLo * 10 + 1e-6) / 10,
        max: Math.ceil(rawHi * 10 - 1e-6) / 10
    };
}

function smoothstep01(t) {
    const x = clamp(t, 0, 1);
    return x * x * (3 - 2 * x);
}

/**
 * 局部平滑权重 w(d)：
 *   - 内圆 [0, plateauRatio*R] 权重恒为 1（核心区坡度均匀改变）；
 *   - 过渡环 (plateauRatio*R, R] 用 smoothstep 从 1 平滑降到 0，在 d=R 处 w=0，圆外严格为 0，无缝衔接。
 * 说明：规范初稿写 w=1-smoothstep(0,1,d/R)，但其全圆平滑使剖面拟合增量仅剩约 0.65 倍
 * （实测合成斜面 30°→40° 后拟合仅 36.8°，误差 3.2°，不满足 <2° 指标）；
 * 增加内平台后剖面拟合增量显著提高；本模块默认 plateauRatio=0.94（外圈 6% 平滑过渡），
 * 使 30°→40°、20°→35° 等调整的剖面重拟合结果在 64/128 网格下误差均 <2°，同时圆外严格零位移、圆边 w(R)=0 连续。
 */
export function patchWeight(d, R, plateauRatio = 0.94) {
    if (!(R > 0) || d >= R) return 0;
    const a = clamp(plateauRatio, 0, 0.95);
    const x = d / R;
    if (x <= a) return 1;
    return 1 - smoothstep01((x - a) / (1 - a));
}

/** 由网格 positions 按 buildGeometryData 同公式计算真实坡角（度）与解析法线 */
export function computeFieldFromPositions(positions, gridSize, size, spanX, spanZ, exaggeration) {
    const nSide = gridSize + 1;
    const slopeDeg = new Float32Array(nSide * nSide);
    const normals = new Float32Array(nSide * nSide * 3);
    const hReal = (r, c) => positions[(r * nSide + c) * 3 + 1] / exaggeration;
    for (let r = 0; r < nSide; r++) {
        const rB = Math.max(0, r - 1), rT = Math.min(gridSize, r + 1);
        for (let c = 0; c < nSide; c++) {
            const i = r * nSide + c;
            const cL = Math.max(0, c - 1), cR = Math.min(gridSize, c + 1);
            const dHdu = (hReal(r, cR) - hReal(r, cL)) / Math.max(((cR - cL) / gridSize) * spanX, 1e-6);
            const dHdv = (hReal(rT, c) - hReal(rB, c)) / Math.max(((rT - rB) / gridSize) * spanZ, 1e-6);
            slopeDeg[i] = Math.atan(Math.hypot(dHdu, dHdv)) * DEG;
            const nx = -dHdu * spanX * exaggeration / size;
            const nz = -dHdv * spanZ * exaggeration / size;
            const inv = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
            normals[i * 3] = nx * inv;
            normals[i * 3 + 1] = inv;
            normals[i * 3 + 2] = nz * inv;
        }
    }
    return { slopeDeg, normals };
}

function resolveCenter(centerUV) {
    if (Array.isArray(centerUV)) return { u: +centerUV[0], v: +centerUV[1] };
    return { u: +(centerUV?.u ?? 0.5), v: +(centerUV?.v ?? 0.5) };
}

function profileAlong(heights, gridSize, size, centerUV, dirUV, radiusMeters, spans) {
    const [du, dv] = dirUV;
    const groundLen = Math.hypot(du * spans.x, dv * spans.z) || 1; // 单位 UV 沿 dirUV 的地面长度（米）
    const halfLenWorld = (radiusMeters / groundLen) * size;
    return sampleProfile(heights, gridSize, size, centerUV, [du, dv], halfLenWorld, 64, spans);
}

/**
 * 局部坡体形变：在基线快照上把 centerUV 周围半径 radiusMeters（地面米）的圆形坡体调整到目标坡角。
 *
 * @param {Object} opts
 * @param {Float32Array|number[]} opts.baselinePositions 基线顶点坐标（长度 3*(gridSize+1)^2），不修改
 * @param {Float32Array|number[]} opts.baselineSlopeDeg  基线顶点坡角（长度 (gridSize+1)^2），不修改
 * @param {number} opts.gridSize 网格分段数
 * @param {number} opts.size 三维模型平面边长（世界单位）
 * @param {{x:number,z:number}} opts.spans 选区地面实际边长（米）
 * @param {number} opts.exaggeration 垂直夸张系数
 * @param {{u:number,v:number}|[number,number]} opts.centerUV 圆心 UV
 * @param {number} opts.radiusMeters 圆半径（地面米）
 * @param {number[]} [opts.dirUV] 坡向（指向下坡的 UV 方向），缺省按基线中心梯度下降方向计算
 * @param {number} opts.origBetaDeg 原始坡角（度）
 * @param {number} opts.targetBetaDeg 目标坡角（度）
 * @param {number} [opts.maxDeltaDeg=15] 最大允许调整幅度（±度）
 * @param {number} [opts.plateauRatio=0.94] 内平台半径占比（0~0.95）
 */
export function deformPatch(opts) {
    const {
        baselinePositions, baselineSlopeDeg, gridSize, size, spans, exaggeration,
        centerUV, radiusMeters, origBetaDeg, targetBetaDeg,
        maxDeltaDeg = 15, plateauRatio = 0.94
    } = opts;

    if (!baselinePositions || gridSize < 1 || !(size > 0)) throw new Error('deformPatch: 非法网格参数');
    const spanX = spans?.x > 0 ? spans.x : size;
    const spanZ = spans?.z > 0 ? spans.z : size;
    const exag = exaggeration > 0 ? exaggeration : 1;
    const nSide = gridSize + 1, n = nSide * nSide;
    if (baselinePositions.length < n * 3) throw new Error('deformPatch: baselinePositions 长度不足');

    const cuv = resolveCenter(centerUV);
    // 1. 目标角钳制：[orig-maxDelta, orig+maxDelta] ∩ [min(orig, 2°), 60]
    //    旧版硬下限 12° 会让 orig<12° 的普通地形一拖滑块就跳到 12°、且永远回不到基线（滑块大部分行程为死区）；
    //    现改为仅保留 2° 防退化地板（FS 公式内部另钳到 [0.5°, 89°]），且 orig 低于 2° 时地板取 orig。
    const hardLo = Math.min(origBetaDeg, MIN_BETA_DEG);
    let lo = Math.max(origBetaDeg - maxDeltaDeg, hardLo);
    let hi = Math.min(origBetaDeg + maxDeltaDeg, 60);
    if (lo > hi) { lo = hi = clamp(origBetaDeg, 0, 60); }
    const target = clamp(Number(targetBetaDeg), lo, hi);
    const isOriginal = Math.abs(target - origBetaDeg) < 1e-6 || !(radiusMeters > 0);

    // 2. 基线真实高度（未乘夸张）与坡向方向
    const hBase = new Float32Array(n);
    let minH = Infinity, maxH = -Infinity;
    for (let i = 0; i < n; i++) {
        const h = baselinePositions[i * 3 + 1] / exag;
        hBase[i] = h;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
    }

    let dirUV;
    if (Array.isArray(dirUV) || (dirUV && typeof dirUV === 'object')) {
        dirUV = [+(Array.isArray(dirUV) ? dirUV[0] : (dirUV.x ?? dirUV.u)), +(Array.isArray(dirUV) ? dirUV[1] : (dirUV.y ?? dirUV.v))];
    } else {
        const g = profileGradient(hBase, gridSize, cuv.u, cuv.v, spanX, spanZ);
        dirUV = steepestDescentDirUV(g.dhdx, g.dhdz, spanX, spanZ); // 平地（梯度≈0）内部回退 [1,0]
    }
    let dirLen = Math.hypot(dirUV[0], dirUV[1]);
    if (dirLen < 1e-12) { dirUV = [1, 0]; dirLen = 1; }
    dirUV = [dirUV[0] / dirLen, dirUV[1] / dirLen];

    // 单位地面下坡方向向量（东分量 tx、北分量 tz），顶点沿坡向投影 s = gx*tx + gz*tz（米）
    const groundLen = Math.hypot(dirUV[0] * spanX, dirUV[1] * spanZ) || 1;
    const tx = (dirUV[0] * spanX) / groundLen;
    const tz = (dirUV[1] * spanZ) / groundLen;

    const profile0 = profileAlong(hBase, gridSize, size, cuv, dirUV, Math.max(radiusMeters || 0, 1e-3), { x: spanX, z: spanZ });
    const fitBetaBefore = fitSlopeRawDeg(profile0);

    // 3. 原样返回（target==orig 时 positions/slopeDeg 与基线逐字节相等）
    if (isOriginal) {
        const positions = new Float32Array(baselinePositions);
        const slopeDeg = new Float32Array(baselineSlopeDeg);
        const { normals } = computeFieldFromPositions(positions, gridSize, size, spanX, spanZ, exag);
        return {
            positions, slopeDeg, normals,
            origBetaDeg, targetBetaDeg: target, effectiveTargetBetaDeg: target, clampedTarget: false,
            isOriginal: true, changedVertices: 0, maxDeltaH: 0, maxDeltaCap: 0.25 * Math.max(1, maxH - minH),
            clampedByDeltaH: false, volumeDeltaM3: 0, fitBetaBefore, fitBetaAfter: fitSlopeDeg(profile0, 0, 89),
            fitBetaRawAfter: fitBetaBefore, profileAfter: profile0, dirUV
        };
    }

    // 4. 计算 Δh 与整体钳制
    const positions = new Float32Array(baselinePositions);
    const deltaH = new Float32Array(n);
    const dTan = Math.tan(target * Math.PI / 180) - Math.tan(origBetaDeg * Math.PI / 180);
    const R = radiusMeters;
    // 只需遍历圆外接正方形（UV 半径约 R/span）范围内的顶点，圆外 deltaH 严格为 0
    const boxU = (R / spanX) * 1.05, boxV = (R / spanZ) * 1.05;
    const cMin = Math.max(0, Math.floor((cuv.u - boxU) * gridSize));
    const cMax = Math.min(gridSize, Math.ceil((cuv.u + boxU) * gridSize));
    const rMin = Math.max(0, Math.floor((cuv.v - boxV) * gridSize));
    const rMax = Math.min(gridSize, Math.ceil((cuv.v + boxV) * gridSize));

    let maxAbsDelta = 0;
    for (let r = rMin; r <= rMax; r++) {
        const gz = (r / gridSize - cuv.v) * spanZ;
        for (let c = cMin; c <= cMax; c++) {
            const i = r * nSide + c;
            const gx = (c / gridSize - cuv.u) * spanX;
            const d = Math.hypot(gx, gz);
            if (d >= R) continue;
            const w = patchWeight(d, R, plateauRatio);
            const s = gx * tx + gz * tz;
            const dh = -w * dTan * s; // 负号：下坡方向为 +s，坡越陡下坡高程越低
            deltaH[i] = dh;
            if (Math.abs(dh) > maxAbsDelta) maxAbsDelta = Math.abs(dh);
        }
    }

    const maxDeltaCap = 0.25 * Math.max(1, maxH - minH);
    let scale = 1;
    const clampedByDeltaH = maxAbsDelta > maxDeltaCap;
    if (clampedByDeltaH) scale = maxDeltaCap / maxAbsDelta;

    const cellAreaM2 = (spanX / gridSize) * (spanZ / gridSize);
    let changedVertices = 0, appliedMaxAbs = 0, sumDh = 0;
    for (let i = 0; i < n; i++) {
        if (deltaH[i] !== 0) {
            const dh = deltaH[i] * scale;
            positions[i * 3 + 1] = baselinePositions[i * 3 + 1] + dh * exag;
            sumDh += dh;
            if (Math.abs(dh) > appliedMaxAbs) appliedMaxAbs = Math.abs(dh);
            if (positions[i * 3 + 1] !== baselinePositions[i * 3 + 1]) changedVertices++;
        }
    }

    const { slopeDeg, normals } = computeFieldFromPositions(positions, gridSize, size, spanX, spanZ, exag);
    const profileAfter = profileAlong(hBaseFromPositions(positions, exag), gridSize, size, cuv, dirUV, R, { x: spanX, z: spanZ });
    const fitBetaRawAfter = fitSlopeRawDeg(profileAfter);

    return {
        positions, slopeDeg, normals,
        origBetaDeg, targetBetaDeg: target, effectiveTargetBetaDeg: target,
        clampedTarget: Math.abs(target - Number(targetBetaDeg)) > 1e-9,
        isOriginal: false, changedVertices,
        maxDeltaH: appliedMaxAbs, maxDeltaCap, clampedByDeltaH,
        volumeDeltaM3: sumDh * cellAreaM2,
        fitBetaBefore, fitBetaAfter: fitSlopeDeg(profileAfter, 0, 89), fitBetaRawAfter,
        profileAfter, dirUV
    };
}

function hBaseFromPositions(positions, exag) {
    const out = new Float32Array(positions.length / 3);
    for (let i = 0; i < out.length; i++) out[i] = positions[i * 3 + 1] / exag;
    return out;
}
