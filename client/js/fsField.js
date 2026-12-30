// 3D 逐像素 FS 与统计：与 shaders.js 片元公式保持一致的纯计算模块（无 DOM 依赖，可单测）
// 物理口径：
// 1) 坡角 β 取顶点属性 aSlopeDeg（按地面实际间距中心差分），FS 的 1.0 失稳线不变；
// 2) 土层厚度—坡度耦合：有效土厚（γz）系数 f = clamp(1 - k*(β - β_ref), 0.4, 1.25)，
//    u（孔压）与 γz 同步乘以 f；β_ref 固定取当前场景标定坡角 SCENARIOS[scen].beta（32/38/24），
//    与面板坡角滑杆 S.beta 解耦。物理含义：陡坡残积土薄、缓坡/坡脚堆积厚；
// 3) 可选 >55° 基岩灰掩膜：极陡基岩壁不属于土质边坡，不参与 FS 上色，也不计入 FS<1 面积占比分母。
import { SCENARIOS } from './slopeModel.js';

export const BEDROCK_SLOPE_DEG = 55;
export const THICKNESS_F_MIN = 0.4;
export const THICKNESS_F_MAX = 1.25;
const DEG2RAD = 0.01745329252; // 与 shader 中的字面量一致

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 场景标定坡角 β_ref（残积土 32° / 黄土 38° / 缓坡 24°），刻意不接收面板 S.beta */
export function getScenarioBetaRef(scenKey) {
    const p = SCENARIOS[scenKey];
    return (p && typeof p.beta === 'number') ? p.beta : SCENARIOS.residual.beta;
}

/** 厚度系数 f：k=0 时不耦合，恒为 1 */
export function thicknessFactor(slopeDeg, betaRef, thicknessK) {
    const k = Number.isFinite(thicknessK) ? thicknessK : 0;
    return clamp(1 - k * (slopeDeg - betaRef), THICKNESS_F_MIN, THICKNESS_F_MAX);
}

export function isBedrockSlope(slopeDeg, bedrockMask, bedrockSlopeDeg = BEDROCK_SLOPE_DEG) {
    return Boolean(bedrockMask) && slopeDeg > bedrockSlopeDeg;
}

/**
 * 单点 FS（与片元 shader 公式逐行对应）
 * params: { soilC, tanPhi, gammaZ, waterRatio, saturation, betaRef, thicknessK }
 * 注意：β 由 slopeDeg 给出；面板代表坡面 FS 请用 slopeModel.js，不走本函数。
 */
export function fsForSlope(slopeDeg, params) {
    const { soilC, tanPhi, gammaZ, waterRatio, saturation } = params;
    const betaRef = params.betaRef ?? 32;
    const f = thicknessFactor(slopeDeg, betaRef, params.thicknessK ?? 0);
    const betaRad = clamp(slopeDeg, 0.5, 89.0) * DEG2RAD;
    const cosB = Math.cos(betaRad), sinB = Math.sin(betaRad);
    const gzEff = gammaZ * f;
    // u 与 γz 同步乘 f（u = m·(γw/γ)·γz_eff·cos²β）
    const poreU = saturation * waterRatio * gzEff * cosB * cosB;
    const fs = (soilC + (gzEff * cosB * cosB - poreU) * tanPhi)
        / Math.max(gzEff * sinB * cosB, 0.001);
    return clamp(fs, 0.4, 2.0);
}

/**
 * 按顶点统计 FS<1 面积占比（顶点均匀采样网格，故顶点数占比≈面积占比）
 * 分母为参与 FS 计算的非基岩顶点数 soilCount；失稳判据严格为 fs < 1.0（不是色带的 1.1 或 0.9）。
 */
export function computeFsStats(slopeArray, params) {
    const total = slopeArray ? slopeArray.length : 0;
    const bedrockSlopeDeg = params.bedrockSlopeDeg ?? BEDROCK_SLOPE_DEG;
    let bedrockCount = 0, failCount = 0, redCount = 0, yellowCount = 0, safeCount = 0;
    let minFs = Infinity, sumFs = 0;
    for (let i = 0; i < total; i++) {
        const b = slopeArray[i];
        if (isBedrockSlope(b, params.bedrockMask, bedrockSlopeDeg)) { bedrockCount++; continue; }
        const fs = fsForSlope(b, params);
        if (fs < 1.0) failCount++;
        if (fs < 0.9) redCount++;
        else if (fs < 1.1) yellowCount++; // 0.9~1.1 过渡橙黄段
        else safeCount++;
        if (fs < minFs) minFs = fs;
        sumFs += fs;
    }
    const soilCount = total - bedrockCount;
    return {
        total, soilCount, bedrockCount, failCount, redCount, yellowCount, safeCount,
        failRatioPct: soilCount > 0 ? (failCount / soilCount) * 100 : 0,
        redRatioPct: soilCount > 0 ? (redCount / soilCount) * 100 : 0,
        minFs: soilCount > 0 ? minFs : null,
        meanFs: soilCount > 0 ? sumFs / soilCount : null,
        betaRef: params.betaRef ?? 32,
        thicknessK: params.thicknessK ?? 0
    };
}
