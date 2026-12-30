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

const S = { scen: 'residual', beta: 32, rainRate: 25, dur: 24, veg: 60, drainage: false, overlay: 100, thicknessK: 0.01, bedrockMask: true };
let tNow = 0, playing = false, lastTs = null, series = [], failT = null;
const $ = id => document.getElementById(id);

// 阶段 5A：坡体点选状态（只读联动，不改三维网格顶点）
let activePatch = null;          // { u, v, lon, lat, radiusPct, dirUV, halfLen, profile, slopeDeg, elev, fitBetaRaw, fitBeta, aspectCode, manualBeta }
let currentBetaTag = '场景默认'; // 坡角来源标签：山地P70 / 坡体拟合 / 手动 / 场景默认 / AI指令
let regionP70Cache = { mesh: null, stats: null };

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

function betaSliderRange() {
    const el = $('demoBeta');
    const min = parseFloat(el?.min); const max = parseFloat(el?.max);
    return { min: Number.isFinite(min) ? min : 20, max: Number.isFinite(max) ? max : 45 };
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

// 供 render3d.js 单击地形回调：选中坡体并自动填充拟合坡角
window.selectPatchAtUV = function ({ u, v }) {
    const radiusEl = $('patchRadius');
    const radiusPct = radiusEl ? (parseFloat(radiusEl.value) || 15) / 100 : 0.15;
    const patch = buildPatchData(u, v, radiusPct, false);
    if (!patch) return null;
    activePatch = patch;
    applyBetaFromFit(patch);
    syncInputs();
    window.renderPatchHighlight?.({ u: patch.u, v: patch.v, radiusWorld: patch.halfLen, profile: patch.profile });
    update(); // 自动坡角写入 S.beta 后必须重算 series，否则 FS 读数/曲线仍停在旧坡角
    return window.getPatchSelection();
};

// 换地形/换地区/手动清除：清空选中态，并按当前山地 P70（无数据退回场景默认）恢复自动坡角
window.clearPatchSelection = function (opts = {}) {
    activePatch = null;
    window.clearPatchHighlight?.();
    if (opts.keepBeta !== true) applyRegionAutoBeta();
    update();
    return window.getPatchSelection();
};

// 仅切换贴图等不改变几何的重建后：保留选中与手动标记，重采样剖面并刷新 3D 高亮贴合
window.refreshPatchSelection = function () {
    if (!activePatch) { render(); return null; }
    const p = buildPatchData(activePatch.u, activePatch.v, activePatch.radiusPct, activePatch.manualBeta);
    if (p) {
        activePatch = p;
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
    const slide = failT !== null && tNow > failT ? Math.min(1, (tNow - failT) / 6) : 0;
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

    // 拟合直线参数（最小二乘：elev = a + b*fromA）
    let sx = 0, sy = 0;
    for (const pt of prof) { sx += pt.fromA; sy += pt.elev; }
    const mx = sx / prof.length, my = sy / prof.length;
    let cov = 0, vari = 0;
    for (const pt of prof) { const dx = pt.fromA - mx; cov += dx * (pt.elev - my); vari += dx * dx; }
    const bSlope = vari > 1e-9 ? cov / vari : 0, aInt = my - bSlope * mx;

    const soilPx = Math.min(34, ih * 0.12); // 土层厚度为读图示意厚度（纵轴真实米仅对应地表线），避免 3m 土层缩成亚像素不可见
    x.save();
    x.beginPath(); x.rect(pad.l, pad.t - 12, iw, ih + 12); x.clip();

    // 基岩
    x.fillStyle = p.rock;
    x.beginPath(); x.moveTo(X(0), Y(prof[0].elev) + soilPx);
    prof.forEach(pt => x.lineTo(X(pt.fromA), Y(pt.elev) + soilPx));
    x.lineTo(X(L), H + 40); x.lineTo(X(0), H + 40); x.closePath(); x.fill();

    // 潜在滑动位移仅作视觉提示，真实地形剖面线本身不平移篡改
    const slide = failT !== null && tNow > failT ? Math.min(1, (tNow - failT) / 6) : 0;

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

    // 当前坡面线（亮黄实线）：斜率 = tan(S.beta)，绕剖面高程均值点 (mx,my) 旋转，
    // 拖动坡角滑块时实时变化，与固定不变的地形拟合线区分开。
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
    x.fillText(`A→B 沿最陡下降方向 · 坡向 ${patch.aspectCode}（${ASPECT_ZH[patch.aspectCode] || ''}） · 坡面 β=${S.beta.toFixed(1)}°（${currentBetaTag}） · 地形拟合 ${patch.fitBetaRaw.toFixed(1)}°`, pad.l, 39);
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
        regEl.textContent = stats && Number.isFinite(stats.p70)
            ? `本区典型坡度 ${stats.p70.toFixed(1)}°（山地P70）· 陡坡参考 P90 ${stats.p90.toFixed(1)}°`
            : `本区典型坡度 场景默认 ${SCENARIOS[S.scen].beta}°（地形未就绪）`;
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
        x.fillStyle = '#f87171'; x.font = 'bold 13px sans-serif';
        x.fillText('失稳 ' + failT.toFixed(1) + 'h', X(failT) - 24, Y(1) - 10);
    }
}

function render() {
    const c = cur(), p = SCENARIOS[S.scen];
    $('demoT').textContent = tNow.toFixed(0);
    $('demoRain').textContent = Math.round(c.rain);
    $('demoM').textContent = Math.round(c.m * 100) + '%';
    $('demoU').textContent = c.u.toFixed(1);
    const fsEl = $('demoFs');
    fsEl.textContent = c.fs.toFixed(2);
    fsEl.style.color = c.fs < 1 ? '#f87171' : (c.fs < 1.1 ? '#fbbf24' : '#4ade80');
    const st = $('demoStatus');
    st.textContent = c.fs < 1 ? '已失稳' : (c.fs < 1.1 ? '临界状态' : '稳定');
    st.style.color = fsEl.style.color;
    $('demoVerdict').textContent = failT !== null ? ('预计 ' + failT.toFixed(1) + ' 小时失稳') : '72 小时内不失稳';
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
    window.applyDemoUniforms();
}

function syncInputs() {
    $('demoBeta').value = S.beta; $('demoRainRate').value = S.rainRate;
    $('demoDur').value = S.dur; $('demoVeg').value = S.veg;
    $('demoDrainage').checked = S.drainage;
}
function update() { compute(); render(); }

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
            if (activePatch) activePatch.manualBeta = true;
            syncInputs(); update();
        };
        scenDiv.appendChild(b);
    });
    [['demoBeta', 'beta'], ['demoRainRate', 'rainRate'], ['demoDur', 'dur'], ['demoVeg', 'veg'], ['demoOverlay', 'overlay']]
        .forEach(([id, key]) => $(id).addEventListener('input', e => {
            S[key] = +e.target.value;
            if (key === 'beta') {
                currentBetaTag = '手动';
                if (activePatch) activePatch.manualBeta = true;
            }
            update();
        }));
    // 坡体圆半径滑杆（5%–30%）：实时更新圆环、AB 剖面与剖面折线；非手动坡角时同步更新拟合坡角
    const radiusEl = $('patchRadius');
    if (radiusEl) radiusEl.addEventListener('input', () => {
        const val = parseFloat(radiusEl.value) || 15;
        const rv = $('patchRadiusVal'); if (rv) rv.textContent = val.toFixed(0) + '%';
        if (activePatch) {
            const p = buildPatchData(activePatch.u, activePatch.v, val / 100, activePatch.manualBeta);
            if (p) {
                activePatch = p;
                if (!p.manualBeta) applyBetaFromFit(p);
                syncInputs();
                window.renderPatchHighlight?.({ u: p.u, v: p.v, radiusWorld: p.halfLen, profile: p.profile });
            }
        }
        update();
    });
    const clearBtn = $('clearPatchBtn');
    if (clearBtn) clearBtn.addEventListener('click', () => { window.clearPatchSelection(); });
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
    $('demoReset').onclick = () => { tNow = 0; playing = false; $('demoPlay').textContent = '▶ 播放 72 小时'; render(); };
    $('demoPlay').onclick = () => {
        if (tNow >= 72) tNow = 0;
        playing = !playing; lastTs = null;
        $('demoPlay').textContent = playing ? '⏸ 暂停' : '▶ 播放 72 小时';
        // 演示播放时切到 FS 风险图，并让降雨粒子配合
        const tm = $('textureMode');
        if (playing && tm && tm.value !== 'riskMap' && tm.value !== 'satelliteFs') {
            tm.value = 'riskMap';
            window.syncOverlayVisibility?.();
            window.generate3DTerrain?.();
        }
        if (window.rainSystemInstance) {
            window.rainSystemInstance.setIntensity(Math.min(1, S.rainRate / 60), 12000);
            window.rainSystemInstance.setOpacity(playing && tNow < S.dur ? 1.0 : 0.0);
        }
    };
    // 默认进入演示视角：卫星影像 + FS 叠加
    const tm = $('textureMode'); if (tm) tm.value = 'satelliteFs';
    syncInputs(); update();
    function loop(ts) {
        if (playing) {
            if (lastTs) tNow = Math.min(72, tNow + (ts - lastTs) / 1000 * 6);
            lastTs = ts;
            if (window.rainSystemInstance) {
                window.rainSystemInstance.setOpacity(tNow < S.dur ? 1.0 : 0.0);
                window.rainSystemInstance.update(0.016, Math.max(0.3, S.rainRate / 40));
            }
            if (tNow >= 72) { playing = false; $('demoPlay').textContent = '▶ 再播一次'; }
            render();
        }
        requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
};

// 供大模型交互层调用：应用一条已校验指令并播放
window.applyDemoCommand = function (cmd) {
    S.scen = cmd.scen; S.beta = cmd.beta; S.rainRate = cmd.rainRate;
    S.dur = cmd.dur; S.veg = cmd.veg; S.drainage = cmd.drainage;
    currentBetaTag = 'AI指令';
    if (activePatch) activePatch.manualBeta = true;
    tNow = 0; syncInputs(); update();
    const btn = $('demoPlay');
    if (btn && !playing) btn.click();
};
// 当前参数 + 模拟结果摘要（讲解生成/问答的上下文，数字全部来自模型计算）
window.getDemoState = function () {
    const p = SCENARIOS[S.scen];
    const fsMin = Math.min(...series.map(x => x.fs));
    const satPeak = Math.max(...series.map(x => x.m));
    return {
        scen: S.scen, scenarioName: p.name, beta: S.beta, rainRate: S.rainRate,
        dur: S.dur, veg: S.veg, drainage: S.drainage,
        fsInit: +series[0].fs.toFixed(2), fsMin: +fsMin.toFixed(2),
        failT: failT === null ? null : +failT.toFixed(1),
        satPeak: +satPeak.toFixed(2), rainTotal: Math.round(S.rainRate * S.dur)
    };
};
