import { spawn, execSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '..', '..', '..');
const OUT_DIR = path.join(REPO, 'docs', 'screenshots', 'rain-on-slope');
const MET_DIR = path.join(OUT_DIR, 'metrics');
mkdirSync(MET_DIR, { recursive: true });

let gitCommit = 'unknown', branch = '';
try {
  gitCommit = execSync('git rev-parse HEAD', { cwd: REPO, encoding: 'utf8' }).trim();
  branch = execSync('git branch --show-current', { cwd: REPO, encoding: 'utf8' }).trim();
} catch {}

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9900 + Math.floor(Math.random() * 80);
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu-sandbox', '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader', `--remote-debugging-port=${PORT}`, '--window-size=1440,900',
  `--user-data-dir=${process.env.TEMP}\\cdp-s5c-${Date.now()}`,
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
  writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(r.result.data, 'base64'));
};

await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'http://localhost:3000/?s5c=' + Date.now() });

let loaded = false;
for (let i = 0; i < 140; i++) {
  await sleep(500);
  loaded = await ev(`document.getElementById('loading')?.style.display === 'none' && !!window.terrainMesh && !!window.terrainHeightSampler && !!window.rainSystemInstance && typeof window.selectPatchAtUV === 'function'`).catch(() => false);
  if (loaded) break;
}
if (!loaded) throw new Error('页面首次地形加载超时');
await sleep(1200);

const results = {
  phase: '5C-rain-on-slope', branch, gitCommit, gitDirty: true, date: new Date().toISOString(),
  params: {
    site: '泰山', lon: 117.10, lat: 36.25, meshSize: 5000, gridSize: 128, exaggeration: 1.5,
    rainRates: [0, 8, 25, 60], maxParticles: 12000, demoDur: 72, defaultTextureMode: 'satelliteFs',
    expectedCounts: { 0: 0, 8: 1600, 25: 5000, 60: 12000 }
  },
  nodeVersion: process.version, browserVersion,
  offlineOrFallback: false, demSource: null, demSources: {}, rainRates: {}, deformCheck: {}, consoleErrors: []
};

const setOverview = `(() => {
  const mesh = window.terrainMesh;
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  const dir = { x: 0.62, y: 0.55, z: 1.0 };
  const len = Math.hypot(dir.x, dir.y, dir.z), dist = 7200;
  window.controls3d.target.set(0, (bb.min.y + bb.max.y) * 0.45, 0);
  window.camera3d.position.set(dir.x / len * dist, dir.y / len * dist, dir.z / len * dist).add(window.controls3d.target);
  window.controls3d.update();
})()`;

await ev(`(() => {
  window.clearPatchSelection?.({ keepBeta: true });
  const ms = document.getElementById('meshSize'); ms.value = 5000;
  const gs = document.getElementById('gridSize'); gs.value = 128;
  const ex = document.getElementById('exaggeration'); ex.value = 1.5;
  const tm = document.getElementById('textureMode'); tm.value = 'satelliteFs';
  window.selectPreset(117.10, 36.25, '泰山');
})()`);
let ready = false;
for (let i = 0; i < 150; i++) {
  await sleep(500);
  ready = await ev(`document.getElementById('loading').style.display === 'none' && !!window.terrainMesh && window.activeName === '泰山' && document.getElementById('measureName').innerText === '泰山' && !!window.terrainHeightSampler && window.terrainHeightSampler.positions === window.terrainMesh.geometry.attributes.position.array`).catch(() => false);
  if (ready) break;
}
if (!ready) throw new Error('泰山地形加载超时');
await sleep(1000);

// 统一演示初始态
await ev(`(() => {
  const b = document.querySelector('#demoScen button[data-k="residual"]'); if (b) b.click();
  const dur = document.getElementById('demoDur'); dur.value = 72; dur.dispatchEvent(new Event('input', { bubbles: true }));
  const pb = document.getElementById('demoPlay'); if (pb.textContent.includes('暂停')) pb.click();
  document.getElementById('demoReset').click();
})()`);
await ev(setOverview);
await sleep(400);

results.demSource = await ev(`window.lastDemFetchMeta?.source || 'unknown'`);
results.demSources['泰山'] = { source: results.demSource, resolution: await ev(`window.lastDemFetchMeta?.resolution || null`), satelliteZoom: await ev(`window.lastSatelliteInfo?.zoom || null`) };

async function collectStats() {
  return await ev(`(() => {
    const inst = window.rainSystemInstance;
    const st = inst.getStats();
    const pos = inst.positions || (inst.geometry && inst.geometry.attributes.position.array) || [];
    let sampleOk = 0, sampleN = 0, sampleMinClear = null;
    if (inst.count > 0) {
      const step = Math.max(1, Math.floor(inst.count / 100));
      for (let i = 0; i < inst.count && sampleN < 100; i += step) {
        const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
        const g = window.terrainHeightAt(x, z);
        sampleN++;
        if (g !== null && y >= g - 1e-6) sampleOk++;
        if (g !== null) { const c = y - g; if (sampleMinClear === null || c < sampleMinClear) sampleMinClear = c; }
      }
    }
    return {
      rainRate: +document.getElementById('demoRainRate').value,
      count: inst.count,
      intensity: +((inst.intensity ?? 0)).toFixed(4),
      opacity: +(inst.material?.opacity ?? -1).toFixed(3),
      pointsInScene: !!(inst.particles && inst.particles.parent === window.scene3d),
      stats: st,
      sample100: { n: sampleN, groundRate: sampleN > 0 ? +(sampleOk / sampleN).toFixed(4) : null, minClearance: sampleMinClear !== null ? +sampleMinClear.toFixed(3) : null },
      samplerActive: !!window.terrainHeightSampler,
      samplerIsLiveArray: !!(window.terrainHeightSampler && window.terrainMesh && window.terrainHeightSampler.positions === window.terrainMesh.geometry.attributes.position.array),
      bufferSharedWithField: !!(inst.positions && inst.geometry && inst.positions === inst.geometry.attributes.position.array)
    };
  })()`);
}

const rates = [0, 8, 25, 60];
for (const rate of rates) {
  await ev(`(() => {
    const pb = document.getElementById('demoPlay');
    if (pb.textContent.includes('暂停')) pb.click();
    document.getElementById('demoReset').click();
    const dur = document.getElementById('demoDur'); dur.value = 72; dur.dispatchEvent(new Event('input', { bubbles: true }));
    const rr = document.getElementById('demoRainRate'); rr.value = ${rate}; rr.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('demoPlay').click();
  })()`);
  await sleep(rate > 0 ? 1300 : 350);
  const row = await collectStats();
  // 帧循环已推进：记录演示降雨统计后再测 CPU 更新耗时（会改变粒子位置，放到截图后）
  await shot(`taishan-rain-${rate}`);
  if (rate === 60) {
    // 近景特写：看清雨丝落在地形起伏上
    await ev(`(() => {
      const mesh = window.terrainMesh; mesh.geometry.computeBoundingBox(); const bb = mesh.geometry.boundingBox;
      const tx = 300, ty = (bb.min.y + bb.max.y) * 0.45, tz = 200;
      window.controls3d.target.set(tx, ty, tz);
      window.camera3d.position.set(tx + 1900, ty + 1250, tz + 2500);
      window.controls3d.update();
    })()`);
    await sleep(350);
    await shot('taishan-rain-60-closeup');
    await ev(setOverview);
    await sleep(200);
  }
  // 性能：连续 60 次 update 的平均 CPU 耗时
  row.cpuUpdateMsPerFrame = await ev(`(() => {
    const inst = window.rainSystemInstance;
    if (!inst.count) return 0;
    const t0 = performance.now();
    for (let k = 0; k < 60; k++) inst.update(0.016, 1.0);
    return +((performance.now() - t0) / 60).toFixed(3);
  })()`);
  results.rainRates[rate] = row;
  console.log(`rain ${rate} mm/h → count=${row.count}, groundRate=${row.stats.groundRate}, inBounds=${row.stats.inBoundsRate}, minClear=${row.stats.minClearance}, respawns=${row.stats.respawnCount}, cpu=${row.cpuUpdateMsPerFrame}ms`);
}

// ===== 5B 形变后雨粒子仍贴地验证（泰山，选中坡体 +10°）=====
await ev(`(() => {
  const pb = document.getElementById('demoPlay');
  if (pb.textContent.includes('暂停')) pb.click();
  document.getElementById('demoReset').click();
  const pr = document.getElementById('patchRadius'); pr.value = 5; pr.dispatchEvent(new Event('input', { bubbles: true }));
  const rr = document.getElementById('demoRainRate'); rr.value = 60; rr.dispatchEvent(new Event('input', { bubbles: true }));
  const dur = document.getElementById('demoDur'); dur.value = 72; dur.dispatchEvent(new Event('input', { bubbles: true }));
})()`);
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
  return Promise.resolve(import('/js/patchProfile.js').then(pp => {
    let best = null;
    for (let r = Math.round(gs * 0.2); r <= Math.round(gs * 0.8); r += 1) {
      for (let c = Math.round(gs * 0.2); c <= Math.round(gs * 0.8); c += 1) {
        const u = c / gs, v = r / gs;
        const g = pp.profileGradient(heights, gs, u, v, span, span);
        const dirUV = pp.steepestDescentDirUV(g.dhdx, g.dhdz, span, span);
        const prof = pp.sampleProfile(heights, gs, size, { u, v }, dirUV, 0.05 * size, 64, spans);
        const fit = pp.fitSlopeRawDeg(prof);
        if (fit < 20 || fit > 32) continue;
        const score = Math.abs(fit - 25);
        if (!best || score < best.score) best = { u, v, fitBetaRaw: fit, score };
      }
    }
    return best || { u: 0.5, v: 0.5, fitBetaRaw: null };
  }));
})()`);
await ev(`window.selectPatchAtUV({ u: ${cand.u}, v: ${cand.v} })`);
await sleep(500);
// 选中坡体后把相机对准坡体（中距离，同时看到雨层与山体）
const focusPatch = `(() => {
  const sel = window.getPatchSelection().patch, size = window.terrainBaseline.size, gs = window.terrainBaseline.gridSize;
  const pos = window.terrainMesh.geometry.attributes.position.array;
  const hAt = (u, v) => { const c = Math.round(u * gs), r = Math.round(v * gs); return pos[(r * (gs + 1) + c) * 3 + 1]; };
  const cx = (sel.u - 0.5) * size, cz = (sel.v - 0.5) * size, cy = hAt(sel.u, sel.v);
  window.controls3d.target.set(cx, cy + 60, cz);
  window.camera3d.position.set(cx + 1050, cy + 1150, cz + 1850);
  window.controls3d.update();
})()`;
await ev(focusPatch);
await ev(`document.getElementById('demoPlay').click()`);
await sleep(1200);
const deformBefore = await ev(`(() => ({
  rain: (() => { const i = window.rainSystemInstance, s = i.getStats(); return { count: i.count, stats: s, opacity: +(i.material?.opacity ?? -1).toFixed(3) }; })(),
  deform: window.getPatchDeformState(),
  patchBetaBefore: window.getDemoState().beta
}))()`);
await shot('taishan-deform-rain-before');

const orig = await ev(`window.getPatchDeformState().origBetaDeg`);
const target = Math.min(45, orig + 10);
await ev(`(() => {
  const el = document.getElementById('demoBeta');
  el.value = ${target};
  el.dispatchEvent(new Event('input', { bubbles: true }));
})()`);
await sleep(500);
const deformAfter = await ev(`(() => {
  const i = window.rainSystemInstance, s = i.getStats();
  const pos = i.positions || (i.geometry && i.geometry.attributes.position.array) || [];
  let ok = 0, n = 0;
  if (i.count > 0) {
    const step = Math.max(1, Math.floor(i.count / 100));
    for (let k = 0; k < i.count && n < 100; k += step) {
      const x = pos[k * 3], y = pos[k * 3 + 1], z = pos[k * 3 + 2];
      const g = window.terrainHeightAt(x, z);
      n++; if (g !== null && y >= g - 1e-6) ok++;
    }
  }
  return {
    rain: { count: i.count, stats: s, opacity: +(i.material?.opacity ?? -1).toFixed(3), lastRefresh: i.lastRefresh || null },
    deform: window.getPatchDeformState(),
    sample100: { n, groundRate: n > 0 ? +(ok / n).toFixed(4) : null },
    samplerIsLiveArray: i.groundSampler && i.groundSampler.positions === window.terrainMesh.geometry.attributes.position.array
  };
})()`);
await shot('taishan-deform-rain-after');

// 恢复原始地形，确认雨粒子仍贴地
await ev(`document.getElementById('restoreTerrainBtn').click()`);
await sleep(350);
const deformRestored = await ev(`(() => {
  const i = window.rainSystemInstance, s = i.getStats();
  return { rain: { count: i.count, stats: s, lastRefresh: i.lastRefresh || null }, deform: window.getPatchDeformState(), textureMode: document.getElementById('textureMode').value };
})()`);

results.deformCheck = {
  patch: { u: cand.u, v: cand.v, fitBetaRaw: cand.fitBetaRaw, radiusPct: 5 },
  targetBeta: +target.toFixed(2), origBetaDeg: +(+orig).toFixed(2),
  before: deformBefore, after: deformAfter, restored: deformRestored
};
console.log('deform check → before groundRate:', deformBefore.rain.stats.groundRate,
  '| after deformed:', deformAfter.deform.deformed, 'groundRate:', deformAfter.rain.stats.groundRate,
  'lastRefresh:', JSON.stringify(deformAfter.rain.lastRefresh), '| restored deformed:', deformRestored.deform.deformed, 'groundRate:', deformRestored.rain.stats.groundRate);

results.consoleErrors = errs;
results.gitDirty = false;
try { results.gitDirty = execSync('git status --porcelain', { cwd: REPO, encoding: 'utf8' }).trim().length > 0; } catch {}
writeFileSync(path.join(MET_DIR, 's5c-results.json'), JSON.stringify(results, null, 2));
console.log('WROTE', path.join(MET_DIR, 's5c-results.json'), '| consoleErrors:', errs.length);
if (errs.length) console.log(errs.slice(0, 5));

try { ws.close(); } catch {}
try { chrome.kill(); } catch {}
await sleep(200);
process.exit(0);
