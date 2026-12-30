// 滑坡演示面板：场景预设 + 安全系数模型 + 剖面图/FS曲线
// 与 3D 地形共用同一模型：饱和度与土参数经 shader uniforms 传入，
// 地形每个像素按自身坡角计算 FS 上色（shaders.js 模式3）。
import { SCENARIOS, simulateSlope } from './slopeModel.js';
import { computeFsStats, getScenarioBetaRef, BEDROCK_SLOPE_DEG } from './fsField.js';

const S = { scen: 'residual', beta: 32, rainRate: 25, dur: 24, veg: 60, drainage: false, overlay: 100, thicknessK: 0.01, bedrockMask: true };
let tNow = 0, playing = false, lastTs = null, series = [], failT = null;
const $ = id => document.getElementById(id);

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
    const x = cv.getContext('2d'), W = cv.width, H = cv.height, p = SCENARIOS[S.scen], c = cur();
    x.clearRect(0, 0, W, H);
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
    if (slide > 0) { x.font = 'bold 20px sans-serif'; x.fillText('滑坡发生！', W - 150, 40); }
}

function drawChart() {
    const cv = $('demoChart'); if (!cv) return;
    const x = cv.getContext('2d'), W = cv.width, H = cv.height;
    x.clearRect(0, 0, W, H);
    const pad = { l: 44, r: 14, t: 14, b: 28 }, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const fsMax = 1.8, fsMin = 0.5;
    const X = t => pad.l + iw * t / 72;
    const Y = fs => pad.t + ih * (fsMax - Math.max(fsMin, Math.min(fsMax, fs))) / (fsMax - fsMin);
    x.strokeStyle = 'rgba(148,163,184,0.35)'; x.lineWidth = 1; x.font = '12px sans-serif';
    [0.75, 1, 1.25, 1.5].forEach(v => {
        x.beginPath(); x.moveTo(pad.l, Y(v)); x.lineTo(W - pad.r, Y(v)); x.stroke();
        x.fillStyle = '#94a3b8'; x.fillText(v.toFixed(2), 8, Y(v) + 4);
    });
    x.strokeStyle = '#ef4444'; x.setLineDash([6, 5]);
    x.beginPath(); x.moveTo(pad.l, Y(1)); x.lineTo(W - pad.r, Y(1)); x.stroke(); x.setLineDash([]);
    x.fillStyle = '#94a3b8';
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
        b.onclick = () => { S.scen = k; S.beta = v.beta; S.veg = v.veg; tNow = 0; syncInputs(); update(); };
        scenDiv.appendChild(b);
    });
    [['demoBeta', 'beta'], ['demoRainRate', 'rainRate'], ['demoDur', 'dur'], ['demoVeg', 'veg'], ['demoOverlay', 'overlay']]
        .forEach(([id, key]) => $(id).addEventListener('input', e => { S[key] = +e.target.value; update(); }));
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
