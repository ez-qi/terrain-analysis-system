// 滑坡演示面板：场景预设 + 安全系数模型 + 剖面图/FS曲线
// 与 3D 地形共用同一模型：饱和度与土参数经 shader uniforms 传入，
// 地形每个像素按自身坡角计算 FS 上色（shaders.js 模式3）。
import { SCENARIOS, simulateSlope, factorOfSafety } from './slopeModel.js';
import { computeFsStats, getScenarioBetaRef, BEDROCK_SLOPE_DEG, fsForSlope } from './fsField.js';
import {
    sampleScalarBilinear, profileGradient, steepestDescentDirUV, sampleProfile,
    fitSlopeRawDeg, fitSlopeDeg, mountainP70, aspectFromGradient, ASPECT_ZH
} from './patchProfile.js';
import { selectionGroundSpans } from './terrainSlope.js';
import { deformPatch, MIN_BETA_DEG, patchBetaRange } from './slopePatch.js';
import { RAIN_MAX_PARTICLES, rainIntensity } from './rainField.js';

const S = { scen: 'residual', beta: 32, rainRate: 25, dur: 24, veg: 60, drainage: false, overlay: 100, thicknessK: 0.01, bedrockMask: true };
let tNow = 0, playing = false, lastTs = null, series = [], failT = null;
const $ = id => document.getElementById(id);

// 阶段 5A：坡体点选状态（只读联动，不改三维网格顶点）
let activePatch = null;          // { u, v, lon, lat, radiusPct, dirUV, halfLen, profile, slopeDeg, elev, fitBetaRaw, fitBeta, aspectCode, manualBeta, origFitLine, origBetaDeg }
let currentBetaTag = '场景默认'; // 坡角来源标签：山地P70 / 坡体拟合 / 手动 / 场景默认 / AI指令
let regionP70Cache = { mesh: null, stats: null };

// 阶段 5B：局部坡体形变状态
const patchDeform = {
    deformed: false,          // 当前三维网格是否存在非零局部形变
    origBetaDeg: null,        // 选中坡体基线拟合坡角（度）
    origPanelBeta: null,      // 首次进入形变前的面板坡角（恢复原始地形时还原）
    origFitLine: null,        // 原始地形回归线 {aInt, bSlope}，形变后作为固定参考线
    savedTextureMode: null,   // 首次形变前的下拉框贴图模式
    savedUniformMode: null,   // 首次形变前的 shader uTextureMode 值（兼容卫星贴图降级回退）
    autoSwitchedMode: false,  // 当前是否处于「因形变自动切到 riskMap」状态
    lastResult: null          // 最近一次 deformPatch 量化结果
};
let deformTrailTimer = null, lastDeformTs = 0;
const TEXTURE_MODE_ENUM = { procedural: 0.0, satellite: 1.0, riskMap: 2.0, satelliteFs: 3.0 };

function readTerrainData() {
    const mesh = window.terrainMesh;
    const posAttr = mesh?.geometry?.attributes?.position;
    const slopeAttr = mesh?.geometry?.attributes?.aSlopeDeg;
    if (!posAttr || !slopeAttr) return null;
    const vertexCount = posAttr.count ?? (posAttr.array.length / 3);
    const segs = Math.round(Math.sqrt(vertexCount)) - 1;
    if (segs < 1) return null;
    const size = parseFloat($('meshSize')?.value) || 5000;
    const exag = parseFloat($('exaggeration')?.value) || 1.5;
    const realHeights = new Float32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) realHeights[i] = posAttr.array[i * 3 + 1] / exag;
    return { mesh, segs, size, exag, realHeights, slopeArr: slopeAttr.array };
}

function getRegionP70Stats() {
    const mesh = window.terrainMesh;
    if (regionP70Cache.mesh === mesh) return regionP70Cache.stats;
    const data = readTerrainData();
    const stats = data ? mountainP70(data.slopeArr, data.realHeights) : { p70: null, p90: null, allP90: null, medianElev: null, count: 0 };
    regionP70Cache = { mesh, stats };
    return stats;
}

// 坡角滑块量程：默认（无选中坡体）固定 10°–45°；选中坡体后按该坡体原始拟合 β 自适应 ±15°（见 patchBetaRange）
const BETA_DEFAULT_RANGE = { min: 10, max: 45 };
const BETA_MAX_DEG = 45;    // 上限沿用 45°（不越过 >55° 基岩掩膜）
const BETA_MAX_DELTA = 15;  // 相对原始坡角最大调整幅度 ±15°（与 slopePatch.js maxDeltaDeg 一致）

function betaSliderRange() {
    const el = $('demoBeta');
    const min = parseFloat(el?.min); const max = parseFloat(el?.max);
    return {
        min: Number.isFinite(min) ? min : BETA_DEFAULT_RANGE.min,
        max: Number.isFinite(max) ? max : BETA_DEFAULT_RANGE.max
    };
}

// A：选中坡体时滑杆量程 = patchBetaRange(orig)（±15°、下限 min(orig,2°)、上限 45°，向外取整 0.1°）
function getPatchBetaRange(origDeg) {
    return patchBetaRange(origDeg, { maxDeltaDeg: BETA_MAX_DELTA, maxDeg: BETA_MAX_DEG, floorDeg: MIN_BETA_DEG });
}

function setBetaSliderRange(range) {
    const el = $('demoBeta');
    if (!el) return;
    el.min = String(range.min); el.max = String(range.max);
}

function resetBetaSliderRange() { setBetaSliderRange(BETA_DEFAULT_RANGE); }

// 按新选中坡体的原始拟合 β 设定自适应量程，并把 fitBeta 按新量程重取（初值 = 原始拟合 β，不再被 10° 下限抬高）
function adoptPatchBetaRange(patch) {
    const range = getPatchBetaRange(patch.fitBetaRaw);
    setBetaSliderRange(range);
    patch.fitBeta = Math.min(range.max, Math.max(range.min, patch.fitBetaRaw));
    return range;
}

function buildPatchData(u, v, radiusPct, manualBeta = false) {
    const data = readTerrainData();
    if (!data) return null;
    const { segs, size, realHeights, slopeArr } = data;
    const spans = selectionGroundSpans(window.activeLat || 0, size);
    const grad = profileGradient(realHeights, segs, u, v, spans.x, spans.z);
    const dirUV = steepestDescentDirUV(grad.dhdx, grad.dhdz, spans.x, spans.z);
    const halfLen = radiusPct * size;
    const profile = sampleProfile(realHeights, segs, size, { u, v }, dirUV, halfLen, 64, spans);
    const fitBetaRaw = fitSlopeRawDeg(profile);
    const { min, max } = betaSliderRange();
    const fitBeta = fitSlopeDeg(profile, min, max);
    const slopeDeg = sampleScalarBilinear(slopeArr, segs, u, v); // 与 aSlopeDeg 顶点插值完全同口径
    const elev = sampleScalarBilinear(realHeights, segs, u, v);
    const lat0 = window.activeLat || 0, lon0 = window.activeLon || 0;
    const halfLatDeg = (size / 2400) * 0.05;
    const halfLonDeg = halfLatDeg / Math.cos(lat0 * Math.PI / 180);
    const lat = lat0 + (v - 0.5) * 2 * halfLatDeg;
    const lon = lon0 + (u - 0.5) * 2 * halfLonDeg;
    const aspectCode = aspectFromGradient(grad.dhdx, grad.dhdz);
    return {
        u, v, lon, lat, radiusPct, dirUV, halfLen, profile,
        slopeDeg, elev, fitBetaRaw, fitBeta, aspectCode, manualBeta,
        dhdx: grad.dhdx, dhdz: grad.dhdz,
        lengthMeters: profile[profile.length - 1].fromA - profile[0].fromA
    };
}

function applyBetaFromFit(patch) {
    const { min, max } = betaSliderRange();
    S.beta = Number(Math.min(max, Math.max(min, patch.fitBeta)).toFixed(1));
    currentBetaTag = patch.manualBeta ? '手动' : '坡体拟合';
}

function applyRegionAutoBeta() {
    const stats = getRegionP70Stats();
    const { min, max } = betaSliderRange();
    if (stats && Number.isFinite(stats.p70)) {
        S.beta = Number(Math.min(max, Math.max(min, stats.p70)).toFixed(1));
        currentBetaTag = '山地P70';
    } else {
        S.beta = SCENARIOS[S.scen].beta;
        currentBetaTag = '场景默认';
    }
    syncInputs();
}

function computeFitLine(profile) {
    let sx = 0, sy = 0;
    for (const pt of profile) { sx += pt.fromA; sy += pt.elev; }
    const mx = sx / profile.length, my = sy / profile.length;
    let cov = 0, vari = 0;
    for (const pt of profile) { const dx = pt.fromA - mx; cov += dx * (pt.elev - my); vari += dx * dx; }
    const bSlope = vari > 1e-9 ? cov / vari : 0;
    return { aInt: my - bSlope * mx, bSlope };
}

// 不重建几何体，仅切换 shader 显示模式（避免局部形变顶点被 DEM 重建覆盖）
function setTextureModeFast(mode, uniformVal) {
    const tm = $('textureMode');
    if (tm) tm.value = mode;
    const u = window.terrainMesh?.material?.uniforms;
    if (u?.uTextureMode) {
        u.uTextureMode.value = uniformVal !== undefined ? uniformVal : (TEXTURE_MODE_ENUM[mode] ?? 2.0);
        u.uTextureMode.needsUpdate = true;
    }
    window.syncOverlayVisibility?.();
}

function restoreSavedTextureMode() {
    if (!patchDeform.autoSwitchedMode) return;
    setTextureModeFast(patchDeform.savedTextureMode || 'satelliteFs', patchDeform.savedUniformMode ?? 2.0);
    patchDeform.autoSwitchedMode = false;
    patchDeform.savedTextureMode = null;
    patchDeform.savedUniformMode = null;
}

function writeMeshArrays(pos, slope, normal) {
    const mesh = window.terrainMesh, base = window.terrainBaseline;
    if (!mesh || !base) return;
    const geo = mesh.geometry;
    geo.attributes.position.array.set(pos);
    geo.attributes.position.needsUpdate = true;
    geo.attributes.aSlopeDeg.array.set(slope);
    geo.attributes.aSlopeDeg.needsUpdate = true;
    if (geo.attributes.normal && normal) {
        geo.attributes.normal.array.set(normal);
        geo.attributes.normal.needsUpdate = true;
    }
    geo.computeBoundingSphere();
    const arr = geo.attributes.position.array;
    // 阶段 5C：局部形变/恢复后让雨粒子重新贴合新的地表高度（采样器实时读取同一 position 数组）
    window.rainSystemInstance?.refreshGround?.();
    // 阶段 6：5B 局部形变/恢复后三维植被小树同步重贴地（只改矩阵 y，不重新抽点）
    window.refreshVegetation3D?.();
    let minY = Infinity, maxY = -Infinity;
    for (let i = 1; i < arr.length; i += 3) { if (arr[i] < minY) minY = arr[i]; if (arr[i] > maxY) maxY = arr[i]; }
    window.updateTerrainSides?.(arr, base.gridSize, base.size, minY, maxY);
    regionP70Cache = { mesh: null, stats: null }; // 坡角场已变化，刷新山地 P70 缓存
}

// 把网格与贴图恢复到基线，并清理形变状态（不清选中态、不改面板 S.beta）
function resetMeshToBaseline() {
    clearTimeout(deformTrailTimer); deformTrailTimer = null;
    const base = window.terrainBaseline;
    if (base && window.terrainMesh && patchDeform.deformed) {
        writeMeshArrays(base.positions, base.slopeDeg, base.normals);
    }
    restoreSavedTextureMode();
    patchDeform.deformed = false;
    patchDeform.lastResult = null;
}

function patchRadiusMeters(patch) {
    return patch.lengthMeters / 2; // AB 剖面总地面长的一半 = 圆半径（地面米）
}

// 5B 核心：对当前选中坡体执行局部形变并同步 3D 属性、贴图模式、AB 剖面、FS 曲线与失稳占比
window.runPatchDeformation = function () {
    const base = window.terrainBaseline;
    if (!activePatch || !base || !window.terrainMesh) return null;
    const u = activePatch.u, v = activePatch.v, radiusPct = activePatch.radiusPct;
    if (patchDeform.origPanelBeta === null) {
        patchDeform.origPanelBeta = S.beta;
        patchDeform.origBetaDeg = activePatch.origBetaDeg ?? activePatch.fitBetaRaw;
        patchDeform.origFitLine = activePatch.origFitLine || computeFitLine(activePatch.profile);
    }
    const orig = patchDeform.origBetaDeg;
    let target = S.beta;
    // 回到原始拟合坡角附近（±0.15°）时精确吸附回基线，触发贴图模式恢复
    if (Math.abs(target - orig) < 0.15) {
        target = orig;
        S.beta = Number(orig.toFixed(1));
        syncInputs();
    }
    const res = deformPatch({
        baselinePositions: base.positions, baselineSlopeDeg: base.slopeDeg,
        gridSize: base.gridSize, size: base.size, spans: base.spans, exaggeration: base.exaggeration,
        centerUV: { u, v }, radiusMeters: patchRadiusMeters(activePatch), dirUV: activePatch.dirUV,
        origBetaDeg: orig, targetBetaDeg: target, maxDeltaDeg: BETA_MAX_DELTA
    });
    writeMeshArrays(res.positions, res.slopeDeg, res.normals);
    patchDeform.lastResult = res;
    patchDeform.deformed = !res.isOriginal;
    if (res.isOriginal) patchDeform.origPanelBeta = null; // 已回到基线，下次重新拖动时重新记录初值

    if (patchDeform.deformed && !patchDeform.autoSwitchedMode) {
        const tm = $('textureMode');
        patchDeform.savedTextureMode = tm?.value || 'satelliteFs';
        patchDeform.savedUniformMode = window.terrainMesh.material.uniforms?.uTextureMode?.value ?? 3.0;
        setTextureModeFast('riskMap');
        patchDeform.autoSwitchedMode = true;
    } else if (!patchDeform.deformed) {
        restoreSavedTextureMode();
    }

    const p = buildPatchData(u, v, radiusPct, true);
    if (p) {
        p.manualBeta = true;
        p.origBetaDeg = orig;
        p.origFitLine = patchDeform.origFitLine;
        activePatch = p;
    }
    window.renderPatchHighlight?.({ u, v, radiusWorld: activePatch.halfLen, profile: activePatch.profile });
    update();
    return res;
};

function schedulePatchDeform() {
    if (!activePatch) return;
    clearTimeout(deformTrailTimer);
    deformTrailTimer = setTimeout(() => {
        deformTrailTimer = null;
        window.runPatchDeformation();
    }, 50); // 50ms 防抖（20fps），拖动停稳后精确落位
}

// 恢复原始地形：写回基线顶点/坡度/法线、还原 S.beta 与贴图模式
window.restoreOriginalTerrain = function (opts = {}) {
    const savedOrigPanelBeta = patchDeform.origPanelBeta;
    resetMeshToBaseline();
    patchDeform.origPanelBeta = null;
    if (activePatch) {
        const u = activePatch.u, v = activePatch.v, rp = activePatch.radiusPct;
        resetBetaSliderRange();
        const p = buildPatchData(u, v, rp, opts.keepManual === true ? activePatch.manualBeta : false);
        if (p) {
            p.origBetaDeg = p.fitBetaRaw;
            p.origFitLine = computeFitLine(p.profile);
            adoptPatchBetaRange(p);
            activePatch = p;
        }
        if (opts.resetBeta !== false) {
            const { min, max } = betaSliderRange();
            const restoreBeta = savedOrigPanelBeta != null
                ? savedOrigPanelBeta : (p ? (p.origBetaDeg ?? p.fitBetaRaw) : 20);
            S.beta = Number(Math.min(max, Math.max(min, restoreBeta)).toFixed(1));
            currentBetaTag = '坡体拟合';
        }
        if (!p) { syncInputs(); update(); return window.getPatchSelection(); }
        patchDeform.origBetaDeg = activePatch.origBetaDeg;
        patchDeform.origPanelBeta = null;
        patchDeform.origFitLine = activePatch.origFitLine;
        window.renderPatchHighlight?.({ u, v, radiusWorld: activePatch.halfLen, profile: activePatch.profile });
        if (opts.resetBeta !== false) syncInputs();
        update();
    }
    return window.getPatchSelection();
};

window.getPatchDeformState = function () {
    const r = patchDeform.lastResult;
    return {
        deformed: patchDeform.deformed,
        autoSwitchedMode: patchDeform.autoSwitchedMode,
        savedTextureMode: patchDeform.savedTextureMode,
        textureMode: $('textureMode')?.value || null,
        origBetaDeg: patchDeform.origBetaDeg,
        panelBeta: S.beta,
        fitBetaRawCurrent: activePatch ? activePatch.fitBetaRaw : null,
        lastResult: r ? {
            isOriginal: r.isOriginal, targetBetaDeg: r.targetBetaDeg, effectiveTargetBetaDeg: r.effectiveTargetBetaDeg,
            fitBetaBefore: r.fitBetaBefore, fitBetaAfter: r.fitBetaAfter, fitBetaRawAfter: r.fitBetaRawAfter,
            changedVertices: r.changedVertices, maxDeltaH: r.maxDeltaH, maxDeltaCap: r.maxDeltaCap,
            clampedTarget: r.clampedTarget, clampedByDeltaH: r.clampedByDeltaH, volumeDeltaM3: r.volumeDeltaM3
        } : null
    };
};

// 供 render3d.js 单击地形回调：选中坡体并自动填充拟合坡角（点选新山体前先还原旧坡体）
window.selectPatchAtUV = function ({ u, v }) {
    if (patchDeform.deformed || patchDeform.autoSwitchedMode || patchDeform.origPanelBeta !== null) resetMeshToBaseline();
    resetBetaSliderRange(); // 先按默认量程建剖面，避免沿用上一块坡体的自适应量程
    const radiusEl = $('patchRadius');
    const radiusPct = radiusEl ? (parseFloat(radiusEl.value) || 15) / 100 : 0.15;
    const patch = buildPatchData(u, v, radiusPct, false);
    if (!patch) return null;
    patch.origBetaDeg = patch.fitBetaRaw;
    patch.origFitLine = computeFitLine(patch.profile);
    adoptPatchBetaRange(patch); // A：滑杆量程随该坡体原始拟合 β 自适应（±15°），初值 = 原始拟合 β
    activePatch = patch;
    patchDeform.origBetaDeg = patch.fitBetaRaw;
    patchDeform.origPanelBeta = null;
    patchDeform.origFitLine = patch.origFitLine;
    applyBetaFromFit(patch);
    syncInputs();
    window.renderPatchHighlight?.({ u: patch.u, v: patch.v, radiusWorld: patch.halfLen, profile: patch.profile });
    // 阶段 6（验收修订）：三维植被只在选中 A—B 剖面圆形范围内出现 → 选中新坡体后按新圆域重采样树站
    window.rebuildVegetation3D?.();
    update(); // 自动坡角写入 S.beta 后必须重算 series，否则 FS 读数/曲线仍停在旧坡角
    return window.getPatchSelection();
};

// 换地形/换地区/手动清除：恢复基线、清空选中态，并按当前山地 P70（无数据退回场景默认）恢复自动坡角
window.clearPatchSelection = function (opts = {}) {
    resetMeshToBaseline();
    resetBetaSliderRange(); // 取消选中后滑杆恢复固定 10°–45°
    activePatch = null;
    patchDeform.origBetaDeg = null;
    patchDeform.origPanelBeta = null;
    patchDeform.origFitLine = null;
    window.clearPatchHighlight?.();
    // 阶段 6（验收修订）：未选中 A—B 剖面圆域时不显示三维植被
    window.rebuildVegetation3D?.();
    if (opts.keepBeta !== true) applyRegionAutoBeta();
    update();
    return window.getPatchSelection();
};

// 仅切换贴图等不改变几何的重建后：网格由 DEM 重建为未形变状态，保留选中与手动标记并刷新高亮贴合
window.refreshPatchSelection = function () {
    resetMeshToBaseline();
    patchDeform.origPanelBeta = null;
    if (!activePatch) { render(); return null; }
    resetBetaSliderRange();
    const p = buildPatchData(activePatch.u, activePatch.v, activePatch.radiusPct, activePatch.manualBeta);
    if (p) {
        p.origBetaDeg = p.fitBetaRaw;
        p.origFitLine = computeFitLine(p.profile);
        adoptPatchBetaRange(p);
        activePatch = p;
        patchDeform.origBetaDeg = p.fitBetaRaw;
        patchDeform.origFitLine = p.origFitLine;
        if (!p.manualBeta) applyBetaFromFit(p);
        syncInputs();
        window.renderPatchHighlight?.({ u: p.u, v: p.v, radiusWorld: p.halfLen, profile: p.profile });
    }
    update();
    return window.getPatchSelection();
};

window.getPatchSelection = function () {
    const stats = getRegionP70Stats();
    return {
        active: !!activePatch,
        betaTag: currentBetaTag,
        panelBeta: S.beta,
        regionP70: stats ? { p70: stats.p70, p90: stats.p90, allP90: stats.allP90, medianElev: stats.medianElev } : null,
        patch: activePatch ? {
            u: activePatch.u, v: activePatch.v, lon: activePatch.lon, lat: activePatch.lat,
            slopeDeg: activePatch.slopeDeg, elev: activePatch.elev,
            fitBetaRaw: activePatch.fitBetaRaw, fitBeta: activePatch.fitBeta,
            aspectCode: activePatch.aspectCode, aspectZh: ASPECT_ZH[activePatch.aspectCode] || '',
            radiusPct: activePatch.radiusPct, lengthMeters: activePatch.lengthMeters,
            manualBeta: activePatch.manualBeta,
            profile: activePatch.profile.map(p => ({ fromA: p.fromA, s: p.s, elev: p.elev, u: p.u, v: p.v }))
        } : null
    };
};

function compute() {
    ({ series, failT } = simulateSlope(SCENARIOS[S.scen], S));
}
function cur() { return series[Math.min(series.length - 1, Math.round(tNow / 0.1))]; }

// 把当前模型状态推给 3D 地形 shader（地形重建后也要重新调用）
window.applyDemoUniforms = function () {
    const mesh = window.terrainMesh;
    if (!mesh || !mesh.material.uniforms) return;
    const p = SCENARIOS[S.scen], c = cur();
    if (!c) return;
    const u = mesh.material.uniforms;
    const set = (k, v) => { if (u[k]) u[k].value = v; };
    set('uSaturation', c.m);
    set('uSoilC', p.c + (S.veg / 100) * p.root);
    set('uTanPhi', Math.tan(p.phi * Math.PI / 180));
    set('uGammaZ', p.gamma * p.z);
    set('uWaterRatio', 9.81 / p.gamma);
    const exEl = document.getElementById('exaggeration');
    set('uExaggeration', exEl ? parseFloat(exEl.value) || 1.5 : 1.5);
    set('uFsOverlayAlpha', S.overlay / 100);
    // 土层厚度耦合与基岩掩膜：β_ref 固定取场景标定坡角 p.beta（32/38/24），不随面板 S.beta 滑杆改变
    set('uBetaRef', getScenarioBetaRef(S.scen));
    set('uThicknessK', S.thicknessK);
    set('uBedrockMask', S.bedrockMask ? 1.0 : 0.0);
    set('uBedrockSlope', BEDROCK_SLOPE_DEG);
    updateFsStatsReadout();
};

// 当前 FS 计算参数（与 shader uniforms 完全一致，供按顶点统计与实测核验共用）
function currentFsParams() {
    const p = SCENARIOS[S.scen], c = cur();
    return {
        soilC: p.c + (S.veg / 100) * p.root,
        tanPhi: Math.tan(p.phi * Math.PI / 180),
        gammaZ: p.gamma * p.z,
        waterRatio: 9.81 / p.gamma,
        saturation: c ? c.m : 0.15,
        betaRef: getScenarioBetaRef(S.scen),
        thicknessK: S.thicknessK,
        bedrockMask: S.bedrockMask,
        bedrockSlopeDeg: BEDROCK_SLOPE_DEG
    };
}

function updateFsStatsReadout() {
    const mesh = window.terrainMesh;
    const arr = mesh?.geometry?.attributes?.aSlopeDeg?.array;
    const ratioEl = $('fsFailRatio'), subEl = $('fsStatsSub');
    if (!arr || arr.length === 0) {
        if (ratioEl) ratioEl.textContent = '—';
        if (subEl) subEl.textContent = '地形尚未生成';
        return null;
    }
    const params = currentFsParams();
    const stats = computeFsStats(arr, params);
    // 同步给浏览器端实测/实验脚本读取（数字与 shader 同色同阈值）
    window.lastFsStats = { ...stats, scen: S.scen, tNow: +tNow.toFixed(2), panelBeta: S.beta, saturation: params.saturation };
    if (ratioEl) {
        ratioEl.textContent = stats.failRatioPct.toFixed(2) + '%';
        ratioEl.style.color = stats.failRatioPct > 5 ? '#f87171' : (stats.failRatioPct >= 1 ? '#fbbf24' : '#4ade80');
    }
    if (subEl) {
        subEl.textContent = `按顶点统计：失稳 ${stats.failCount.toLocaleString()} / 参与FS ${stats.soilCount.toLocaleString()} 顶点`
            + (S.bedrockMask ? `（>55°基岩掩膜 ${stats.bedrockCount.toLocaleString()}）` : '')
            + ` · βref=${params.betaRef}° · 最低FS ${stats.minFs.toFixed(2)}`;
    }
    return window.lastFsStats;
}
window.getFsStats = () => updateFsStatsReadout();

function drawSection() {
    const cv = $('demoSection'); if (!cv) return;
    if (activePatch && activePatch.profile && activePatch.profile.length > 1) {
        drawRealSection(cv, activePatch);
        return;
    }
    const x = cv.getContext('2d'), W = cv.width, H = cv.height, p = SCENARIOS[S.scen], c = cur();
    x.fillStyle = '#0f172a'; x.fillRect(0, 0, W, H); // 不透明深色底，避免导出 PNG 时透明通道丢线丢字
    const beta = S.beta * Math.PI / 180;
    const x0 = 70, y0 = 60, x1 = 470, y1 = y0 + Math.tan(beta) * (x1 - x0) * 0.62, thick = 52;
    x.fillStyle = p.rock;
    x.beginPath(); x.moveTo(0, H); x.lineTo(0, y0 + thick); x.lineTo(x0, y0 + thick);
    x.lineTo(x1, y1 + thick); x.lineTo(W, y1 + thick); x.lineTo(W, H); x.closePath(); x.fill();
    // 失稳后滑动示意定格在最右（阶段 7：失稳即冻结，不再随播放进度滑移）
    const slide = failT !== null && tNow >= failT - 1e-9 ? 1 : 0;
    x.save(); x.translate(slide * 90, slide * Math.tan(beta) * 90 * 0.62);
    x.fillStyle = p.soil;
    x.beginPath(); x.moveTo(x0, y0); x.lineTo(x1, y1); x.lineTo(x1, y1 + thick); x.lineTo(x0, y0 + thick); x.closePath(); x.fill();
    const satH = thick * c.m;
    x.fillStyle = 'rgba(37,99,235,0.55)';
    x.beginPath(); x.moveTo(x0, y0 + thick - satH); x.lineTo(x1, y1 + thick - satH);
    x.lineTo(x1, y1 + thick); x.lineTo(x0, y0 + thick); x.closePath(); x.fill();
    x.strokeStyle = '#ef4444'; x.setLineDash([6, 5]); x.lineWidth = 2;
    x.beginPath(); x.moveTo(x0, y0 + thick); x.lineTo(x1, y1 + thick); x.stroke(); x.setLineDash([]);
    const nT = Math.round(S.veg / 100 * 9);
    for (let i = 0; i < nT; i++) {
        const fx = x0 + 30 + i * (x1 - x0 - 60) / Math.max(1, (nT - 1) || 1);
        const fy = y0 + Math.tan(beta) * (fx - x0) * 0.62;
        x.strokeStyle = '#5b4632'; x.lineWidth = 3;
        x.beginPath(); x.moveTo(fx, fy); x.lineTo(fx, fy - 22); x.stroke();
        x.fillStyle = '#2f9e44'; x.beginPath(); x.arc(fx, fy - 32, 13, 0, 7); x.fill();
        x.strokeStyle = 'rgba(91,70,50,0.7)'; x.lineWidth = 1.5;
        x.beginPath(); x.moveTo(fx, fy); x.lineTo(fx - 8, fy + thick * 0.7);
        x.moveTo(fx, fy); x.lineTo(fx + 8, fy + thick * 0.7); x.stroke();
    }
    x.restore();
    if (tNow < S.dur && S.rainRate > 0) {
        x.strokeStyle = 'rgba(96,165,250,0.85)'; x.lineWidth = 2;
        const n = Math.min(90, S.rainRate * 2);
        for (let i = 0; i < n; i++) {
            const rx = (i * 67 + tNow * 140) % W, ry = (i * 41 + tNow * 260) % (H * 0.55);
            x.beginPath(); x.moveTo(rx, ry); x.lineTo(rx - 4, ry + 14); x.stroke();
        }
    }
    x.font = '13px sans-serif'; x.fillStyle = '#cbd5e1';
    x.fillText('土层 ' + p.z + 'm', x0 + 120, y0 + thick / 2 + 40);
    x.fillText('基岩', 24, H - 16);
    x.fillStyle = '#60a5fa';
    x.fillText('地下水位（饱和度 ' + Math.round(c.m * 100) + '%）', x1 - 190, y1 + thick - 8);
    x.fillStyle = '#f87171'; x.fillText('潜在滑动面', x0 + 6, y0 + thick + 34);
    x.font = 'bold 14px sans-serif';
    x.strokeStyle = 'rgba(4,10,20,0.92)'; x.lineWidth = 5; x.lineJoin = 'round';
    x.strokeText('示意图：点击三维地形选择坡体后显示真实 A—B 剖面', 18, 26);
    x.fillStyle = '#e2e8f0'; x.fillText('示意图：点击三维地形选择坡体后显示真实 A—B 剖面', 18, 26);
    if (slide > 0) { x.font = 'bold 20px sans-serif'; x.fillStyle = '#f87171'; x.fillText('滑坡发生！', W - 150, 40); }
}

// 选中坡体后的真实 A—B 剖面：横轴地面水平距离（米）、纵轴真实海拔（米，不乘夸张）
function drawRealSection(cv, patch) {
    const x = cv.getContext('2d'), W = cv.width, H = cv.height, p = SCENARIOS[S.scen], c = cur();
    const prof = patch.profile;
    x.fillStyle = '#0f172a'; x.fillRect(0, 0, W, H); // 不透明深色底
    const pad = { l: 62, r: 20, t: 64, b: 42 }, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    let minE = Infinity, maxE = -Infinity;
    for (const pt of prof) { if (pt.elev < minE) minE = pt.elev; if (pt.elev > maxE) maxE = pt.elev; }
    const relief = Math.max(30, maxE - minE);
    const eMin = minE - relief * 0.2, eMax = maxE + relief * 0.3;
    const L = Math.max(1, prof[prof.length - 1].fromA - prof[0].fromA);
    const X = d => pad.l + iw * (d / L);
    const Y = e => pad.t + ih * ((eMax - e) / (eMax - eMin));

    // 网格与坐标刻度
    x.font = '11px sans-serif'; x.lineWidth = 1;
    const rawStep = (eMax - eMin) / 4;
    const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const niceStep = [1, 2, 2.5, 5, 10].map(k => k * mag).find(s => s >= rawStep) || mag * 10;
    for (let v = Math.ceil(eMin / niceStep) * niceStep; v <= eMax; v += niceStep) {
        x.strokeStyle = 'rgba(148,163,184,0.28)';
        x.beginPath(); x.moveTo(pad.l, Y(v)); x.lineTo(W - pad.r, Y(v)); x.stroke();
        x.fillStyle = '#cbd5e1'; x.textAlign = 'right'; x.fillText(v.toFixed(0) + 'm', pad.l - 6, Y(v) + 4);
    }
    for (let k = 0; k <= 4; k++) {
        const d = L * k / 4, px = X(d);
        x.strokeStyle = 'rgba(148,163,184,0.22)';
        x.beginPath(); x.moveTo(px, pad.t); x.lineTo(px, H - pad.b); x.stroke();
        x.fillStyle = '#cbd5e1'; x.textAlign = 'center';
        x.fillText(L >= 2000 ? (d / 1000).toFixed(1) + 'km' : Math.round(d) + 'm', px, H - pad.b + 16);
    }
    x.textAlign = 'left';

    // 拟合直线参数：若已保存基线原始回归线则固定不变，作为形变前后对照基准
    const origLine = patch.origFitLine || (() => { let sx = 0, sy = 0; for (const pt of prof) { sx += pt.fromA; sy += pt.elev; } const mx = sx / prof.length, my = sy / prof.length; let cov = 0, vari = 0; for (const pt of prof) { const dx = pt.fromA - mx; cov += dx * (pt.elev - my); vari += dx * dx; } const b = vari > 1e-9 ? cov / vari : 0; return { aInt: my - b * mx, bSlope: b }; })();
    const bSlope = origLine.bSlope, aInt = origLine.aInt;

    const soilPx = Math.min(34, ih * 0.12); // 土层厚度为读图示意厚度（纵轴真实米仅对应地表线），避免 3m 土层缩成亚像素不可见
    x.save();
    x.beginPath(); x.rect(pad.l, pad.t - 12, iw, ih + 12); x.clip();

    // 基岩
    x.fillStyle = p.rock;
    x.beginPath(); x.moveTo(X(0), Y(prof[0].elev) + soilPx);
    prof.forEach(pt => x.lineTo(X(pt.fromA), Y(pt.elev) + soilPx));
    x.lineTo(X(L), H + 40); x.lineTo(X(0), H + 40); x.closePath(); x.fill();

    // 潜在滑动位移仅作视觉提示，真实地形剖面线本身不平移篡改；失稳后定格（阶段 7）
    const slide = failT !== null && tNow >= failT - 1e-9 ? 1 : 0;

    // 土层与饱和水位带（蓝色厚度 = 示意土层厚度 × 当前饱和度 c.m）
    x.fillStyle = p.soil;
    x.beginPath(); x.moveTo(X(0), Y(prof[0].elev));
    prof.forEach(pt => x.lineTo(X(pt.fromA), Y(pt.elev)));
    for (let i = prof.length - 1; i >= 0; i--) x.lineTo(X(prof[i].fromA), Y(prof[i].elev) + soilPx);
    x.closePath(); x.fill();

    x.fillStyle = 'rgba(37,99,235,0.62)';
    x.beginPath();
    prof.forEach((pt, i) => { const yy = Y(pt.elev) + soilPx * (1 - c.m); i ? x.lineTo(X(pt.fromA), yy) : x.moveTo(X(pt.fromA), yy); });
    for (let i = prof.length - 1; i >= 0; i--) x.lineTo(X(prof[i].fromA), Y(prof[i].elev) + soilPx);
    x.closePath(); x.fill();

    // 潜在滑动面（土层底界，红虚线）
    x.strokeStyle = '#ef4444'; x.setLineDash([6, 5]); x.lineWidth = 2;
    x.beginPath();
    prof.forEach((pt, i) => { const yy = Y(pt.elev) + soilPx; i ? x.lineTo(X(pt.fromA), yy) : x.moveTo(X(pt.fromA), yy); });
    x.stroke(); x.setLineDash([]);

    // 地形线性拟合坡面线（灰虚线，仅作真实地形参考，固定不变）
    x.strokeStyle = 'rgba(148,163,184,0.85)'; x.setLineDash([5, 4]); x.lineWidth = 1.5;
    x.beginPath(); x.moveTo(X(0), Y(aInt)); x.lineTo(X(L), Y(aInt + bSlope * L)); x.stroke(); x.setLineDash([]);

    // 当前坡面线（亮黄实线）：斜率 = tan(S.beta)，绕剖面高程均值点旋转；
    // 未形变时绕原剖面均值点，形变后绕当前剖面均值点，直观对照目标坡角与形变后地形折线。
    const mx = (prof.reduce((s, p) => s + p.fromA, 0) / prof.length);
    const my = (prof.reduce((s, p) => s + p.elev, 0) / prof.length);
    const tanBeta = Math.tan(S.beta * Math.PI / 180);
    const eSlope = d => my + tanBeta * (mx - d); // A→B 沿下坡方向下降

    // 真实地形剖面折线（白色实线，绝不篡改）
    x.strokeStyle = '#f8fafc'; x.lineWidth = 2.5;
    x.beginPath(); prof.forEach((pt, i) => { i ? x.lineTo(X(pt.fromA), Y(pt.elev)) : x.moveTo(X(pt.fromA), Y(pt.elev)); }); x.stroke();

    // 坡面线画在真实地形线之上，便于观察 β 拖动效果
    x.strokeStyle = '#facc15'; x.lineWidth = 3;
    x.beginPath(); x.moveTo(X(0), Y(eSlope(0))); x.lineTo(X(L), Y(eSlope(L))); x.stroke();

    // 植被图标（随植被疏密度滑块变化的小树符号，叠在真实地表线上）
    const nT = Math.round(S.veg / 100 * 8);
    for (let i = 0; i < nT; i++) {
        const idx = Math.min(prof.length - 1, Math.round((i + 0.5) / nT * (prof.length - 1)));
        const tx = X(prof[idx].fromA), ty = Y(prof[idx].elev);
        x.fillStyle = '#22c55e';
        x.beginPath(); x.arc(tx, ty - 9, 5, 0, 7); x.fill();
    }

    // 降雨动画斜线
    if (tNow < S.dur && S.rainRate > 0) {
        x.strokeStyle = 'rgba(96,165,250,0.55)'; x.lineWidth = 1.5;
        const n = Math.min(60, S.rainRate);
        for (let i = 0; i < n; i++) {
            const rx = pad.l + (i * 67 + tNow * 140) % iw, ry = pad.t + (i * 41 + tNow * 260) % (ih * 0.6);
            x.beginPath(); x.moveTo(rx, ry); x.lineTo(rx - 4, ry + 12); x.stroke();
        }
    }
    x.restore();

    // A / B 端点标记（略向剖面内侧偏移避免与纵轴刻度字相碰）
    for (const [label, pt, col, dxOff] of [['A', prof[0], '#38bdf8', 14], ['B', prof[prof.length - 1], '#facc15', -14]]) {
        const px = X(pt.fromA) + dxOff, py = Math.max(pad.t + 4, Y(pt.elev) - 20);
        x.fillStyle = col; x.beginPath(); x.arc(px, py, 10, 0, Math.PI * 2); x.fill();
        x.fillStyle = '#0f172a'; x.font = 'bold 12px sans-serif'; x.textAlign = 'center';
        x.fillText(label, px, py + 4);
    }
    x.textAlign = 'left';

    // 标题与图例
    x.font = 'bold 13px sans-serif'; x.fillStyle = '#f1f5f9';
    x.fillText(`剖面 A—B（真实地形，总长约 ${(L / 1000).toFixed(2)} km）`, pad.l, 22);
    x.font = '11px sans-serif'; x.fillStyle = '#94a3b8';
    x.fillText(`A→B 沿最陡下降方向 · 坡向 ${patch.aspectCode}（${ASPECT_ZH[patch.aspectCode] || ''}） · 坡面 β=${S.beta.toFixed(1)}°（${currentBetaTag}） · ${patchDeform.deformed ? `当前拟合 ${patch.fitBetaRaw.toFixed(1)}° / 原始拟合 ${(patch.origBetaDeg ?? patch.fitBetaRaw).toFixed(1)}°` : `地形拟合 ${patch.fitBetaRaw.toFixed(1)}°`}`, pad.l, 39);
    // 在坡面线右段直接标注当前 β（深色描边保证压在地形线上也可读）
    const dTag = L * 0.62, eTag = eSlope(dTag); const tagX = X(dTag), tagY = Y(eTag) - 9;
    if (tagY > pad.t + 12 && tagY < H - pad.b - 6) {
        const tagTxt = `β=${S.beta.toFixed(1)}°`;
        x.font = 'bold 12px sans-serif'; x.textAlign = 'center';
        x.lineWidth = 4; x.strokeStyle = 'rgba(15,23,42,0.92)'; x.lineJoin = 'round';
        x.strokeText(tagTxt, tagX, tagY); x.fillStyle = '#facc15'; x.fillText(tagTxt, tagX, tagY);
        x.textAlign = 'left';
    }
    const legends = [[p.soil, '土层'], [p.rock, '基岩'], ['#2563eb', `水位 ${Math.round(c.m * 100)}%`], ['#ef4444', '滑动面'], ['#facc15', `坡面 β=${S.beta.toFixed(1)}°`], ['#94a3b8', '地形拟合']];
    let lx = pad.l;
    x.font = '11px sans-serif';
    legends.forEach(([col, txt]) => {
        x.fillStyle = col; x.fillRect(lx, 48, 10, 8);
        x.fillStyle = '#cbd5e1'; x.fillText(txt, lx + 14, 57);
        lx += txt.length * 12 + 30;
    });
    if (slide > 0) { x.font = 'bold 15px sans-serif'; x.fillStyle = '#f87171'; x.fillText('滑坡发生！', W - 110, 22); }
}

function updatePatchDom() {
    const tagEl = $('betaSourceTag');
    if (tagEl) {
        tagEl.textContent = currentBetaTag;
        const colors = {
            '山地P70': 'rgba(16,185,129,0.18)', '坡体拟合': 'rgba(14,165,233,0.22)',
            '手动': 'rgba(245,158,11,0.25)', 'AI指令': 'rgba(139,92,246,0.25)', '场景默认': 'rgba(51,65,85,0.8)'
        };
        tagEl.style.background = colors[currentBetaTag] || colors['场景默认'];
        tagEl.style.color = currentBetaTag === '山地P70' ? '#6ee7b7' : (currentBetaTag === '坡体拟合' ? '#7dd3fc' : (currentBetaTag === '手动' ? '#fcd34d' : '#cbd5e1'));
    }
    const stats = getRegionP70Stats();
    const regEl = $('regionBetaInfo');
    if (regEl) {
        const baseTxt = stats && Number.isFinite(stats.p70)
            ? `本区典型坡度 ${stats.p70.toFixed(1)}°（山地P70）· 陡坡参考 P90 ${stats.p90.toFixed(1)}°`
            : `本区典型坡度 场景默认 ${SCENARIOS[S.scen].beta}°（地形未就绪）`;
        // 选中坡体时量程随该坡体原始拟合 β 自适应（±15°），显式标出当前可调范围
        const rangeHint = activePatch ? ` · 可调形变范围 ${betaSliderRange().min.toFixed(1)}°–${betaSliderRange().max.toFixed(1)}°（原始 β±${BETA_MAX_DELTA}°）` : '';
        regEl.textContent = baseTxt + rangeHint;
    }
    // 读数口径说明：大字 FS 是「代表坡角」均质坡的结果，热力图是逐点真实坡度，两者分开标注
    const basisEl = $('fsBasisNote');
    if (basisEl) {
        if (activePatch) {
            const isManual = currentBetaTag === '手动' || currentBetaTag === 'AI指令';
            basisEl.textContent = `读数口径：选中坡体${isManual ? `手动坡角 β=${S.beta.toFixed(1)}°` : `拟合坡角 β=${S.beta.toFixed(1)}°（${currentBetaTag}）`}的均质坡体；热力图按各点真实坡度逐点计算（点位 FS 见下方）`;
        } else {
            basisEl.textContent = `读数口径：区域代表坡角 β=${S.beta.toFixed(1)}°（${currentBetaTag}）的均质坡体；热力图按各点真实坡度逐点计算`;
        }
    }
    const stEl = $('patchStatusText');
    const defStEl = $('patchDeformStatus');
    const restoreBtn = $('restoreTerrainBtn');
    const canRestore = !!(activePatch && patchDeform.deformed);
    if (restoreBtn) {
        restoreBtn.disabled = !canRestore;
        restoreBtn.className = canRestore
            ? 'px-2 py-0.5 rounded text-[11px] bg-amber-600 text-white border border-amber-500 cursor-pointer hover:bg-amber-500'
            : 'px-2 py-0.5 rounded text-[11px] bg-slate-800 text-slate-500 border border-slate-700 cursor-not-allowed';
        restoreBtn.style.width = 'auto'; restoreBtn.style.minWidth = '0';
    }
    if (defStEl) {
        if (activePatch) {
            const orig = patchDeform.origBetaDeg ?? activePatch.origBetaDeg ?? activePatch.fitBetaRaw;
            const rM = patchRadiusMeters(activePatch);
            const rTxt = rM >= 1000 ? `${(rM / 1000).toFixed(2)} km` : `${Math.round(rM)} m`;
            const clampNote = patchDeform.lastResult && (patchDeform.lastResult.clampedTarget || patchDeform.lastResult.clampedByDeltaH) ? '（已按安全边界钳制）' : '';
            const status = patchDeform.deformed
                ? `三维形变中：目标 β=${S.beta.toFixed(1)}° → 剖面重拟合 ${activePatch.fitBetaRaw.toFixed(1)}°${clampNote}`
                : '未形变：拖动上方坡角滑块，可使该坡体三维网格同步变陡/变缓';
            defStEl.textContent = `已选坡体：中心(${activePatch.lon.toFixed(4)}, ${activePatch.lat.toFixed(4)}) · 半径 ${rTxt} · 原始 β ${orig.toFixed(1)}° → 当前 β ${S.beta.toFixed(1)}°｜${status}（局部坡体形变为教学演示，非实测地形）`;
            defStEl.classList.remove('hidden');
            defStEl.classList.toggle('text-amber-300', patchDeform.deformed);
            defStEl.classList.toggle('text-slate-400', !patchDeform.deformed);
        } else {
            defStEl.textContent = '';
            defStEl.classList.add('hidden');
        }
    }
    if (!stEl) return;
    if (activePatch) {
        stEl.textContent = `已选中坡体 · ${activePatch.manualBeta ? '坡角手动锁定（不被自动覆盖）' : '坡角随坡体自动联动'}`;
        stEl.style.color = '#7dd3fc';
        $('patchSlope').textContent = activePatch.slopeDeg.toFixed(1) + '°';
        $('patchAspect').textContent = `${activePatch.aspectCode}·${ASPECT_ZH[activePatch.aspectCode] || ''}`;
        $('patchElev').textContent = Math.round(activePatch.elev) + ' m';
        $('patchFitBeta').textContent = activePatch.fitBetaRaw.toFixed(1) + '°';
        // 方案 3：选中坡体时，面板大字 FS = 该坡体代表坡角的均质坡结果；
        // 另给「点位 FS」（与热力图同口径：真实点坡度 + k 耦合，逐帧随饱和度变化）与「拟合β FS」做对照
        const pointFs = fsForSlope(activePatch.slopeDeg, currentFsParams());
        const pfEl = $('patchPointFs');
        if (pfEl) {
            pfEl.textContent = pointFs.toFixed(2);
            pfEl.style.color = pointFs < 1 ? '#f87171' : (pointFs < 1.1 ? '#fbbf24' : '#4ade80');
        }
        const sp = SCENARIOS[S.scen], sc = cur();
        const fitFs = factorOfSafety({
            betaDeg: activePatch.fitBeta, z: sp.z, gamma: sp.gamma, c: sp.c, phiDeg: sp.phi,
            rootCohesion: (S.veg / 100) * sp.root, saturation: sc.m
        }).fs;
        const ffEl = $('patchFitFs');
        if (ffEl) {
            ffEl.textContent = fitFs.toFixed(2);
            ffEl.style.color = fitFs < 1 ? '#f87171' : (fitFs < 1.1 ? '#fbbf24' : '#4ade80');
        }
        $('patchCoord').textContent = `经 ${activePatch.lon.toFixed(4)} 纬 ${activePatch.lat.toFixed(4)} · AB长 ${(activePatch.lengthMeters / 1000).toFixed(2)} km`;
        $('patchSectionTitle').textContent = '剖面 A—B（真实地形剖面）';
    } else {
        stEl.textContent = '未选中：单击 3D 地形选择坡体（拖拽旋转不误选）';
        stEl.style.color = '';
        $('patchSlope').textContent = '—';
        $('patchAspect').textContent = '—';
        $('patchElev').textContent = '—';
        $('patchFitBeta').textContent = '—';
        for (const id of ['patchPointFs', 'patchFitFs']) {
            const el = $(id); if (el) { el.textContent = '—'; el.style.color = ''; }
        }
        $('patchCoord').textContent = '选中后显示经纬度与 AB 方向';
        $('patchSectionTitle').textContent = '边坡剖面示意（未选中坡体）';
    }
}

function drawChart() {
    const cv = $('demoChart'); if (!cv) return;
    const x = cv.getContext('2d'), W = cv.width, H = cv.height;
    x.clearRect(0, 0, W, H);
    const pad = { l: 44, r: 14, t: 14, b: 28 }, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    // 纵轴随数据自适应：缓坡时 FS 可达 2–4；固定 1.8 上限会把 >1.8 的曲线钳成顶部平线（看起来“无起伏”）。
    // FS 理论上无上限，下限按数据取到 0.5 以下（最陡/饱和时可能 <0.8）。
    let dataMax = 1.8, dataMin = 0.5;
    for (const s of series) { if (s.fs > dataMax) dataMax = s.fs; if (s.fs < dataMin) dataMin = s.fs; }
    const fsMax = Math.max(1.8, Math.ceil(dataMax * 1.08 * 2) / 2); // 0.5 步长向上取整，留 8% 顶部余量
    const fsMin = Math.min(0.5, Math.floor(dataMin * 10) / 10);
    const X = t => pad.l + iw * t / 72;
    const Y = fs => pad.t + ih * (fsMax - Math.max(fsMin, Math.min(fsMax, fs))) / (fsMax - fsMin);
    // 刻度：按 5 等分选 1/2/2.5/5×10^k 的整齐步长
    const rawStep = (fsMax - fsMin) / 5;
    const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(v => v >= rawStep) || mag * 10;
    const dec = step < 0.5 ? 2 : (Number.isInteger(step) ? 0 : 1);
    x.strokeStyle = 'rgba(148,163,184,0.35)'; x.lineWidth = 1; x.font = '12px sans-serif';
    for (let v = Math.ceil(fsMin / step) * step; v <= fsMax + 1e-9; v += step) {
        x.beginPath(); x.moveTo(pad.l, Y(v)); x.lineTo(W - pad.r, Y(v)); x.stroke();
        x.fillStyle = '#94a3b8'; x.fillText(v.toFixed(dec), 8, Y(v) + 4);
    }
    x.strokeStyle = '#ef4444'; x.setLineDash([6, 5]);
    x.beginPath(); x.moveTo(pad.l, Y(1)); x.lineTo(W - pad.r, Y(1)); x.stroke(); x.setLineDash([]);
    x.fillStyle = '#f87171'; x.font = '11px sans-serif';
    x.fillText('FS=1', W - pad.r - 34, Y(1) - 5);
    x.fillStyle = '#94a3b8'; x.font = '12px sans-serif';
    [0, 24, 48, 72].forEach(v => x.fillText(v + 'h', X(v) - 8, H - 8));
    x.strokeStyle = 'rgba(148,163,184,0.45)'; x.lineWidth = 2; x.beginPath();
    series.forEach((s, i) => i ? x.lineTo(X(s.t), Y(s.fs)) : x.moveTo(X(s.t), Y(s.fs))); x.stroke();
    x.strokeStyle = '#3b82f6'; x.lineWidth = 3; x.beginPath();
    series.filter(s => s.t <= tNow).forEach((s, i) => i ? x.lineTo(X(s.t), Y(s.fs)) : x.moveTo(X(s.t), Y(s.fs))); x.stroke();
    const c = cur();
    x.fillStyle = c.fs < 1 ? '#ef4444' : '#3b82f6';
    x.beginPath(); x.arc(X(c.t), Y(c.fs), 6, 0, 7); x.fill();
    if (failT !== null) {
        // 阶段 7：失稳时刻 → 72h 的冻结段画成水平虚线，加失稳点标记与「已失稳」文字
        const fsFail = series[Math.min(series.length - 1, Math.round(failT / 0.1))].fs;
        const fx = X(failT), fy = Y(fsFail);
        x.strokeStyle = '#f87171'; x.lineWidth = 2; x.setLineDash([5, 4]);
        x.beginPath(); x.moveTo(fx, fy); x.lineTo(X(72), fy); x.stroke(); x.setLineDash([]);
        x.strokeStyle = 'rgba(248,113,113,0.6)'; x.lineWidth = 1; x.setLineDash([3, 3]);
        x.beginPath(); x.moveTo(fx, pad.t); x.lineTo(fx, pad.t + ih); x.stroke(); x.setLineDash([]);
        x.fillStyle = '#ef4444'; x.beginPath(); x.arc(fx, fy, 5, 0, 7); x.fill();
        x.fillStyle = '#fca5a5'; x.font = 'bold 12px sans-serif';
        const label = '已失稳 ' + failT.toFixed(1) + 'h';
        const tw = x.measureText(label).width;
        x.fillText(label, Math.min(W - pad.r - tw, Math.max(pad.l + 4, fx + 6)), Math.max(pad.t + 12, fy - 8));
    }
}

function render() {
    const c = cur(), p = SCENARIOS[S.scen];
    $('demoT').textContent = tNow.toFixed(0);
    $('demoRain').textContent = Math.round(c.rain);
    $('demoM').textContent = Math.round(c.m * 100) + '%';
    $('demoU').textContent = c.u.toFixed(1);
    const fsEl = $('demoFs');
    // 失稳判定为「首次 FS<1」：定格值常为 0.999x，两位小数会四舍五入成 1.00 与「已失稳」矛盾，故贴近 1 的下方显示 3 位
    fsEl.textContent = (c.fs < 1 && c.fs > 0.995) ? c.fs.toFixed(3) : c.fs.toFixed(2);
    fsEl.style.color = c.fs < 1 ? '#f87171' : (c.fs < 1.1 ? '#fbbf24' : '#4ade80');
    const st = $('demoStatus');
    st.textContent = c.fs < 1 ? '已失稳' : (c.fs < 1.1 ? '临界状态' : '稳定');
    st.style.color = fsEl.style.color;
    const failedNow = failT !== null && tNow >= failT - 1e-9;
    $('demoVerdict').textContent = failT === null
        ? '72 小时内不失稳'
        : (failedNow ? '已于 ' + failT.toFixed(1) + ' 小时失稳（曲线已冻结）' : '预计 ' + failT.toFixed(1) + ' 小时失稳');
    $('demoBetaVal').textContent = S.beta;
    $('demoRainRateVal').textContent = S.rainRate;
    $('demoDurVal').textContent = S.dur;
    $('demoVegVal').textContent = S.veg;
    const ov = $('demoOverlayVal'); if (ov) ov.textContent = S.overlay;
    const kSel = $('fsThicknessK'); if (kSel && kSel.value !== String(S.thicknessK)) kSel.value = String(S.thicknessK);
    const bmEl = $('fsBedrockMask'); if (bmEl && bmEl.checked !== S.bedrockMask) bmEl.checked = S.bedrockMask;
    $('demoDesc').textContent = p.desc + '（土层 ' + p.z + 'm，c′=' + p.c + ' kPa，φ′=' + p.phi + '°，入渗上限 ' + p.Ks + ' mm/h）';
    document.querySelectorAll('#demoScen button').forEach(b => {
        const on = b.dataset.k === S.scen;
        b.classList.toggle('bg-blue-600', on); b.classList.toggle('text-white', on);
        b.classList.toggle('bg-slate-700', !on); b.classList.toggle('text-slate-300', !on);
    });
    // 说明：旧版独立“降雨时序”菜单已并入本演示面板，不再向重复滑块同步读数。
    updatePatchDom();
    drawSection(); drawChart();
    // 阶段 6：植被滑块（含场景预设与 AI 指令改 veg）同步驱动三维地表小树棵数
    window.setVegetation3D?.(S.veg);
    window.applyDemoUniforms();
}

function syncInputs() {
    $('demoBeta').value = S.beta; $('demoRainRate').value = S.rainRate;
    $('demoDur').value = S.dur; $('demoVeg').value = S.veg;
    $('demoDrainage').checked = S.drainage;
}
function update() { compute(); render(); }

// 阶段 5C：演示降雨粒子统一入口——播放中且雨强>0 才生成粒子（密度随雨强分档），否则清空
function syncRainParticles() {
    const inst = window.rainSystemInstance;
    if (!inst) return;
    const active = playing && tNow < S.dur && S.rainRate > 0;
    inst.setIntensity(active ? rainIntensity(S.rainRate) : 0, RAIN_MAX_PARTICLES);
    inst.setOpacity(active ? 1.0 : 0.0);
}
window.isDemoRainPlaying = () => playing && tNow < S.dur && S.rainRate > 0;

window.initDemoPanel = function () {
    if (!$('demoScen')) return;
    const scenDiv = $('demoScen');
    Object.entries(SCENARIOS).forEach(([k, v]) => {
        const b = document.createElement('button');
        b.textContent = v.name; b.dataset.k = k;
        b.className = 'px-2 py-1 rounded-full text-xs border border-slate-600 bg-slate-700 text-slate-300';
        b.onclick = () => {
            S.scen = k; S.beta = v.beta; S.veg = v.veg; tNow = 0;
            currentBetaTag = '场景默认';
            if (activePatch) {
                // 选中坡体时场景默认坡角也需落在自适应量程内，避免滑杆显示与 S.beta 不一致
                const { min, max } = betaSliderRange();
                S.beta = Math.min(max, Math.max(min, S.beta));
                activePatch.manualBeta = true;
            }
            syncInputs(); update();
        };
        scenDiv.appendChild(b);
    });
    [['demoBeta', 'beta'], ['demoRainRate', 'rainRate'], ['demoDur', 'dur'], ['demoVeg', 'veg'], ['demoOverlay', 'overlay']]
        .forEach(([id, key]) => $(id).addEventListener('input', e => {
            // 在覆盖 S.beta 之前记录进入形变前的面板坡角，保证「恢复原始地形」准确还原拖动前初值
            if (key === 'beta' && activePatch && patchDeform.origPanelBeta === null) patchDeform.origPanelBeta = S.beta;
            S[key] = +e.target.value;
            if (key === 'beta') {
                currentBetaTag = '手动';
                if (activePatch) activePatch.manualBeta = true;
            }
            update();
            if (key === 'rainRate') syncRainParticles(); // 5C：播放中拖雨强，粒子密度立即跟着分档
            if (key === 'beta') schedulePatchDeform(); // 5B：选中坡体时 50ms 防抖驱动局部三维形变；无选中只改面板
        }));
    // 松手（change）立即完成形变，不等防抖计时器
    $('demoBeta')?.addEventListener('change', () => {
        if (!activePatch) return;
        clearTimeout(deformTrailTimer); deformTrailTimer = null;
        window.runPatchDeformation();
    });
    // 坡体圆半径滑杆（5%–30%）：实时更新圆环、AB 剖面与剖面折线；非手动坡角时同步更新拟合坡角
    const radiusEl = $('patchRadius');
    if (radiusEl) radiusEl.addEventListener('input', () => {
        const val = parseFloat(radiusEl.value) || 15;
        const rv = $('patchRadiusVal'); if (rv) rv.textContent = val.toFixed(0) + '%';
        if (activePatch) {
            const p = buildPatchData(activePatch.u, activePatch.v, val / 100, activePatch.manualBeta);
            if (p) {
                p.origBetaDeg = activePatch.origBetaDeg;
                p.origFitLine = activePatch.origFitLine;
                activePatch = p;
                if (!p.manualBeta && !patchDeform.deformed) applyBetaFromFit(p);
                syncInputs();
            }
            if (patchDeform.deformed) {
                window.runPatchDeformation(); // 半径改变时按新圆域重算当前目标形变
                return;
            }
            window.renderPatchHighlight?.({ u: p.u, v: p.v, radiusWorld: p.halfLen, profile: p.profile });
            // 阶段 6（验收修订）：坡体圆半径变化 → 树数上限与圆内树站随新圆域重采样
            window.rebuildVegetation3D?.();
        }
        update();
    });
    const clearBtn = $('clearPatchBtn');
    if (clearBtn) clearBtn.addEventListener('click', () => { window.clearPatchSelection(); });
    const restoreBtn = $('restoreTerrainBtn');
    if (restoreBtn) restoreBtn.addEventListener('click', () => { window.restoreOriginalTerrain(); });
    $('demoDrainage').addEventListener('change', e => { S.drainage = e.target.checked; update(); });
    const kSel = $('fsThicknessK');
    if (kSel) kSel.addEventListener('change', e => { S.thicknessK = +e.target.value; render(); });
    const bmEl = $('fsBedrockMask');
    if (bmEl) bmEl.addEventListener('change', e => { S.bedrockMask = e.target.checked; render(); });
    // 供实验脚本/演示控制三档耦合系数与掩膜开关，不重置降雨时刻 tNow
    window.setFsCalibration = ({ thicknessK, bedrockMask } = {}) => {
        if (Number.isFinite(thicknessK)) S.thicknessK = thicknessK;
        if (typeof bedrockMask === 'boolean') S.bedrockMask = bedrockMask;
        render();
        return window.lastFsStats;
    };
    $('demoReset').onclick = () => { tNow = 0; playing = false; $('demoPlay').textContent = '▶ 播放 72 小时'; render(); syncRainParticles(); };
    $('demoPlay').onclick = () => {
        // 阶段 7：播完 72h 或在失稳时刻定格后，再点播放从 0 重新开始
        if (tNow >= 72 || (failT !== null && tNow >= failT - 1e-9)) tNow = 0;
        playing = !playing; lastTs = null;
        $('demoPlay').textContent = playing ? '⏸ 暂停' : '▶ 播放 72 小时';
        // 演示播放时切到 FS 风险图，并让降雨粒子配合（阶段 5C：统一走 syncRainParticles）
        const tm = $('textureMode');
        if (playing && tm && tm.value !== 'riskMap' && tm.value !== 'satelliteFs') {
            setTextureModeFast('riskMap'); // 直接改 shader uniform，不重建几何，保留局部形变
        }
        syncRainParticles();
    };
    // 默认进入演示视角：卫星影像 + FS 叠加
    const tm = $('textureMode'); if (tm) tm.value = 'satelliteFs';
    syncInputs(); update();
    function loop(ts) {
        if (playing) {
            if (lastTs) tNow = Math.min(72, tNow + (ts - lastTs) / 1000 * 6);
            lastTs = ts;
            // 阶段 7：播放到首次失稳时刻自动定格（不再播到 72h 让曲线回升/波动）
            const reachedFail = failT !== null && tNow >= failT - 1e-9;
            if (reachedFail) {
                tNow = failT; playing = false;
                $('demoPlay').textContent = '▶ 重新播放';
                syncRainParticles(); // 定格即停雨：粒子清空，避免停在半空
            } else if (tNow >= 72) {
                playing = false; $('demoPlay').textContent = '▶ 再播一次';
            } else {
                const raining = tNow < S.dur && S.rainRate > 0;
                if (window.rainSystemInstance) {
                    window.rainSystemInstance.setOpacity(raining ? 1.0 : 0.0);
                    if (raining) window.rainSystemInstance.update(0.016, Math.max(0.3, S.rainRate / 40));
                }
            }
            render();
        }
        requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
};

// 供大模型交互层调用：应用一条已校验指令并播放
window.applyDemoCommand = function (cmd) {
    if (activePatch && Number.isFinite(cmd.beta) && patchDeform.origPanelBeta === null) patchDeform.origPanelBeta = S.beta;
    if (cmd.scen && SCENARIOS[cmd.scen]) S.scen = cmd.scen;
    if (Number.isFinite(cmd.beta)) {
        let nb = cmd.beta;
        // 选中坡体时把 AI 指令坡角也钳进当前自适应滑杆量程，保证面板读数与三维形变目标一致
        if (activePatch) { const { min, max } = betaSliderRange(); nb = Math.min(max, Math.max(min, nb)); }
        S.beta = nb;
    }
    if (Number.isFinite(cmd.rainRate)) S.rainRate = cmd.rainRate;
    if (Number.isFinite(cmd.dur)) S.dur = cmd.dur;
    if (Number.isFinite(cmd.veg)) S.veg = cmd.veg;
    if (typeof cmd.drainage === 'boolean') S.drainage = cmd.drainage;
    currentBetaTag = 'AI指令';
    if (activePatch) activePatch.manualBeta = true;
    tNow = 0; syncInputs(); update();
    // 5B：存在选中坡体且指令改变坡角时，同步触发局部三维形变（与滑块同链路、同 ±15°/[min(orig,2°),60] 钳制）；无选中只改面板
    if (activePatch && Number.isFinite(cmd.beta)) window.runPatchDeformation();
    const btn = $('demoPlay');
    if (btn && !playing) btn.click();
};
// 当前参数 + 模拟结果摘要（讲解生成/问答的上下文，数字全部来自模型计算）
window.getDemoState = function () {
    const p = SCENARIOS[S.scen];
    const fsMin = Math.min(...series.map(x => x.fs));
    const satPeak = Math.max(...series.map(x => x.m));
    const fsMinRounded = +fsMin.toFixed(2) >= 1 ? +fsMin.toFixed(3) : +fsMin.toFixed(2);
    const state = {
        scen: S.scen, scenarioName: p.name, beta: S.beta, rainRate: S.rainRate,
        dur: S.dur, veg: S.veg, drainage: S.drainage,
        fsInit: +series[0].fs.toFixed(2), fsMin: fsMinRounded,
        failT: failT === null ? null : +failT.toFixed(1),
        fsAtFail: failT === null ? null : +series[Math.round(failT / 0.1)].fs.toFixed(4),
        tNow: +tNow.toFixed(2),
        satPeak: +satPeak.toFixed(2), rainTotal: Math.round(S.rainRate * S.dur)
    };
    // 选中坡体时附带当前自适应坡角量程，指令解析/校验按它钳制 beta
    if (activePatch) state.betaRange = [betaSliderRange().min, betaSliderRange().max];
    return state;
};
