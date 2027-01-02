import { spawn, execSync, execFile } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
const execFileP = promisify(execFile);

// S3 直连高并发常被重置（ERR_CONNECTION_CLOSED）：在测试脚本内做磁盘缓存 + 限流下载，不改业务代码
const TILE_CACHE_DIR = path.join(process.env.TEMP, 's6-terrarium-tile-cache');
mkdirSync(TILE_CACHE_DIR, { recursive: true });
let dlActive = 0;
const dlQueue = [];
const inflightTiles = new Map();
async function acquireDl() {
  if (dlActive < 3) { dlActive++; return; }
  await new Promise(r => dlQueue.push(r));
}
function releaseDl() {
  dlActive--;
  const next = dlQueue.shift();
  if (next) { dlActive++; next(); }
}
async function getTileBuffer(z, tx, ty) {
  const key = `${z}_${tx}_${ty}`;
  const fp = path.join(TILE_CACHE_DIR, `${key}.png`);
  if (existsSync(fp)) return readFileSync(fp);
  if (inflightTiles.has(key)) return inflightTiles.get(key);
  const p = (async () => {
    await acquireDl();
    try {
      const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${tx}/${ty}.png`;
      let lastErr = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          const resp = await fetch(url, { signal: AbortSignal.timeout(20000) });
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          const buf = Buffer.from(await resp.arrayBuffer());
          writeFileSync(fp + '.tmp', buf);
          renameSync(fp + '.tmp', fp);
          return buf;
        } catch (e) { lastErr = e; }
        try {
          await execFileP('curl.exe', ['-sL', '--max-time', '25', '-o', fp + '.curl', url], { timeout: 30000 });
          if (existsSync(fp + '.curl') && readFileSync(fp + '.curl').length > 1000) {
            renameSync(fp + '.curl', fp);
            return readFileSync(fp);
          }
        } catch (e) { lastErr = e; }
        await new Promise(r => setTimeout(r, 1500));
      }
      throw lastErr || new Error('tile download failed ' + key);
    } finally {
      releaseDl();
      inflightTiles.delete(key);
    }
  })();
  inflightTiles.set(key, p);
  return p;
}
function attachTileCacheInterceptor(targetWs, sendFn) {
  targetWs.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const match = request.url.match(/\/terrarium\/(\d+)\/(\d+)\/(\d+)\.png/);
    if (!match) { sendFn('Fetch.continueRequest', { requestId }).catch(() => {}); return; }
    getTileBuffer(match[1], match[2], match[3]).then(buf => {
      sendFn('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'image/png' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
          { name: 'Cache-Control', value: 'public, max-age=86400' }
        ],
        body: buf.toString('base64')
      }).catch(() => {});
    }).catch(() => sendFn('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {}));
  });
}

const REPO = path.resolve(import.meta.dirname, '..', '..', '..');
const OUT_DIR = path.join(REPO, 'docs', 'screenshots', 'veg-instancing');
const MET_DIR = path.join(OUT_DIR, 'metrics');
mkdirSync(MET_DIR, { recursive: true });

let gitCommit = 'unknown', branch = '';
try {
  gitCommit = execSync('git rev-parse HEAD', { cwd: REPO, encoding: 'utf8' }).trim();
  branch = execSync('git branch --show-current', { cwd: REPO, encoding: 'utf8' }).trim();
} catch {}

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9900 + Math.floor(Math.random() * 80);
const PROFILE = `${process.env.TEMP}\\cdp-s6-${Date.now()}`;
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu-sandbox', '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows', `--remote-debugging-port=${PORT}`, '--window-size=1440,900',
  `--user-data-dir=${PROFILE}`, 'about:blank'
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
if (!wsUrl) { chrome.kill(); throw new Error('无头 Chrome 启动失败'); }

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
attachTileCacheInterceptor(ws, send);
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error('EVAL ERR: ' + (r.result.exceptionDetails.exception?.description || JSON.stringify(r.result.exceptionDetails)));
  return r.result?.result?.value;
};
const shot = async name => {
  await sleep(120);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(r.result.data, 'base64'));
};

const results = {
  phase: '6-vegetation-instancing', branch, gitCommit, gitDirty: true, date: new Date().toISOString(),
  params: {
    site: '泰山', lon: 117.10, lat: 36.25, meshSize: 5000, gridSize: 128, exaggeration: 1.5,
    vegLevels: [0, 30, 60, 100],
    mode: 'circle-around-selected-AB-patch',
    circleRadiusPctDefault: 15, maxCountInCircleDefault: 38, maxCountAtRadius30Pct: 150,
    expectedCountsDefaultCircle: { 0: 0, 30: 11, 60: 23, 100: 38 },
    expectedCountsDeformCircle25Pct: { 100: 104 },
    treeShapes: ['single-sphere', 'two-sphere-overlap'],
    maxSlopeDeg: 50, circleMarginFactor: 0.96,
    textureMode: 'satelliteFs', rendererEnv: 'Headless Chrome + ANGLE SwiftShader (software WebGL)'
  },
  nodeVersion: process.version, browserVersion,
  demSource: null, offlineOrFallback: null,
  unselectedCheck: {}, selection: {}, vegLevels: {}, closeup: {}, clickCheck: {}, deformCheck: {}, rebuildCheck: {}, consoleErrors: []
};

const setOverview = `(() => {
  const mesh = window.terrainMesh;
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  const dir = { x: 0.62, y: 0.62, z: 1.0 };
  const len = Math.hypot(dir.x, dir.y, dir.z), dist = 7000;
  window.controls3d.target.set(0, (bb.min.y + bb.max.y) * 0.42, 0);
  window.camera3d.position.set(dir.x / len * dist, dir.y / len * dist, dir.z / len * dist).add(window.controls3d.target);
  window.controls3d.update();
})()`;

// 浏览器侧公共辅助：遍历两类树的 InstancedMesh，汇总所有可见树（按站序合并）
const browserHelpers = `(() => {
  window.__vegMeshes = () => {
    const out = [];
    window.scene3d.traverse(o => { if (o.name === 'vegetationTrees3D' || o.name === 'vegetationTrees3DTwoSphere') out.push(o); });
    return out;
  };
  window.__s6Trees = () => {
    const ms = window.__vegMeshes();
    const s = ms.find(m => m.name === 'vegetationTrees3D');
    const t = ms.find(m => m.name === 'vegetationTrees3DTwoSphere');
    const out = [];
    if (s) for (let j = 0; j < s.count; j++) { const a = s.instanceMatrix.array, k = j * 16; out.push({ mesh: 'single', j, site: 2 * j, shape: 'single', x: a[k + 12], y: a[k + 13], z: a[k + 14] }); }
    if (t) for (let j = 0; j < t.count; j++) { const a = t.instanceMatrix.array, k = j * 16; out.push({ mesh: 'two', j, site: 2 * j + 1, shape: 'two', x: a[k + 12], y: a[k + 13], z: a[k + 14] }); }
    return out;
  };
  return 'ok';
})()`;

async function measureHardwareGpuFps() {
  const hPort = PORT + 100;
  const hChrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu-sandbox', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', `--remote-debugging-port=${hPort}`, '--window-size=1440,900',
    `--user-data-dir=${PROFILE}`, 'about:blank'
  ], { stdio: 'ignore' });
  try {
    let hWsUrl = '';
    for (let i = 0; i < 40; i++) {
      try {
        const l = await (await fetch(`http://127.0.0.1:${hPort}/json/list`)).json();
        const p = l.find(t => t.type === 'page');
        if (p) { hWsUrl = p.webSocketDebuggerUrl; break; }
      } catch {}
      await sleep(300);
    }
    if (!hWsUrl) return { error: 'hardware chrome launch timeout' };
    const hWs = new WebSocket(hWsUrl);
    await new Promise(r => hWs.addEventListener('open', r));
    let hid = 0; const hPend = new Map();
    hWs.addEventListener('message', e => {
      const m = JSON.parse(e.data);
      if (m.id && hPend.has(m.id)) { hPend.get(m.id)(m); hPend.delete(m.id); }
    });
    const hSend = (method, params = {}) => new Promise(res => { const i = ++hid; hPend.set(i, res); hWs.send(JSON.stringify({ id: i, method, params })); });
    attachTileCacheInterceptor(hWs, hSend);
    const hEv = async expr => (await hSend('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
    await hSend('Page.enable'); await hSend('Runtime.enable');
    await hSend('Fetch.enable', { patterns: [{ urlPattern: '*://s3.amazonaws.com/elevation-tiles-prod/*' }] });
    await hSend('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await hSend('Page.navigate', { url: 'http://localhost:3000/?s6hw=' + Date.now() });
    let ok = false;
    for (let i = 0; i < 120; i++) {
      await sleep(500);
      ok = await hEv(`document.getElementById('loading')?.style.display === 'none' && !!window.terrainMesh && !!window.getVegetationStats?.().inited`).catch(() => false);
      if (ok) break;
    }
    if (!ok) return { error: 'hardware page load timeout' };
    await sleep(600);
    // 切到与软件渲染测同一参数：泰山 5000m / 128 / 1.5
    await hEv(`(() => {
      const ms = document.getElementById('meshSize'); ms.value = 5000;
      const gs = document.getElementById('gridSize'); gs.value = 128;
      const ex = document.getElementById('exaggeration'); ex.value = 1.5;
      window.selectPreset(117.10, 36.25, '泰山');
    })()`);
    ok = false;
    for (let i = 0; i < 120; i++) {
      await sleep(500);
      ok = await hEv(`document.getElementById('loading')?.style.display === 'none' && window.activeName === '泰山' && !!window.terrainMesh`).catch(() => false);
      if (ok) break;
    }
    if (!ok) return { error: 'hardware preset load timeout' };
    await sleep(500);
    await hEv(browserHelpers);
    // 选中 30% 半径圆域（树数上限 150，最重植被负载）后测四档帧率
    const hSel = await hEv(`(() => {
      const pr = document.getElementById('patchRadius'); pr.value = 30; pr.dispatchEvent(new Event('input', { bubbles: true }));
      const r = window.selectPatchAtUV({ u: 0.5, v: 0.5 });
      const gs = window.getVegetationStats();
      return { active: !!r?.active, radiusPct: r?.patch?.radiusPct ?? null, maxCount: gs.maxCount, candidateSites: gs.candidateSites };
    })()`);
    const gpu = await hEv(`(() => { const gl = window.renderer3d.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info'); return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); })()`);
    if (/swiftshader/i.test(String(gpu))) { hWs.close(); return { renderer: gpu, skipped: '无硬件 GPU，回退软件渲染' }; }
    await hEv(setOverview);
    const levels = {};
    for (const [lvl, expC] of [[0, 0], [30, 45], [60, 90], [100, 150]]) {
      levels[lvl] = await hEv(`(() => {
        const s = document.getElementById('demoVeg'); s.value = ${lvl}; s.dispatchEvent(new Event('input', { bubbles: true }));
        const gs = window.getVegetationStats();
        const r = window.renderer3d, prevAuto = r.info.autoReset;
        r.info.autoReset = false; r.info.reset(); r.render(window.scene3d, window.camera3d);
        const drawCalls = r.info.render.calls; r.info.autoReset = prevAuto;
        return new Promise(resolve => {
          let n = 0; const t0 = performance.now();
          function f() { n++; if (performance.now() - t0 < 1500) requestAnimationFrame(f); else resolve({ vegPct: ${lvl}, expectedCount: ${expC}, actualCount: gs.actualCount, countSingle: gs.countSingle, countTwo: gs.countTwo, fps: +(n / ((performance.now() - t0) / 1000)).toFixed(1), sceneDrawCalls: drawCalls }); }
          requestAnimationFrame(f);
        });
      })()`);
    }
    hWs.close();
    return { renderer: gpu, selection: hSel, levels };
  } finally {
    try { hChrome.kill(); } catch {}
  }
}

// 统计当前所有可见树（两类 mesh 合并）：贴地误差、是否全部在圆内、树形数量、耗时、draw call、帧率
const collectVegExpr = (level, expectedTotal, expectedSingle, expectedTwo) => `(() => {
  window.setVegetation3D(${level});
  const gs = window.getVegetationStats(20);
  const ms = window.__vegMeshes();
  const single = ms.find(m => m.name === 'vegetationTrees3D');
  const two = ms.find(m => m.name === 'vegetationTrees3DTwoSphere');
  const circle = gs.circle;
  const trees = window.__s6Trees();
  const nVis = trees.length;
  let allErrMax = 0, outOfCircle = 0, maxDist = 0;
  for (const t of trees) {
    const g = window.terrainHeightAt(t.x, t.z);
    if (g !== null && Number.isFinite(g)) allErrMax = Math.max(allErrMax, Math.abs(t.y - g));
    const d = Math.hypot(t.x - circle.cx, t.z - circle.cz);
    if (d > maxDist) maxDist = d;
    if (d > circle.radiusWorld + 1e-3) outOfCircle++;
  }
  // setVegetation3D 同值调用平均耗时（2000 次）
  const t0 = performance.now();
  for (let k = 0; k < 2000; k++) window.setVegetation3D(${level});
  const updateMsSame = (performance.now() - t0) / 2000;
  // setVegetation3D 变值切换平均耗时（0↔100 共 500 次切换）
  const t1 = performance.now();
  for (let k = 0; k < 250; k++) { window.setVegetation3D(0); window.setVegetation3D(100); }
  const updateMsToggle = (performance.now() - t1) / 500;
  window.setVegetation3D(${level});
  const r = window.renderer3d, prevAuto = r.info.autoReset;
  r.info.autoReset = false; r.info.reset();
  r.render(window.scene3d, window.camera3d);
  const sceneDrawCalls = r.info.render.calls;
  r.info.autoReset = prevAuto;
  return new Promise(resolve => {
    let frames = 0; const start = performance.now();
    function tick() {
      frames++;
      if (performance.now() - start < 1200) requestAnimationFrame(tick);
      else resolve({
        vegPct: ${level}, expectedTotal: ${expectedTotal}, expectedSingle: ${expectedSingle}, expectedTwo: ${expectedTwo},
        actualCount: single.count + two.count, visibleCount: nVis,
        countSingle: single.count, countTwo: two.count,
        inCircleAll: outOfCircle === 0, outOfCircle,
        circleCenter: { cx: circle.cx, cz: circle.cz }, circleRadiusWorld: circle.radiusWorld,
        maxDistFromCenter: +maxDist.toFixed(2), maxDistRatioToRadius: +(maxDist / circle.radiusWorld).toFixed(4),
        allVisibleGroundErrorMax: +allErrMax.toFixed(6), allVisibleChecked: nVis,
        groundErrorMaxSample20: gs.groundErrorMax, sample20Count: gs.samples.length,
        sampleShapes: gs.samples.slice(0, 8).map(s => s.shape),
        maxSlopeOnTreesDeg: gs.maxSlopeOnTreesDeg, candidateSites: gs.candidateSites, maxCountInCircle: gs.maxCount,
        updateMsSameCall: +updateMsSame.toFixed(6), updateMsToggle: +updateMsToggle.toFixed(6),
        sceneDrawCalls, drawCallContribution: gs.drawCallContribution,
        drawCallsWithoutTrees: sceneDrawCalls - gs.drawCallContribution,
        fps: +(frames / ((performance.now() - start) / 1000)).toFixed(1),
        raycastDisabled: gs.raycastDisabled, frustumCulled: gs.frustumCulled
      });
    }
    requestAnimationFrame(tick);
  });
})()`;

try {
  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*://s3.amazonaws.com/elevation-tiles-prod/*' }] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://localhost:3000/?s6=' + Date.now() });

  let loaded = false;
  for (let i = 0; i < 140; i++) {
    await sleep(500);
    loaded = await ev(`document.getElementById('loading')?.style.display === 'none' && !!window.terrainMesh && typeof window.getVegetationStats === 'function' && window.getVegetationStats().inited === true`).catch(() => false);
    if (loaded) break;
  }
  if (!loaded) throw new Error('页面首次地形加载超时');
  await sleep(1000);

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
    ready = await ev(`document.getElementById('loading').style.display === 'none' && !!window.terrainMesh && window.activeName === '泰山' && document.getElementById('measureName').innerText === '泰山' && window.terrainHeightSampler?.positions === window.terrainMesh.geometry.attributes.position.array`).catch(() => false);
    if (ready) break;
  }
  if (!ready) throw new Error('泰山地形加载超时');
  await sleep(800);
  await ev(browserHelpers);

  // 暂停动画并归位到统一初始场景（残积土默认 veg=60），确保四档对照一致
  await ev(`(() => {
    const pb = document.getElementById('demoPlay'); if (pb.textContent.includes('暂停')) pb.click();
    document.getElementById('demoReset').click();
    const b = document.querySelector('#demoScen button[data-k="residual"]'); if (b) b.click();
  })()`);
  await ev(setOverview);
  await sleep(400);

  results.demSource = await ev(`window.lastDemFetchMeta?.source || 'unknown'`);
  results.offlineOrFallback = await ev(`!!(window.lastDemFetchMeta?.offline || window.lastDemFetchMeta?.fallback || window.lastDemFetchMeta?.isFallback)`);
  if (!['terrarium', 'geotiff'].includes(results.demSource)) throw new Error('DEM 不是真实高程数据源: ' + results.demSource);

  // 0) 未选中 A—B 剖面坡体：三维不显示任何树（即使 veg=100%）
  await ev(`(() => {
    window.clearPatchSelection?.({ keepBeta: true });
    const v = document.getElementById('demoVeg'); v.value = 100; v.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(250);
  results.unselectedCheck = await ev(`(() => {
    const gs = window.getVegetationStats(20);
    return { active: !!window.getPatchSelection()?.active, circle: gs.circle, vegPct: gs.vegPct, actualCount: gs.actualCount, candidateSites: gs.candidateSites, meshVisible: gs.meshVisible, maxCountInCircle: gs.maxCount };
  })()`);
  console.log('unselected check →', JSON.stringify(results.unselectedCheck));

  // 1) 选中 A—B 剖面圆形坡体（默认半径 15%）：树只在该圆内出现
  await ev(`(() => {
    const pr = document.getElementById('patchRadius'); pr.value = 15; pr.dispatchEvent(new Event('input', { bubbles: true }));
    window.selectPatchAtUV({ u: 0.5, v: 0.5 });
  })()`);
  await sleep(300);
  results.selection = await ev(`(() => {
    const s = window.getPatchSelection();
    const gs = window.getVegetationStats();
    return { active: s.active, u: s.patch?.u, v: s.patch?.v, radiusPct: s.patch?.radiusPct, fitBetaRaw: s.patch?.fitBetaRaw, circle: gs.circle, maxCountInCircle: gs.maxCount, candidateSites: gs.candidateSites, vegPct: gs.vegPct, actualCount: gs.actualCount };
  })()`);
  console.log('selection →', JSON.stringify(results.selection));
  const maxC = results.selection.maxCountInCircle;
  if (maxC !== 38) throw new Error('默认 15% 圆树数上限应为 38，实际 ' + maxC);

  const expectedFor = (lvl) => Math.round(maxC * lvl / 100);

  // 2) 四档植被覆盖（0/30/60/100% → 0/11/23/38 棵，均在选中圆内）
  for (const level of [0, 30, 60, 100]) {
    const expT = expectedFor(level);
    await ev(`(() => { const v = document.getElementById('demoVeg'); v.value = ${level}; v.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(250);
    results.vegLevels[level] = await ev(collectVegExpr(level, expT, Math.ceil(expT / 2), Math.floor(expT / 2)));
    const r = results.vegLevels[level];
    console.log(`veg ${level}% → total=${r.actualCount}/${expT} (single=${r.countSingle}, two=${r.countTwo}), inCircle=${r.inCircleAll} (maxDist/R=${r.maxDistRatioToRadius}), err=${r.allVisibleGroundErrorMax}, maxSlope=${r.maxSlopeOnTreesDeg}°, drawCalls=${r.sceneDrawCalls}(+${r.drawCallContribution}), swFps=${r.fps}, toggle=${r.updateMsToggle}ms`);
    await shot(`taishan-veg-${level}`);
  }

  // 3) 近景特写（暂时隐藏等高线数值标注，避免数字压住树冠）——展示两类树冠：单球 / 两球重叠
  results.closeup = await ev(`(() => {
    const v = document.getElementById('demoVeg'); v.value = 100; v.dispatchEvent(new Event('input', { bubbles: true }));
    if (window.labelGroup) window.labelGroup.visible = false;
    const cy = window.terrainHeightAt(0, 0) ?? 800;
    window.controls3d.target.set(0, cy + 70, 0);
    window.camera3d.position.set(1050, cy + 820, 1300);
    window.controls3d.update();
    return { cy };
  })()`);
  await sleep(400);
  await shot('taishan-veg-100-closeup');
  // 更近的特写：聚焦几棵树查看单球/双球树冠形状差异
  await ev(`(() => {
    const cy = ${JSON.stringify(results.closeup.cy)};
    window.controls3d.target.set(0, cy + 150, 0);
    window.camera3d.position.set(430, cy + 420, 560);
    window.controls3d.update();
  })()`);
  await sleep(400);
  await shot('taishan-veg-shapes-closeup');

  // 4) 树不挡地形点击：两类 mesh 的树都禁用 raycast；真实鼠标点击树的位置仍能选中坡体
  results.clickCheck = await ev(`(() => {
    const ms = window.__vegMeshes();
    const trees = window.__s6Trees();
    const rc = new window.THREE.Raycaster();
    const cands = [];
    const rect = window.renderer3d.domElement.getBoundingClientRect();
    for (const t of trees) {
      const x = t.x, y = t.y + 14, z = t.z;
      const v3 = new window.THREE.Vector3(x, y, z).project(window.camera3d);
      if (Math.abs(v3.x) > 0.7 || Math.abs(v3.y) > 0.7 || v3.z > 1) continue;
      const clientX = Math.round(rect.left + (v3.x * 0.5 + 0.5) * rect.width);
      const clientY = Math.round(rect.top + (-v3.y * 0.5 + 0.5) * rect.height);
      if (document.elementFromPoint(clientX, clientY) !== window.renderer3d.domElement) continue;
      rc.setFromCamera(new window.THREE.Vector2(v3.x, v3.y), window.camera3d);
      const mesh = ms.find(m => m.name === (t.shape === 'single' ? 'vegetationTrees3D' : 'vegetationTrees3DTwoSphere'));
      const protoHits = [];
      window.THREE.InstancedMesh.prototype.raycast.call(mesh, rc, protoHits);
      if (!protoHits.length) continue;
      const terrainHit = rc.intersectObject(window.terrainMesh, false)[0];
      if (!terrainHit) continue;
      const distToTree = Math.hypot(terrainHit.point.x - x, terrainHit.point.z - z);
      if (distToTree > 180) continue;
      const treeHits = rc.intersectObject(mesh, false).length;
      const hitsBoth = rc.intersectObjects(ms, false).length;
      cands.push({ distCam: window.camera3d.position.distanceTo(new window.THREE.Vector3(x, y, z)), site: t.site, shape: t.shape, treeHits, hitsBothMeshes: hitsBoth, treeHitsWithDefaultMethod: protoHits.length, firstIsTerrain: true, hitDistToTreeXZ: +distToTree.toFixed(1), screenNDC: { x: v3.x, y: v3.y }, clientX, clientY });
    }
    cands.sort((a, b) => a.distCam - b.distCam);
    const chosen = cands[0] || null;
    return { checked: !!chosen, candidateVisibleTrees: trees.length, eligibleTrees: cands.length, ...(chosen || {}) };
  })()`);
  if (results.clickCheck?.clientX) {
    const { clientX, clientY } = results.clickCheck;
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: clientX, y: clientY, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: clientX, y: clientY, button: 'left', clickCount: 1 });
    await sleep(350);
    results.clickCheck.patchSelectedAfterRealClick = await ev(`!!window.getPatchSelection()?.active`);
    results.clickCheck.activePatchU = await ev(`window.getPatchSelection()?.patch?.u ?? null`);
    results.clickCheck.activePatchV = await ev(`window.getPatchSelection()?.patch?.v ?? null`);
    results.clickCheck.treesAfterClick = await ev(`window.getVegetationStats().actualCount`);
    console.log('click check →', JSON.stringify(results.clickCheck));
  }

  // 5) 5B 形变联动：选 25% 半径坡体（圆内上限 104 棵，veg=100 → 104 棵）
  await ev(`(() => {
    window.clearPatchSelection?.({ keepBeta: true });
    if (window.labelGroup) window.labelGroup.visible = false;
    const pr = document.getElementById('patchRadius'); pr.value = 25; pr.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const cand = await ev(`(() => {
    for (let u = 0.25; u <= 0.75; u += 0.03) {
      for (let v = 0.25; v <= 0.75; v += 0.03) {
        const r = window.selectPatchAtUV({ u, v });
        if (r?.patch && r.patch.fitBetaRaw >= 14 && r.patch.fitBetaRaw <= 32) {
          return { u: r.patch.u, v: r.patch.v, fitBetaRaw: r.patch.fitBetaRaw, radiusPct: r.patch.radiusPct };
        }
      }
    }
    const r = window.selectPatchAtUV({ u: 0.5, v: 0.5 });
    return { u: r.patch.u, v: r.patch.v, fitBetaRaw: r.patch.fitBetaRaw, radiusPct: r.patch.radiusPct };
  })()`);
  const targetBeta = await ev(`(function(){ const el = document.getElementById('demoBeta'); const mx = parseFloat(el.max) || 60; return +Math.min(${cand.fitBetaRaw} + 12, mx).toFixed(1); })()`);

  // 机位对准选中坡体，并将 veg 设为 100%
  await ev(`(() => {
    const v = document.getElementById('demoVeg'); v.value = 100; v.dispatchEvent(new Event('input', { bubbles: true }));
    const size = window.terrainBaseline.size;
    const cuv = { x: (${cand.u} - 0.5) * size, z: (${cand.v} - 0.5) * size };
    const cy = window.terrainHeightAt(cuv.x, cuv.z);
    window.controls3d.target.set(cuv.x, cy + 80, cuv.z);
    window.camera3d.position.set(cuv.x + 2100, cy + 1950, cuv.z + 2650);
    window.controls3d.update();
  })()`);
  await sleep(400);
  await shot('taishan-deform-veg-before');

  const beforeSnap = await ev(`(() => {
    const gs = window.getVegetationStats();
    const trees = window.__s6Trees();
    return { count: trees.length, singleCount: gs.countSingle, twoCount: gs.countTwo, maxCountInCircle: gs.maxCount, trees, rebuildCount: gs.rebuildCount };
  })()`);
  console.log('deform before →', JSON.stringify({ count: beforeSnap.count, singleCount: beforeSnap.singleCount, twoCount: beforeSnap.twoCount, maxCountInCircle: beforeSnap.maxCountInCircle, rebuildCount: beforeSnap.rebuildCount }));

  await ev(`(() => {
    const b = document.getElementById('demoBeta');
    b.value = ${targetBeta};
    b.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(700);

  const deformAfter = await ev(`(async () => {
    const gs = window.getVegetationStats(20);
    return { stats: gs, deform: window.getPatchDeformState(), textureMode: document.getElementById('textureMode').value };
  })()`);

  const deformCompare = await ev(`(() => {
    const before = ${JSON.stringify(beforeSnap.trees.map(t => ({ site: t.site, shape: t.shape, x: t.x, y: t.y, z: t.z })))};
    const after = window.__s6Trees();
    const gs = window.getVegetationStats();
    const beforeBySite = new Map(before.map(t => [t.site, t]));
    let allErrMax = 0, xzDriftMax = 0, movedCount = 0, movedCount5 = 0, movedErrMax = 0, dyMax = 0, outOfCircle = 0;
    const c = gs.circle, sample20Moved = [];
    for (const t of after) {
      const b = beforeBySite.get(t.site);
      const dy = b ? Math.abs(t.y - b.y) : 0;
      const drift = b ? Math.hypot(t.x - b.x, t.z - b.z) : 0;
      if (drift > xzDriftMax) xzDriftMax = drift;
      const g = window.terrainHeightAt(t.x, t.z);
      const err = g === null ? Infinity : Math.abs(t.y - g);
      if (err > allErrMax) allErrMax = err;
      if (Math.hypot(t.x - c.cx, t.z - c.cz) > c.radiusWorld + 1e-3) outOfCircle++;
      if (dy > dyMax) dyMax = dy;
      if (dy > 2) {
        movedCount++;
        if (err > movedErrMax) movedErrMax = err;
        if (sample20Moved.length < 20) sample20Moved.push({ site: t.site, shape: t.shape, dy: +dy.toFixed(2), groundError: +err.toFixed(6) });
      }
      if (dy > 5) movedCount5++;
    }
    return { allVisibleGroundErrorMax: +allErrMax.toFixed(6), xzDriftMax, movedTreesCount: movedCount, movedTreesDyOver5: movedCount5, movedTreesGroundErrorMax: +movedErrMax.toFixed(6), maxDy: +dyMax.toFixed(2), outOfCircleAll: outOfCircle === 0, sample20Moved, actualCount: after.length, expectedCount: gs.maxCount };
  })()`);
  await shot('taishan-deform-veg-after');

  // 恢复原始地形后核对树也回到原位贴地
  await ev(`document.getElementById('restoreTerrainBtn').click()`);
  await sleep(450);
  const restoreCheck = await ev(`(() => {
    const before = ${JSON.stringify(beforeSnap.trees.map(t => ({ site: t.site, y: t.y })))};
    const beforeBySite = new Map(before.map(t => [t.site, t.y]));
    const after = window.__s6Trees();
    let errMax = 0, maxDiffToBeforeY = 0;
    for (const t of after) {
      const g = window.terrainHeightAt(t.x, t.z);
      errMax = Math.max(errMax, g === null ? Infinity : Math.abs(t.y - g));
      if (beforeBySite.has(t.site)) maxDiffToBeforeY = Math.max(maxDiffToBeforeY, Math.abs(t.y - beforeBySite.get(t.site)));
    }
    return { deformed: window.getPatchDeformState().deformed, actualCount: after.length, groundErrorMax: +errMax.toFixed(6), maxDiffToBeforeY: +maxDiffToBeforeY.toFixed(6), rebuildCount: window.getVegetationStats().rebuildCount };
  })()`);

  results.deformCheck = {
    patch: cand, targetBeta, beforeCount: beforeSnap.count, beforeSingleCount: beforeSnap.singleCount, beforeTwoCount: beforeSnap.twoCount,
    maxCountInCircle: beforeSnap.maxCountInCircle, rebuildCountBefore: beforeSnap.rebuildCount,
    after: {
      actualCount: deformAfter.stats.actualCount, candidateSites: deformAfter.stats.candidateSites,
      rebuildCountAfter: deformAfter.stats.rebuildCount, maxSlopeOnTreesDegAfter: deformAfter.stats.maxSlopeOnTreesDeg,
      deformed: deformAfter.deform.deformed, textureMode: deformAfter.textureMode,
      sVegAfter: deformAfter.stats.vegPct,
      ...deformCompare,
      sample20FirstVisible: deformAfter.stats.samples.map(s => ({ i: s.i, shape: s.shape, groundError: s.error }))
    },
    restored: restoreCheck
  };
  console.log('5B deform trees → movedCount:', deformCompare.movedTreesCount, 'maxDy:', deformCompare.maxDy, 'movedErrMax:', deformCompare.movedTreesGroundErrorMax, 'allErrMax:', deformCompare.allVisibleGroundErrorMax, 'xzDriftMax:', deformCompare.xzDriftMax, 'outOfCircleAll:', deformCompare.outOfCircleAll, '| restored errMax:', restoreCheck.groundErrorMax, 'maxDiffToBeforeY:', restoreCheck.maxDiffToBeforeY);

  // 6) 地形重建测试：选区改为 4000m 后重新生成（先清空选中），再选中坡体 → 树只在圆内，veg=30% → 11 棵
  await ev(`(() => {
    window.clearPatchSelection?.({ keepBeta: true });
    if (window.labelGroup) window.labelGroup.visible = true;
    const v = document.getElementById('demoVeg'); v.value = 30; v.dispatchEvent(new Event('input', { bubbles: true }));
    const pr = document.getElementById('patchRadius'); pr.value = 15; pr.dispatchEvent(new Event('input', { bubbles: true }));
    const ms = document.getElementById('meshSize'); ms.value = 4000;
  })()`);
  await ev(`window.generate3DTerrain()`);
  ready = false;
  for (let i = 0; i < 150; i++) {
    await sleep(500);
    ready = await ev(`document.getElementById('loading').style.display === 'none' && window.terrainBaseline?.size === 4000`).catch(() => false);
    if (ready) break;
  }
  await sleep(500);
  const afterRebuildNoSel = await ev(`(() => {
    const gs = window.getVegetationStats();
    return { meshSize: window.terrainBaseline?.size ?? null, active: !!window.getPatchSelection()?.active, actualCount: gs.actualCount, candidateSites: gs.candidateSites, meshVisible: gs.meshVisible };
  })()`);
  await ev(`window.selectPatchAtUV({ u: 0.5, v: 0.5 })`);
  await sleep(300);
  results.rebuildCheck = await ev(`(() => {
    const gs = window.getVegetationStats(20);
    const trees = window.__s6Trees();
    const c = gs.circle;
    let errAll = 0, outOfCircle = 0;
    for (const t of trees) {
      const g = window.terrainHeightAt(t.x, t.z);
      errAll = Math.max(errAll, g === null ? Infinity : Math.abs(t.y - g));
      if (Math.hypot(t.x - c.cx, t.z - c.cz) > c.radiusWorld + 1e-3) outOfCircle++;
    }
    return {
      afterRebuildNoSelection: ${JSON.stringify(afterRebuildNoSel)},
      vegPct: gs.vegPct, expectedCount: 11, actualCount: gs.actualCount, countSingle: gs.countSingle, countTwo: gs.countTwo,
      meshSize: window.terrainBaseline.size, maxCountInCircle: gs.maxCount, candidateSites: gs.candidateSites,
      maxSlopeOnTreesDeg: gs.maxSlopeOnTreesDeg, allVisibleGroundErrorMax: +errAll.toFixed(6),
      inCircleAll: outOfCircle === 0, rebuildCount: gs.rebuildCount
    };
  })()`);
  console.log('terrain rebuild (4000m, veg=30, r=15%) →', JSON.stringify(results.rebuildCheck));

  // 7) 硬件 GPU 无头模式测真实渲染帧率（先关闭软件渲染 Chrome，复用其磁盘瓦片缓存）
  try { ws.close(); } catch {}
  try { chrome.kill(); } catch {}
  await sleep(1200);

  results.gpuFpsCheck = await measureHardwareGpuFps().catch(e => ({ error: String(e?.message || e) }));
  if (results.gpuFpsCheck?.levels) console.log('hardware GPU fps →', JSON.stringify(results.gpuFpsCheck));
} finally {
  results.consoleErrors = errs;
  results.gitDirty = (() => { try { return execSync('git status --porcelain', { cwd: REPO, encoding: 'utf8' }).trim().length > 0; } catch { return true; } })();
  writeFileSync(path.join(MET_DIR, 's6-results.json'), JSON.stringify(results, null, 2));
  console.log('WROTE', path.join(MET_DIR, 's6-results.json'), '| consoleErrors:', errs.length);
  try { ws.close(); } catch {}
  try { chrome.kill(); } catch {}
  await sleep(200);
  process.exit(0);
}
