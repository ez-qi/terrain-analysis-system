import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const REPO = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const OUT_DIR = REPO + '\\docs\\screenshots\\patch-deform';
const MET_DIR = OUT_DIR + '\\metrics';
mkdirSync(MET_DIR, { recursive: true });

let gitCommit = 'unknown', branch = '';
try {
  gitCommit = execSync('git rev-parse HEAD', { cwd: REPO, encoding: 'utf8' }).trim();
  branch = execSync('git branch --show-current', { cwd: REPO, encoding: 'utf8' }).trim();
} catch {}

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9780 + Math.floor(Math.random() * 100);
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu-sandbox', '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader', `--remote-debugging-port=${PORT}`, '--window-size=1440,900',
  `--user-data-dir=${process.env.TEMP}\\cdp-s5bo-${Date.now()}`,
  '--proxy-server=http://127.0.0.1:7897', '--proxy-bypass-list=localhost;127.0.0.1', 'about:blank'
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
let wsUrl, browserVersion = '';
for (let i = 0; i < 60; i++) {
  try {
    const ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
    const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const p = l.find(t => t.type === 'page');
    if (p && ver) { wsUrl = p.webSocketDebuggerUrl; browserVersion = ver.Browser; break; }
  } catch {}
  await sleep(300);
}
const ws = new WebSocket(wsUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    const s = (m.params.args || []).map(a => a.value ?? a.description ?? '').join(' ');
    if (!/net::|Failed to load resource|403|429|satellite|天地图|tiles/i.test(s)) errs.push(s.slice(0, 400));
  }
});
const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error('EVAL ERR: ' + (r.result.exceptionDetails.exception?.description || JSON.stringify(r.result.exceptionDetails)));
  return r.result?.result?.value;
};
const shot = async name => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT_DIR}\\${name}.png`, Buffer.from(r.result.data, 'base64'));
};
const shotCanvas = async (canvasId, name) => {
  const url = await ev(`document.getElementById('${canvasId}').toDataURL('image/png')`);
  writeFileSync(`${OUT_DIR}\\${name}.png`, Buffer.from(url.split(',')[1], 'base64'));
};

await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'http://localhost:3000/?s5bo=' + Date.now() });

let loaded = false;
for (let i = 0; i < 120; i++) {
  await sleep(500);
  loaded = await ev(`document.getElementById('loading')?.style.display === 'none' && !!window.terrainMesh && typeof window.runPatchDeformation === 'function'`).catch(() => false);
  if (loaded) break;
}
if (!loaded) throw new Error('页面首次地形加载超时');
await sleep(1500);

const results = {
  phase: '5B-patch-deform-adaptive-range', branch, gitCommit, gitDirty: true, date: new Date().toISOString(),
  params: { meshSize: 5000, gridSize: 128, exaggeration: 1.5, scen: 'residual', rainRate: 25, dur: 24, veg: 60, thicknessK: 0.01, bedrockMask: true, patchRadiusPct: '默认 15（未改滑杆）', defaultTextureMode: 'satelliteFs' },
  nodeVersion: process.version, browserVersion,
  offlineOrFallback: false, site: {}, sweep: [], restore: {}, clear: {}, aiCommand: {}, consoleErrors: []
};

function setViewAndScrollScript() {
  return `(() => {
    const mesh = window.terrainMesh;
    mesh.geometry.computeBoundingBox();
    const bb = mesh.geometry.boundingBox;
    const dir = { x: 0.72, y: 0.78, z: 1.0 };
    const len = Math.hypot(dir.x, dir.y, dir.z), dist = 9000;
    window.controls3d.target.set(0, (bb.min.y + bb.max.y) * 0.45, 0);
    window.camera3d.position.set(dir.x / len * dist, dir.y / len * dist, dir.z / len * dist).add(window.controls3d.target);
    window.controls3d.update();
    document.getElementById('patchStatusText').scrollIntoView({ block: 'start', behavior: 'instant' });
    const side = document.getElementById('sidebar');
    if (side) side.scrollTop = Math.max(0, document.getElementById('restoreTerrainBtn').getBoundingClientRect().top - side.getBoundingClientRect().top - 140 + side.scrollTop);
  })()`;
}

// 加载泰山（5000m / 128 网格，坡体半径保持默认 15%）
await ev(`(() => {
  window.clearPatchSelection?.({ keepBeta: true });
  const ms = document.getElementById('meshSize'); ms.value = 5000; document.getElementById('meshSizeVal').innerText = '5000 米';
  const gs = document.getElementById('gridSize'); gs.value = 128;
  const ex = document.getElementById('exaggeration'); ex.value = 1.5;
  const tm = document.getElementById('textureMode'); tm.value = 'satelliteFs';
  window.selectPreset(117.10, 36.25, '泰山');
})()`);
let ready = false;
for (let i = 0; i < 150; i++) {
  await sleep(500);
  ready = await ev(`document.getElementById('loading').style.display === 'none' && !!window.terrainMesh && window.activeName === '泰山' && document.getElementById('measureName').innerText === '泰山'`).catch(() => false);
  if (ready) { await sleep(1000); break; }
}
if (!ready) throw new Error('泰山地形加载超时');
await ev(`(() => {
  const b = document.querySelector('#demoScen button[data-k="residual"]'); if (b) b.click();
  window.setFsCalibration({ thicknessK: 0.01, bedrockMask: true });
  const pb = document.getElementById('demoPlay'); if (pb.textContent.includes('暂停')) pb.click();
  document.getElementById('demoReset').click();
})()`);

// 搜索普通缓坡代表点（默认 15% 半径，UV∈[0.2,0.8]，fitBetaRaw ∈ [3.5, 8.5]，取最接近 6° 者）
const cand = await ev(`(() => {
  const mesh = window.terrainMesh;
  const pos = mesh.geometry.attributes.position.array;
  const sl = mesh.geometry.attributes.aSlopeDeg.array;
  const nV = sl.length, gs = Math.round(Math.sqrt(nV)) - 1, n = gs + 1;
  const size = 5000, exag = 1.5;
  const heights = new Float32Array(nV);
  for (let i = 0; i < nV; i++) heights[i] = pos[i * 3 + 1] / exag;
  const span = window.terrainBaseline.spans.x;
  const spans = { x: span, z: span };
  const radiusPct = parseFloat(document.getElementById('patchRadius').value) / 100;
  return Promise.resolve(import('/js/patchProfile.js').then(pp => {
    let best = null;
    for (let r = Math.round(gs * 0.2); r <= Math.round(gs * 0.8); r += 1) {
      for (let c = Math.round(gs * 0.2); c <= Math.round(gs * 0.8); c += 1) {
        const u = c / gs, v = r / gs;
        const g = pp.profileGradient(heights, gs, u, v, span, span);
        const dirUV = pp.steepestDescentDirUV(g.dhdx, g.dhdz, span, span);
        const prof = pp.sampleProfile(heights, gs, size, { u, v }, dirUV, radiusPct * size, 64, spans);
        const fit = pp.fitSlopeRawDeg(prof);
        if (fit < 3.5 || fit > 8.5) continue;
        const score = Math.abs(fit - 6);
        if (!best || score < best.score) best = { u, v, fitBetaRaw: fit, score };
      }
    }
    return best || { u: 0.5, v: 0.5, fitBetaRaw: null, radiusPct };
  }));
})()`);
if (cand.fitBetaRaw == null) throw new Error('未找到 3.5°–8.5° 缓坡候选点');
results.site = { name: '泰山', lon: 117.10, lat: 36.25, centerUV: { u: cand.u, v: cand.v }, expectedFitBetaRaw: cand.fitBetaRaw };

await ev(`window.selectPatchAtUV({ u: ${cand.u}, v: ${cand.v} })`);
await sleep(400);
await ev(setViewAndScrollScript());

const afterSelect = await ev(`(() => {
  const el = document.getElementById('demoBeta');
  const sel = window.getPatchSelection(), ds = window.getPatchDeformState(), st = window.getFsStats();
  return {
    sliderMin: parseFloat(el.min), sliderMax: parseFloat(el.max),
    sliderValue: parseFloat(el.value),
    panelBeta: sel.panelBeta, panelBetaText: document.getElementById('demoBetaVal').textContent,
    fitBetaRaw: sel.patch.fitBetaRaw, fitBeta: sel.patch.fitBeta,
    origBetaDeg: ds.origBetaDeg, deformed: ds.deformed,
    textureMode: document.getElementById('textureMode').value,
    uTextureMode: window.terrainMesh.material.uniforms.uTextureMode.value,
    regionBetaInfo: document.getElementById('regionBetaInfo').textContent,
    fsFailRatioPct: st.failRatioPct, minFs: st.minFs,
    baselineVertexCount: window.terrainBaseline.positions.length / 3
  };
})()`);
results.site.afterSelect = afterSelect;
await shot('ordinary-before-satelliteFs');
await shotCanvas('demoSection', 'ordinary-section-before');

// 全行程扫描：从滑块 min 到 max 等分 9 个采样点，全部走真实滑块 input 事件链路
const sweep = [];
const N = 9;
for (let i = 0; i < N; i++) {
  const val = +(afterSelect.sliderMin + (afterSelect.sliderMax - afterSelect.sliderMin) * (i / (N - 1))).toFixed(1);
  await ev(`(() => { const el = document.getElementById('demoBeta'); el.value = ${val}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(260);
  const row = await ev(`(() => {
    const el = document.getElementById('demoBeta');
    const ds = window.getPatchDeformState(), st = window.getFsStats(), sel = window.getPatchSelection(), b = window.terrainBaseline;
    const pos = window.terrainMesh.geometry.attributes.position.array, bp = b.positions;
    const gs = b.gridSize, nSide = gs + 1, size = b.size, span = b.spans.x;
    const Rm = sel.patch.lengthMeters / 2, cu = sel.patch.u, cv = sel.patch.v;
    let outsideMaxDeltaM = 0, changed = 0;
    for (let r = 0; r < nSide; r++) {
      const gz = (r / gs - cv) * span;
      for (let c = 0; c < nSide; c++) {
        const i = r * nSide + c;
        const gx = (c / gs - cu) * span;
        const dy = Math.abs(pos[i * 3 + 1] - bp[i * 3 + 1]) / b.exaggeration;
        if (dy > 0) changed++;
        if (Math.hypot(gx, gz) >= Rm && dy > outsideMaxDeltaM) outsideMaxDeltaM = dy;
      }
    }
    const r = ds.lastResult;
    return {
      sliderValue: parseFloat(el.value), panelBeta: window.getDemoState().beta,
      requestedTarget: r ? r.targetBetaDeg : null,
      effectiveTarget: r ? r.effectiveTargetBetaDeg : null,
      fitBetaRawAfter: r ? +r.fitBetaRawAfter.toFixed(2) : null,
      changedVertices: r ? r.changedVertices : null, changedByDiff: changed,
      isOriginal: r ? r.isOriginal : null, clampedTarget: r ? r.clampedTarget : null,
      clampedByDeltaH: r ? r.clampedByDeltaH : null,
      maxDeltaH: r ? +r.maxDeltaH.toFixed(1) : 0,
      fsFailRatioPct: st.failRatioPct, minFs: st.minFs,
      outsideMaxDisplacementMeters: outsideMaxDeltaM,
      textureMode: ds.textureMode, uTextureMode: window.terrainMesh.material.uniforms.uTextureMode.value
    };
  })()`);
  sweep.push(row);
  if (i === 0) await shotCanvas('demoSection', 'ordinary-section-min');
  if (i === 4) { await shot('ordinary-mid-deform'); await shotCanvas('demoSection', 'ordinary-section-mid'); }
  if (i === N - 1) {
    await shot('ordinary-steepMax-riskMap');
    await shotCanvas('demoSection', 'ordinary-section-max');
    await ev(`(() => {
      const sel = window.getPatchSelection().patch, size = window.terrainBaseline.size;
      const pos = window.terrainMesh.geometry.attributes.position.array, gs = window.terrainBaseline.gridSize;
      const hAt = (u,v) => { const c=Math.round(u*gs), r=Math.round(v*gs); return pos[(r*(gs+1)+c)*3+1]; };
      const cx = (sel.u - 0.5) * size, cz = (sel.v - 0.5) * size, cy = hAt(sel.u, sel.v);
      window.controls3d.target.set(cx, cy, cz);
      window.camera3d.position.set(cx + 900, cy + 1200, cz + 1600);
      window.controls3d.update();
    })()`);
    await sleep(300);
    await shot('ordinary-closeup-max');
    await ev(setViewAndScrollScript());
  }
}
results.sweep = sweep;

// 拖回原始拟合坡角：应精确回到基线并自动切回 satelliteFs
await ev(`(() => {
  const el = document.getElementById('demoBeta');
  el.value = +window.getPatchDeformState().origBetaDeg.toFixed(1);
  el.dispatchEvent(new Event('input', { bubbles: true }));
})()`);
await sleep(300);
const backToOrig = await ev(`(() => {
  const ds = window.getPatchDeformState(), b = window.terrainBaseline, pos = window.terrainMesh.geometry.attributes.position.array;
  let maxDiff = 0; for (let i = 0; i < pos.length; i++) { const d = Math.abs(pos[i] - b.positions[i]); if (d > maxDiff) maxDiff = d; }
  return {
    panelBeta: window.getDemoState().beta, deformed: ds.deformed,
    isOriginal: ds.lastResult?.isOriginal, changedVertices: ds.lastResult?.changedVertices,
    maxVertexDiffVsBaseline: maxDiff, textureMode: ds.textureMode,
    uTextureMode: window.terrainMesh.material.uniforms.uTextureMode.value
  };
})()`);
results.backToOrig = backToOrig;

// 拖到 max 后再点击「恢复原始地形」按钮
await ev(`(() => { const el = document.getElementById('demoBeta'); el.value = parseFloat(el.max); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await sleep(300);
results.restore = await ev(`(() => {
  const btn = document.getElementById('restoreTerrainBtn');
  const wasDisabledBefore = btn.disabled;
  btn.click();
  const b = window.terrainBaseline, pos = window.terrainMesh.geometry.attributes.position.array;
  let maxDiff = 0; for (let i = 0; i < pos.length; i++) { const d = Math.abs(pos[i] - b.positions[i]); if (d > maxDiff) maxDiff = d; }
  const ds = window.getPatchDeformState(), el = document.getElementById('demoBeta');
  return {
    buttonWasEnabledDuringDeform: !wasDisabledBefore,
    buttonDisabledAfterRestore: btn.disabled,
    maxVertexDiffVsBaseline: maxDiff,
    panelBetaAfterRestore: window.getDemoState().beta,
    sliderMinAfterRestore: parseFloat(el.min), sliderMaxAfterRestore: parseFloat(el.max),
    textureModeAfterRestore: ds.textureMode,
    uTextureModeAfterRestore: window.terrainMesh.material.uniforms.uTextureMode.value,
    fsFailRatioAfterRestorePct: window.getFsStats().failRatioPct
  };
})()`);
await sleep(250);
await shot('ordinary-restored');

// AI 指令联动（缓坡、自适应量程）：把这块坡变陡 5 度 → orig+5°
results.aiCommand = await ev(`(async () => {
  const cp = await import('/js/commandParser.js');
  const beforeBeta = window.getDemoState().beta;
  const cmd = cp.parseCommandLocal('把这块坡变陡 5 度', window.getDemoState());
  window.applyDemoCommand(cmd);
  const pb = document.getElementById('demoPlay'); if (pb.textContent.includes('暂停')) pb.click();
  await new Promise(r => setTimeout(r, 200));
  const ds = window.getPatchDeformState(), sel = window.getPatchSelection(), el = document.getElementById('demoBeta');
  const out = {
    origBetaDeg: +ds.origBetaDeg.toFixed(2), cmdBeta: +cmd.beta.toFixed(2),
    beforeBeta, afterBeta: window.getDemoState().beta,
    sliderMin: parseFloat(el.min), sliderMax: parseFloat(el.max),
    effectiveTarget: ds.lastResult?.effectiveTargetBetaDeg, clampedTarget: ds.lastResult?.clampedTarget,
    fitBetaRawAfter: ds.lastResult?.fitBetaRawAfter, changedVertices: ds.lastResult?.changedVertices,
    maxDeltaH: ds.lastResult?.maxDeltaH, deformed: ds.deformed, textureMode: ds.textureMode
  };
  window.restoreOriginalTerrain();
  return out;
})()`);

// 取消选中：滑杆量程应恢复固定 10°–45°
results.clear = await ev(`(() => {
  window.clearPatchSelection();
  const el = document.getElementById('demoBeta'), sel = window.getPatchSelection();
  return {
    active: sel.active, sliderMin: parseFloat(el.min), sliderMax: parseFloat(el.max),
    panelBeta: sel.panelBeta, betaTag: sel.betaTag, deformStateAfterClear: window.getPatchDeformState().deformed
  };
})()`);

results.consoleErrors = errs;
writeFileSync(`${MET_DIR}\\s5b-ordinary-results.json`, JSON.stringify(results, null, 2), 'utf8');

ws.close(); chrome.kill();
console.log(JSON.stringify({
  site: results.site,
  sweep: results.sweep.map(r => ({ v: r.sliderValue, beta: r.panelBeta, eff: r.effectiveTarget, fitAfter: r.fitBetaRawAfter, changed: r.changedVertices, diff: r.changedByDiff, isOrig: r.isOriginal, maxDH: r.maxDeltaH, fail: +r.fsFailRatioPct.toFixed(3), out: r.outsideMaxDisplacementMeters, tm: r.textureMode })),
  backToOrig: results.backToOrig, restore: results.restore, aiCommand: results.aiCommand, clear: results.clear,
  errors: results.consoleErrors
}, null, 2));

