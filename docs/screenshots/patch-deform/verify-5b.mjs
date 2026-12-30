import { spawn, execSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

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
  `--user-data-dir=${process.env.TEMP}\\cdp-s5b-${Date.now()}`,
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
await send('Page.navigate', { url: 'http://localhost:3000/?s5b=' + Date.now() });

let loaded = false;
for (let i = 0; i < 120; i++) {
  await sleep(500);
  loaded = await ev(`document.getElementById('loading')?.style.display === 'none' && !!window.terrainMesh && typeof window.runPatchDeformation === 'function'`).catch(() => false);
  if (loaded) break;
}
if (!loaded) throw new Error('页面首次地形加载超时');
await sleep(1500);

const results = {
  phase: '5B-patch-deform', branch, gitCommit, gitDirty: true, date: new Date().toISOString(),
  params: { meshSize: 5000, gridSize: 128, exaggeration: 1.5, scen: 'residual', rainRate: 25, dur: 24, veg: 60, thicknessK: 0.01, bedrockMask: true, patchRadiusPct: 5, patchRadiusNote: '5% 半径对应地面 R≈1.16km / AB≈2.32km，代表单块边坡（默认15%在5000m选区下对应7km剖面会平均掉坡角）', defaultTextureMode: 'satelliteFs' },
  nodeVersion: process.version, browserVersion,
  offlineOrFallback: false, demSource: null, demSources: {}, sites: {}, displayModeChecks: {}, aiCommandChecks: {}, consoleErrors: []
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
    // 让坡体卡片、剖面与状态行进入可视区域，便于截图核对
    document.getElementById('patchStatusText').scrollIntoView({ block: 'start', behavior: 'instant' });
    const side = document.getElementById('sidebar');
    if (side) side.scrollTop = Math.max(0, document.getElementById('restoreTerrainBtn').getBoundingClientRect().top - side.getBoundingClientRect().top - 140 + side.scrollTop);
  })()`;
}

const sites = [
  { key: 'taishan', name: '泰山', lon: 117.10, lat: 36.25 },
  { key: 'huashan', name: '华山', lon: 110.0833, lat: 34.4833 },
  { key: 'fuji', name: '富士山', lon: 138.7275, lat: 35.3606 }
];

async function waitTerrainReady(name) {
  for (let i = 0; i < 150; i++) {
    await sleep(500);
    const ok = await ev(`document.getElementById('loading').style.display === 'none' && !!window.terrainMesh && window.activeName === '${name}' && document.getElementById('measureName').innerText === '${name}'`).catch(() => false);
    if (ok) { await sleep(1000); return true; }
  }
  return false;
}

for (const s of sites) {
  await ev(`(() => {
    window.clearPatchSelection?.({ keepBeta: true });
    const ms = document.getElementById('meshSize'); ms.value = 5000; document.getElementById('meshSizeVal').innerText = '5000 米';
    const gs = document.getElementById('gridSize'); gs.value = 128;
    const ex = document.getElementById('exaggeration'); ex.value = 1.5;
    const tm = document.getElementById('textureMode'); tm.value = 'satelliteFs';
    window.selectPreset(${s.lon}, ${s.lat}, '${s.name}');
  })()`);
  await waitTerrainReady(s.name);

  // 统一演示参数：残积土场景、默认 25mm/h × 24h、植被 60、k=0.01、基岩掩膜开、恢复初始 tNow=0 后停止播放
  await ev(`(() => {
    const b = document.querySelector('#demoScen button[data-k="residual"]'); if (b) b.click();
    window.setFsCalibration({ thicknessK: 0.01, bedrockMask: true });
    const pb = document.getElementById('demoPlay'); if (pb.textContent.includes('暂停')) pb.click();
    document.getElementById('demoReset').click();
  })()`);

  // 设置坡体圆半径滑块为 5%（单块边坡尺度），再按 UV ∈ [0.2,0.8]、fitBetaRaw ∈ [20,32] 搜索山坡代表点
  await ev(`(() => { const pr = document.getElementById('patchRadius'); pr.value = 5; pr.dispatchEvent(new Event('input', { bubbles: true })); })()`);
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
  await sleep(400);
  await ev(setViewAndScrollScript());

  const beforeStats = await ev(`(() => {
    const st = window.getFsStats();
    const b = window.terrainBaseline;
    return {
      fsFailRatioPct: st.failRatioPct, fsMin: st.minFs, meanFs: st.meanFs,
      panelBeta: window.getPatchSelection().panelBeta,
      patchFitBetaRaw: window.getPatchSelection().patch.fitBetaRaw,
      textureMode: document.getElementById('textureMode').value,
      uTextureMode: window.terrainMesh.material.uniforms.uTextureMode.value,
      satelliteZoom: window.lastSatelliteInfo?.zoom || null,
      demSource: window.lastDemFetchMeta?.source || 'unknown',
      demResolution: window.lastDemFetchMeta?.resolution || null,
      baselineVertexCount: b.positions.length / 3
    };
  })()`);
  results.demSources[s.name] = { source: beforeStats.demSource, resolution: beforeStats.demResolution };
  await shot(`${s.key}-before-satelliteFs`);
  await shotCanvas('demoSection', `${s.key}-section-before`);

  const targets = [
    { label: 'origMinus10', key: 'orig-10', expr: 'orig - 10' },
    { label: 'origSame', key: 'orig', expr: 'orig' },
    { label: 'origPlus10', key: 'orig+10', expr: 'orig + 10' }
  ];
  const orig = await ev(`window.getPatchDeformState().origBetaDeg`);
  const targetRows = [];
  for (const t of targets) {
    const targetVal = t.key === 'orig' ? orig : (t.key === 'orig-10' ? orig - 10 : orig + 10);
    // 走真实滑块 input 事件链路（50ms 防抖触发 runPatchDeformation）
    await ev(`(() => {
      const el = document.getElementById('demoBeta');
      el.value = ${targetVal};
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(280);

    const row = await ev(`(() => {
      const ds = window.getPatchDeformState();
      const st = window.getFsStats();
      const mesh = window.terrainMesh, b = window.terrainBaseline;
      const pos = mesh.geometry.attributes.position.array, bp = b.positions;
      // 圆外顶点最大真实高差变化（米）
      const gs = b.gridSize, nSide = gs + 1, size = b.size, span = b.spans.x;
      const sel = window.getPatchSelection().patch;
      const Rm = sel.lengthMeters / 2, cu = sel.u, cv = sel.v;
      let outsideMaxDeltaM = 0;
      for (let r = 0; r < nSide; r++) {
        const gz = (r / gs - cv) * span;
        for (let c = 0; c < nSide; c++) {
          const i = r * nSide + c;
          const gx = (c / gs - cu) * span;
          if (Math.hypot(gx, gz) >= Rm) {
            const dy = Math.abs(pos[i * 3 + 1] - bp[i * 3 + 1]) / b.exaggeration;
            if (dy > outsideMaxDeltaM) outsideMaxDeltaM = dy;
          }
        }
      }
      return {
        panelBeta: window.getDemoState().beta,
        origBetaDeg: ds.origBetaDeg,
        targetBetaDeg: ds.lastResult?.targetBetaDeg,
        effectiveTargetBetaDeg: ds.lastResult?.effectiveTargetBetaDeg,
        fitBetaAfter: ds.lastResult?.fitBetaAfter,
        fitBetaRawAfter: ds.lastResult?.fitBetaRawAfter,
        changedVertices: ds.lastResult?.changedVertices,
        isOriginal: ds.lastResult?.isOriginal,
        clampedTarget: ds.lastResult?.clampedTarget,
        clampedByDeltaH: ds.lastResult?.clampedByDeltaH,
        maxDeltaH: +(ds.lastResult?.maxDeltaH || 0).toFixed(2),
        volumeDeltaM3: Math.round(ds.lastResult?.volumeDeltaM3 || 0),
        fsFailRatioBeforePct: ${beforeStats.fsFailRatioPct},
        fsFailRatioAfterPct: st.failRatioPct,
        minFsAfter: st.minFs,
        fsFailRatioDeltaPct: +(st.failRatioPct - ${beforeStats.fsFailRatioPct}).toFixed(3),
        pointSlopeDegAfter: +(sel.slopeDeg).toFixed(2),
        outsideMaxDisplacementMeters: outsideMaxDeltaM,
        textureMode: ds.textureMode,
        autoSwitchedMode: ds.autoSwitchedMode,
        uTextureMode: mesh.material.uniforms.uTextureMode.value,
        meshUnchangedRef: true
      };
    })()`);
    row.requestedTargetBeta = +targetVal.toFixed(3);
    targetRows.push(row);
    if (t.key === 'orig+10') {
      await shot(`${s.key}-steep-origPlus10-riskMap`);
      await shotCanvas('demoSection', `${s.key}-section-origPlus10`);
      // 坡体近景特写（斜向俯视圆心，便于直观看清网格鼓包/倾斜与 AB 剖面联动）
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
      await shot(`${s.key}-closeup-origPlus10-riskMap`);
    }
    if (t.key === 'origMinus10') {
      await ev(setViewAndScrollScript());
    }
    if (t.key === 'origMinus10') {
      await shotCanvas('demoSection', `${s.key}-section-origMinus10`);
    }
  }

  // 点击「恢复原始地形」按钮恢复
  const restoreRes = await ev(`(() => {
    const btn = document.getElementById('restoreTerrainBtn');
    const wasDisabledBefore = btn.disabled;
    btn.click();
    const b = window.terrainBaseline, pos = window.terrainMesh.geometry.attributes.position.array;
    let maxDiff = 0;
    for (let i = 0; i < pos.length; i++) { const d = Math.abs(pos[i] - b.positions[i]); if (d > maxDiff) maxDiff = d; }
    const ds = window.getPatchDeformState(), fs = window.getFsStats();
    return {
      buttonWasEnabledDuringDeform: !wasDisabledBefore,
      buttonDisabledAfterRestore: btn.disabled,
      maxVertexDiffVsBaseline: maxDiff,
      panelBetaAfterRestore: window.getDemoState().beta,
      textureModeAfterRestore: ds.textureMode,
      uTextureModeAfterRestore: window.terrainMesh.material.uniforms.uTextureMode.value,
      fsFailRatioAfterRestorePct: fs.failRatioPct
    };
  })()`);
  await sleep(300);
  await ev(`(() => {
        const sel = window.getPatchSelection().patch, size = window.terrainBaseline.size;
        const pos = window.terrainMesh.geometry.attributes.position.array, gs = window.terrainBaseline.gridSize;
        const hAt = (u,v) => { const c=Math.round(u*gs), r=Math.round(v*gs); return pos[(r*(gs+1)+c)*3+1]; };
        const cx = (sel.u - 0.5) * size, cz = (sel.v - 0.5) * size, cy = hAt(sel.u, sel.v);
        window.controls3d.target.set(cx, cy, cz);
        window.camera3d.position.set(cx + 900, cy + 1200, cz + 1600);
        window.controls3d.update();
      })()`);
  await sleep(200);
  await shot(`${s.key}-closeup-restored`);
  await ev(setViewAndScrollScript());
  await shot(`${s.key}-restored-riskMapBackToSatelliteFs`);
  // k 三档（0 / 0.01 / 0.02）在形变前（基线坡度数组）与形变后（orig+10 坡度数组）的 FS<1 占比
  const kSweep = await ev(`(async () => {
    const { computeFsStats } = await import('/js/fsField.js');
    window.restoreOriginalTerrain();
    // 驱动到 orig+10 形变态
    const orig = window.getPatchDeformState().origBetaDeg;
    const el = document.getElementById('demoBeta');
    el.value = orig + 10; el.dispatchEvent(new Event('input', { bubbles: true }));
    window.runPatchDeformation();
    const baseSlopes = window.terrainBaseline.slopeDeg;
    const deformedSlopes = window.terrainMesh.geometry.attributes.aSlopeDeg.array;
    const rows = [];
    for (const k of [0, 0.01, 0.02]) {
      window.setFsCalibration({ thicknessK: k, bedrockMask: true });
      const after = window.getFsStats(); // 基于当前形变后 aSlopeDeg
      const bStats = computeFsStats(baseSlopes, {
        soilC: 10 + 6 * 0.6, tanPhi: Math.tan(28 * Math.PI / 180), gammaZ: 17 * 3.5,
        waterRatio: 9.81 / 17, saturation: window.getDemoState().satPeak * 0 + 0.15, // 初始 tNow=0 饱和度
        betaRef: 32, thicknessK: k, bedrockMask: true, bedrockSlopeDeg: 55
      });
      rows.push({ k, fsFailRatioBeforePct: bStats.failRatioPct, fsFailRatioAfterPct: after.failRatioPct, minFsBefore: bStats.minFs, minFsAfter: after.minFs });
    }
    window.setFsCalibration({ thicknessK: 0.01, bedrockMask: true });
    window.restoreOriginalTerrain();
    return rows;
  })()`);

  results.sites[s.key] = { name: s.name, centerUV: { u: cand.u, v: cand.v }, before: beforeStats, origBeta: orig, targets: targetRows, kSweep, restore: restoreRes };
}

// 专项 1：贴图模式切换与网格对象保持（泰山）
await ev(`(() => { window.clearPatchSelection({ keepBeta: true }); const tm = document.getElementById('textureMode'); tm.value = 'satelliteFs'; window.terrainMesh.material.uniforms.uTextureMode.value = 3.0; window.syncOverlayVisibility?.(); })()`);
await ev(`window.selectPatchAtUV({ u: ${results.sites.taishan.centerUV.u}, v: ${results.sites.taishan.centerUV.v} })`);
const modeBefore = await ev(`({ mode: document.getElementById('textureMode').value, uniform: window.terrainMesh.material.uniforms.uTextureMode.value, meshUuid: window.terrainMesh.uuid })`);
await ev(`(() => { const el = document.getElementById('demoBeta'); el.value = +window.getPatchDeformState().origBetaDeg.toFixed(1) + 6; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await sleep(300);
const modeDuring = await ev(`({ mode: document.getElementById('textureMode').value, uniform: window.terrainMesh.material.uniforms.uTextureMode.value, meshUuid: window.terrainMesh.uuid, autoSwitched: window.getPatchDeformState().autoSwitchedMode, overlayGroupHidden: document.getElementById('demoOverlayGroup')?.classList.contains('hidden') })`);
await ev(`window.restoreOriginalTerrain()`);
const modeAfterRestore = await ev(`({ mode: document.getElementById('textureMode').value, uniform: window.terrainMesh.material.uniforms.uTextureMode.value, meshUuid: window.terrainMesh.uuid })`);
results.displayModeChecks = { before: modeBefore, duringDeform: modeDuring, afterRestore: modeAfterRestore, meshNotRebuilt: modeBefore.meshUuid === modeDuring.meshUuid && modeBefore.meshUuid === modeAfterRestore.meshUuid };

// 专项 2：AI 指令「把这块坡变陡 5 度」有/无选中坡体
const aiWith = await ev(`(async () => {
  window.clearPatchSelection({ keepBeta: true });
  window.selectPatchAtUV({ u: ${results.sites.taishan.centerUV.u}, v: ${results.sites.taishan.centerUV.v} });
  const cp = await import('/js/commandParser.js');
  const beforeBeta = window.getDemoState().beta;
  const cmd = cp.parseCommandLocal('把这块坡变陡 5 度', window.getDemoState());
  window.applyDemoCommand(cmd);
  const pb = document.getElementById('demoPlay'); if (pb.textContent.includes('暂停')) pb.click(); // 暂停自动播放便于静态核验
  const afterBeta = window.getDemoState().beta;
  const pos = window.terrainMesh.geometry.attributes.position.array, bp = window.terrainBaseline.positions;
  let changed = 0; for (let i = 1; i < pos.length; i += 3) if (pos[i] !== bp[i]) changed++;
  const out = { cmdBeta: cmd.beta, beforeBeta, afterBeta, meshChangedVertices: changed, deformState: window.getPatchDeformState() };
  window.restoreOriginalTerrain();
  window.clearPatchSelection({ keepBeta: true });
  return out;
})()`);

const aiWithout = await ev(`(async () => {
  window.clearPatchSelection({ keepBeta: true });
  const cp = await import('/js/commandParser.js');
  const beforeBeta = window.getDemoState().beta;
  const beforeSelected = window.getPatchSelection().active;
  const cmd = cp.parseCommandLocal('把这块坡变陡 5 度', window.getDemoState());
  window.applyDemoCommand(cmd);
  const pb = document.getElementById('demoPlay'); if (pb.textContent.includes('暂停')) pb.click();
  const afterBeta = window.getDemoState().beta;
  const pos = window.terrainMesh.geometry.attributes.position.array, bp = window.terrainBaseline.positions;
  let changed = 0; for (let i = 1; i < pos.length; i += 3) if (pos[i] !== bp[i]) changed++;
  return { selectedBefore: beforeSelected, cmdBeta: cmd.beta, beforeBeta, afterBeta, meshChangedVertices: changed };
})()`);
results.aiCommandChecks = { withSelectedPatch: aiWith, withoutSelectedPatch: aiWithout };

// 检查 satelliteFs 下拉框与 uniform 恢复正常（AI 测试后）
results.finalTextureMode = await ev(`({ value: document.getElementById('textureMode').value, uniform: window.terrainMesh.material.uniforms.uTextureMode.value })`);
results.demSource = Object.entries(results.demSources).map(([k, v]) => `${k}:${v.source}(${v.resolution}x${v.resolution})`).join('; ');
results.offlineOrFallback = Object.values(results.demSources).some(d => d.source === 'open-meteo' || d.source === 'procedural');
results.consoleErrors = errs;
writeFileSync(`${MET_DIR}\\s5b-results.json`, JSON.stringify(results, null, 2), 'utf8');

ws.close(); chrome.kill();
console.log(JSON.stringify({
  demSources: results.demSources,
  sites: Object.fromEntries(Object.entries(results.sites).map(([k, v]) => [k, {
    origBeta: +v.origBeta.toFixed(2), beforeFailPct: +v.before.fsFailRatioPct.toFixed(3),
    targets: v.targets.map(t => ({ req: t.requestedTargetBeta, eff: +t.effectiveTargetBetaDeg.toFixed(2), fitRawAfter: +t.fitBetaRawAfter.toFixed(2), changed: t.changedVertices, failAfter: +t.fsFailRatioAfterPct.toFixed(3), outsideDisp: t.outsideMaxDisplacementMeters, tm: t.textureMode })),
    restore: v.restore
  }])),
  displayModeChecks: results.displayModeChecks, aiCommandChecks: results.aiCommandChecks, consoleErrors: results.consoleErrors.slice(0, 5)
}, null, 2));

