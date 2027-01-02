// 阶段 7 实测：失稳后 FS 曲线冻结（自动停在失稳时刻 + 曲线水平 + 小雨不失稳仍回升）
// 运行前：前端服务 http://localhost:3000 在线，且已 cd client && npm run build
// 运行：node docs/screenshots/fs-freeze-after-failure/verify-7.mjs
import { spawn, execSync, execFile } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { SCENARIOS, simulateSlope } from '../../../client/js/slopeModel.js';
const execFileP = promisify(execFile);

// S3 直连高并发常被重置：脚本内做磁盘缓存 + 限流下载（复用阶段 6 缓存目录，不改业务代码）
const TILE_CACHE_DIR = path.join(process.env.TEMP, 's6-terrarium-tile-cache');
mkdirSync(TILE_CACHE_DIR, { recursive: true });
let dlActive = 0;
const dlQueue = [];
const inflightTiles = new Map();
async function acquireDl() { if (dlActive < 3) { dlActive++; return; } await new Promise(r => dlQueue.push(r)); }
function releaseDl() { dlActive--; const next = dlQueue.shift(); if (next) { dlActive++; next(); } }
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
          writeFileSync(fp + '.tmp', buf); renameSync(fp + '.tmp', fp);
          return buf;
        } catch (e) { lastErr = e; }
        try {
          await execFileP('curl.exe', ['-sL', '--max-time', '25', '-o', fp + '.curl', url], { timeout: 30000 });
          if (existsSync(fp + '.curl') && readFileSync(fp + '.curl').length > 1000) { renameSync(fp + '.curl', fp); return readFileSync(fp); }
        } catch (e) { lastErr = e; }
        await new Promise(r => setTimeout(r, 1500));
      }
      throw lastErr || new Error('tile download failed ' + key);
    } finally { releaseDl(); inflightTiles.delete(key); }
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
const OUT_DIR = path.join(REPO, 'docs', 'screenshots', 'fs-freeze-after-failure');
const MET_DIR = path.join(OUT_DIR, 'metrics');
mkdirSync(MET_DIR, { recursive: true });

let gitCommit = 'unknown', branch = '';
try {
  gitCommit = execSync('git rev-parse HEAD', { cwd: REPO, encoding: 'utf8' }).trim();
  branch = execSync('git branch --show-current', { cwd: REPO, encoding: 'utf8' }).trim();
} catch {}

const DEFAULT = { beta: 32, rainRate: 25, dur: 24, veg: 60, drainage: false };
const WET = { ...DEFAULT, rainRate: 8 };

// 直接调用模型：给出可复现的冻结指标（与面板走同一 simulateSlope）
function modelMetrics(scen, params) {
  const { series, failT } = simulateSlope(scen, params);
  const f = failT === null ? null : series[Math.round(failT / 0.1)];
  const after = failT === null ? [] : series.filter(p => p.t >= failT);
  const at = t => +series[Math.round(t / 0.1)].fs.toFixed(4);
  return {
    params,
    failT,
    failTFromOldRule: failT, // 判定条件未改：首次 fs<1 的时刻（0.1h 步长）
    fsInit: +series[0].fs.toFixed(4),
    fsAtFail: f ? +f.fs.toFixed(4) : null,
    mAtFail: f ? +f.m.toFixed(4) : null,
    uAtFail: f ? +f.u.toFixed(3) : null,
    fsMin: +Math.min(...series.map(p => p.fs)).toFixed(4),
    fsMinT: series.reduce((a, b) => (b.fs < a.fs ? b : a)).t,
    fsAt: { '12': at(12), '17': at(17), '24': at(24), '48': at(48), '72': at(72) },
    failedPoints: series.filter(p => p.failed).length,
    seriesLength: series.length,
    postFailMaxDrift: failT === null ? null : {
      fs: Math.max(...after.map(p => Math.abs(p.fs - f.fs))),
      m: Math.max(...after.map(p => Math.abs(p.m - f.m))),
      u: Math.max(...after.map(p => Math.abs(p.u - f.u)))
    },
    postFailAllFailedFlag: failT === null ? null : after.every(p => p.failed === true && p.fs === f.fs && p.m === f.m && p.u === f.u),
    preFailAllNotFailed: failT === null ? series.every(p => p.failed === false) : series.filter(p => p.t < failT).every(p => p.failed === false)
  };
}

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9900 + Math.floor(Math.random() * 80);
const PROFILE = `${process.env.TEMP}\\cdp-s7-${Date.now()}`;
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
  await sleep(150);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(r.result.data, 'base64'));
};
const readPanel = () => ev(`(() => {
  const $ = id => document.getElementById(id);
  return {
    demoT: $('demoT').textContent,
    demoFs: $('demoFs').textContent,
    demoStatus: $('demoStatus').textContent,
    demoVerdict: $('demoVerdict').textContent,
    demoM: $('demoM').textContent,
    demoU: $('demoU').textContent,
    demoRain: $('demoRain').textContent,
    demoPlay: $('demoPlay').textContent,
    rainPlaying: window.isDemoRainPlaying ? window.isDemoRainPlaying() : null,
    state: window.getDemoState()
  };
})()`);
const scrollDemoIntoView = () => ev(`(() => { document.getElementById('demoChart')?.scrollIntoView({ block: 'center' }); return true; })()`);

const results = {
  phase: '7-fs-freeze-after-failure', branch, gitCommit, gitDirty: true, date: new Date().toISOString(),
  params: {
    scenario: 'residual', defaultScenario: DEFAULT, wetScenario: WET,
    panelPlaySpeed: '6 h/s（真实时间）', stepDtHours: 0.1, freezeRule: '首次 fs<1 即失稳定格（此后 fs/m/u 不变）',
    rendererEnv: 'Headless Chrome + ANGLE SwiftShader (software WebGL)'
  },
  nodeVersion: process.version, browserVersion,
  modelDefaultScenario: modelMetrics(SCENARIOS.residual, DEFAULT),
  modelWetScenario: modelMetrics(SCENARIOS.residual, WET),
  demSource: null, offlineOrFallback: null,
  ui: { initial: null, midPlay: null, stoppedAtFail: null, restartAfterFail: null, resetAfterFail: null, wetPlay: null, paramChangeResim: null },
  consoleErrors: []
};

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*://s3.amazonaws.com/elevation-tiles-prod/*' }] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://localhost:3000/' });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    ready = await ev(`document.getElementById('loading')?.style.display === 'none' && !!window.terrainMesh && typeof window.getDemoState === 'function'`).catch(() => false);
    if (ready) break;
  }
  if (!ready) throw new Error('页面加载超时');
  await sleep(600);
  results.demSource = await ev(`(() => { const t = document.getElementById('measurementPanel')?.textContent || ''; return /SRTM|Terrarium|高程瓦片/.test(t) ? 'terrarium' : 'unknown'; })()`);
  results.offlineOrFallback = await ev(`(() => { const t = document.getElementById('measurementPanel')?.textContent || ''; return /程序化/.test(t); })()`);

  // 0) 初始（tNow=0，残积土默认）
  await ev(`(() => {
    const b = [...document.querySelectorAll('#demoScen button')].find(x => x.dataset.k === 'residual'); b?.click();
    document.getElementById('demoReset').click();
  })()`);
  await sleep(300);
  await scrollDemoIntoView();
  results.ui.initial = await readPanel();
  console.log('initial →', JSON.stringify({ demoT: results.ui.initial.demoT, demoFs: results.ui.initial.demoFs, verdict: results.ui.initial.demoVerdict, failT: results.ui.initial.state.failT }));
  await shot('s7-00-initial');

  // 1) 播放默认剧情：约 17h 自动停在失稳时刻（6h/s → 约 2.8s）
  await ev(`document.getElementById('demoPlay').click()`);
  let mid = null, stopped = null;
  for (let i = 0; i < 120; i++) {
    await sleep(120);
    const p = await readPanel();
    if (!mid && Number(p.demoT) >= 9) { mid = p; await scrollDemoIntoView(); await shot('s7-01-playing-mid'); }
    if (p.demoPlay.includes('重新播放')) { stopped = p; break; }
  }
  results.ui.midPlay = mid;
  results.ui.stoppedAtFail = stopped;
  console.log('mid →', JSON.stringify({ demoT: mid?.demoT, demoFs: mid?.demoFs, status: mid?.demoStatus, rainPlaying: mid?.rainPlaying }));
  console.log('stopped →', JSON.stringify({ demoT: stopped?.demoT, demoFs: stopped?.demoFs, status: stopped?.demoStatus, verdict: stopped?.demoVerdict, playBtn: stopped?.demoPlay, rainPlaying: stopped?.rainPlaying, state: stopped?.state }));
  await scrollDemoIntoView();
  await shot('s7-02-stopped-at-fail-frozen');
  await ev(`(() => { document.getElementById('demoStatus')?.scrollIntoView({ block: 'center' }); return true; })()`);
  await sleep(150);
  await shot('s7-02b-stopped-readout');

  // 2) 定格后再点播放：应从 0 重新开始
  await ev(`document.getElementById('demoPlay').click()`);
  await sleep(500);
  const restart = await readPanel();
  results.ui.restartAfterFail = restart;
  console.log('restart after fail →', JSON.stringify({ demoT: restart.demoT, playBtn: restart.demoPlay, rainPlaying: restart.rainPlaying }));
  await ev(`document.getElementById('demoReset').click()`);
  await sleep(250);
  const reset = await readPanel();
  results.ui.resetAfterFail = reset;
  console.log('reset →', JSON.stringify({ demoT: reset.demoT, demoFs: reset.demoFs, playBtn: reset.demoPlay }));

  // 3) 小雨 8mm/h：不失稳，雨停后 FS 缓慢回升（播放到 72h 自动停）
  await ev(`(() => {
    const r = document.getElementById('demoRainRate'); r.value = 8; r.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('demoReset').click();
  })()`);
  await sleep(300);
  const wetInit = await readPanel();
  await ev(`document.getElementById('demoPlay').click()`);
  let wetStopped = null;
  for (let i = 0; i < 160; i++) {
    await sleep(150);
    const p = await readPanel();
    if (p.demoPlay.includes('再播一次')) { wetStopped = p; break; }
  }
  results.ui.wetPlay = { initial: wetInit, stoppedAt72: wetStopped };
  console.log('wet 8mm/h →', JSON.stringify({ initVerdict: wetInit.demoVerdict, failT: wetInit.state.failT, fsMin: wetInit.state.fsMin, demoT: wetStopped?.demoT, demoFs: wetStopped?.demoFs, verdict: wetStopped?.demoVerdict, status: wetStopped?.demoStatus }));
  await scrollDemoIntoView();
  await shot('s7-03-wet8-recovered-72h');

  // 4) 改回雨强 25：参数改动后重新从 0 模拟（failT 恢复 17h）
  await ev(`(() => {
    const r = document.getElementById('demoRainRate'); r.value = 25; r.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(250);
  results.ui.paramChangeResim = await ev(`(() => ({ state: window.getDemoState(), verdict: document.getElementById('demoVerdict').textContent }))()`);
  console.log('param change resim →', JSON.stringify({ failT: results.ui.paramChangeResim.state.failT, fsAtFail: results.ui.paramChangeResim.state.fsAtFail, verdict: results.ui.paramChangeResim.verdict }));
} finally {
  results.consoleErrors = errs;
  results.gitDirty = (() => { try { return execSync('git status --porcelain', { cwd: REPO, encoding: 'utf8' }).trim().length > 0; } catch { return true; } })();
  writeFileSync(path.join(MET_DIR, 's7-results.json'), JSON.stringify(results, null, 2));
  console.log('WROTE', path.join(MET_DIR, 's7-results.json'), '| consoleErrors:', errs.length);
  try { ws.close(); } catch {}
  try { chrome.kill(); } catch {}
  await sleep(200);
  process.exit(0);
}
