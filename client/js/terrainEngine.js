// 三维空间高程数据解算与插值引擎模块
// 数据链优先级：本地 GeoTIFF（后端） → Terrarium 高程瓦片（默认 48×48，无坐标点数配额） → Open-Meteo（≤20×20 后备） → 本地程序化兜底
import { slopeDegAt } from './terrainSlope.js';
import { buildGeometryData, interpolateHeightBicubic, computeTerrariumTileRange, sampleTerrariumGrid, decodeTerrariumRGB } from './terrainField.js';

const TERRARIUM_Z = 11; // z=11 在 30°N 约 65m/像素，覆盖默认 23km 选区只需约 6 张 PNG
const OM_MAX_GRID_SIZE = 20; // Open-Meteo 坐标配额限制，后备采样上限 20×20
const OM_BATCH_SIZE = 100;  // Open-Meteo 单请求坐标上限 100
const OM_CONCURRENCY = 2;   // 限制并发避免触发分钟级 429

let elevationGridSize = 48;  // 默认 DEM 控制点网格边长（可被 setElevationGridSize / URL ?demRes= 覆盖）
let openMeteoGridSize = 20;  // Open-Meteo 后备路径使用的网格边长

// 若 URL 带 ?demRes=10/20/48 则作为初始 DEM 采样分辨率（便于 A/B 对比与实验复现）
try {
    if (typeof location !== 'undefined' && location.search) {
        const q = parseInt(new URLSearchParams(location.search).get('demRes'), 10);
        if (q >= 4 && q <= 256) elevationGridSize = q;
    }
} catch { /* ignore */ }

export function setElevationGridSize(n) {
    if (Number.isInteger(n) && n >= 4 && n <= 256) elevationGridSize = n;
    return elevationGridSize;
}
export function getElevationGridSize() {
    return elevationGridSize;
}

// ==========================================
// 前端 DEM 内存缓存（key 含 lat / lon / size / resolution）
// 缓存 Promise 以合并并发重复请求；若最终结果为 null 则清除缓存以便下次重试
// ==========================================
const demMemoryCache = new Map();

export function clearDemMemoryCache() {
    demMemoryCache.clear();
}

export function getDemMemoryCacheSize() {
    return demMemoryCache.size;
}

// Terrarium 瓦片解码结果缓存（瓦片可跨相邻选区复用，限制最大 160 片）
const tileHeightCache = new Map();
function getCachedTile(key) {
    if (!tileHeightCache.has(key)) return undefined;
    const v = tileHeightCache.get(key);
    tileHeightCache.delete(key); tileHeightCache.set(key, v); // LRU 刷新
    return v;
}
function setCachedTile(key, val) {
    tileHeightCache.set(key, val);
    if (tileHeightCache.size > 160) {
        const oldestKey = tileHeightCache.keys().next().value;
        tileHeightCache.delete(oldestKey);
    }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function loadTerrariumTileHeight(z, tx, ty, tries = 2) {
    const key = `${z}_${tx}_${ty}`;
    const cached = getCachedTile(key);
    if (cached) return cached;

    const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${tx}/${ty}.png`;
    let lastErr = null;
    for (let k = 0; k <= tries; k++) {
        try {
            const response = await fetch(url);
            if (!response.ok) throw new Error(`Terrarium HTTP ${response.status}`);
            const bmp = await createImageBitmap(await response.blob());
            const canvas = document.createElement('canvas');
            canvas.width = 256; canvas.height = 256;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(bmp, 0, 0);
            bmp.close?.();
            const d = ctx.getImageData(0, 0, 256, 256).data;
            const heights = new Float32Array(256 * 256);
            for (let p = 0, j = 0; p < d.length; p += 4, j++) {
                heights[j] = decodeTerrariumRGB(d[p], d[p + 1], d[p + 2]);
            }
            setCachedTile(key, heights);
            return heights;
        } catch (err) {
            lastErr = err;
            if (k < tries) await sleep(1000);
        }
    }
    throw lastErr || new Error('Terrarium 瓦片拉取失败');
}

/**
 * 从 Terrarium 瓦片采样 n×n 真实高程网格（第 0 行 = 南侧 latMin）
 */
async function fetchTerrariumElevation(centerLat, centerLon, n) {
    const range = computeTerrariumTileRange(centerLat, centerLon, currentMeshSize(), TERRARIUM_Z);
    const tasks = [];
    for (let ty = range.ty0; ty <= range.ty1; ty++) {
        for (let tx = range.tx0; tx <= range.tx1; tx++) {
            tasks.push(loadTerrariumTileHeight(range.z, tx, ty));
        }
    }
    const heightsList = await Promise.all(tasks);
    const tileHeights = new Map();
    let idx = 0;
    for (let ty = range.ty0; ty <= range.ty1; ty++) {
        for (let tx = range.tx0; tx <= range.tx1; tx++) {
            tileHeights.set(`${tx}_${ty}`, heightsList[idx++]);
        }
    }
    const grid = sampleTerrariumGrid(tileHeights, range, n);
    return { elevation: Array.from(grid), tileCount: tasks.length };
}

function currentMeshSize() {
    return parseFloat(document.getElementById('meshSize').value);
}

async function fetchRealElevation(centerLat, centerLon) {
    const meshPhysicalSize = currentMeshSize();
    const resolution = elevationGridSize;
    const cacheKey = `${centerLat.toFixed(4)},${centerLon.toFixed(4)},${meshPhysicalSize},${resolution}`;
    const cachedEntry = demMemoryCache.get(cacheKey);
    if (cachedEntry) {
        window.lastDemFetchMeta = { ...cachedEntry.metaRef, cacheHit: true };
        return cachedEntry.promise;
    }

    const t0 = performance.now();
    const metaRef = { cacheHit: false, resolution, source: 'procedural' };
    const p = (async () => {
        // 1. 本地 GeoTIFF 后端（后端已含 gridResolution 采样与 LRU 缓存）
        try {
            const response = await fetch(
                `/api/dem/elevation?lat=${centerLat}&lon=${centerLon}&size=${meshPhysicalSize}&resolution=${resolution}`
            );
            if (response.ok) {
                const data = await response.json();
                if (data.elevation && data.elevation.length > 0) {
                    Object.assign(metaRef, { resolution, source: 'geotiff' });
                    return data.elevation;
                }
            }
        } catch (err) {
            console.warn('本地 DEM 服务不可用:', err.message);
        }

        // 2. Terrarium 高程瓦片（真实 DEM，瓦片级拉取不受 Open-Meteo 坐标配额限流）
        try {
            const { elevation, tileCount } = await fetchTerrariumElevation(centerLat, centerLon, resolution);
            Object.assign(metaRef, { resolution, source: 'terrarium', tileCount });
            return elevation;
        } catch (err) {
            console.warn('Terrarium 高程瓦片不可用，回退 Open-Meteo:', err.message);
        }

        // 3. Open-Meteo 后备（受点数配额约束，网格封顶 20×20，分片并发 2 + 429 退避）
        const omGrid = await fetchOpenMeteoFallback(centerLat, centerLon, Math.min(openMeteoGridSize, resolution));
        if (omGrid) {
            Object.assign(metaRef, { resolution: Math.min(openMeteoGridSize, resolution), source: 'open-meteo' });
            return omGrid;
        }

        Object.assign(metaRef, { resolution, source: 'procedural' });
        return null;
    })();

    const entry = { promise: p, metaRef };
    demMemoryCache.set(cacheKey, entry);
    const result = await p;
    window.lastDemFetchMeta = { ...metaRef };
    window.lastDemFetchElapsedMs = Math.round(performance.now() - t0);
    if (!result) demMemoryCache.delete(cacheKey);
    return result;
}

/**
 * Open-Meteo 后备高程请求：分片（每片 ≤100 坐标）、并发数受限、429 自动退避重试。
 */
async function fetchOpenMeteoFallback(centerLat, centerLon, forcedSize) {
    const size = forcedSize || Math.min(openMeteoGridSize, elevationGridSize);
    const lats = [];
    const lons = [];
    const meshPhysicalSize = currentMeshSize();
    const halfLatDeg = (meshPhysicalSize / 2400) * 0.05;
    const halfLonDeg = halfLatDeg / Math.cos(centerLat * Math.PI / 180); // 地面正方形

    for (let i = 0; i < size; i++) {
        // 行约定：第 0 行 = 南侧 latMin（v=0, uv.y=0），与 demService / interpolateHeight 一致
        const lat = (centerLat - halfLatDeg) + (i / (size - 1)) * (halfLatDeg * 2);
        for (let j = 0; j < size; j++) {
            const lon = (centerLon - halfLonDeg) + (j / (size - 1)) * (halfLonDeg * 2);
            lats.push(lat.toFixed(5));
            lons.push(lon.toFixed(5));
        }
    }

    const batches = [];
    for (let s = 0; s < lats.length; s += OM_BATCH_SIZE) {
        batches.push([lats.slice(s, s + OM_BATCH_SIZE).join(','), lons.slice(s, s + OM_BATCH_SIZE).join(',')]);
    }

    const fetchBatch = async (la, lo) => {
        for (let k = 0; k < 3; k++) {
            try {
                const r = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${la}&longitude=${lo}`);
                if (r.ok) {
                    const d = await r.json();
                    return d.elevation;
                }
                if (r.status === 429 && k < 2) {
                    await sleep(4000 * (k + 1)); // 限流退避 4s / 8s
                    continue;
                }
                throw new Error(`Open-Meteo HTTP ${r.status}`);
            } catch (err) {
                if (k === 2) throw err;
                await sleep(2000);
            }
        }
        throw new Error('Open-Meteo 请求失败');
    };

    try {
        const results = new Array(batches.length);
        let next = 0;
        const worker = async () => {
            while (next < batches.length) {
                const idx = next++;
                results[idx] = await fetchBatch(batches[idx][0], batches[idx][1]);
            }
        };
        await Promise.all(Array.from({ length: Math.min(OM_CONCURRENCY, batches.length) }, worker));
        const merged = results.flat();
        return merged.length === size * size ? merged : null;
    } catch (err) {
        console.warn('Open-Meteo 高程后备请求失败:', err.message);
        return null;
    }
}

// ==========================================
// WebWorker 地形几何体生成（带主线程同步回退，共用 buildGeometryData）
// ==========================================
let terrainWorkerInstance = null;
let workerRequestSeq = 0;
function getTerrainWorker() {
    if (!terrainWorkerInstance) {
        terrainWorkerInstance = new Worker(new URL('./terrainWorker.js', import.meta.url), { type: 'module' });
    }
    return terrainWorkerInstance;
}

function browserSupportsUint32Index() {
    const r = window.renderer3d;
    if (!r || !r.capabilities) return true; // Node 测试或未初始化环境默认按 WebGL2 支持处理
    return !!(r.capabilities.isWebGL2 || r.extensions.has('OES_element_index_uint'));
}

function buildTerrainGeometryAsync(elevationGrid, gridSize, size, exaggeration, activeLat, activeLon, sideMetersX, sideMetersZ, allowUint32) {
    const supportsUint32 = allowUint32 !== undefined ? allowUint32 : browserSupportsUint32Index();
    return new Promise((resolve) => {
        let settled = false;
        const worker = getTerrainWorker();
        const reqId = ++workerRequestSeq;

        const finish = (data) => {
            if (settled) return;
            settled = true;
            worker.removeEventListener('message', onMessage);
            worker.removeEventListener('error', onError);
            if (data && !data.error) {
                resolve(data);
            } else {
                if (data && data.error) console.warn('Worker 几何体生成失败，回退主线程:', data.error);
                resolve(buildTerrainGeometrySync(elevationGrid, gridSize, size, exaggeration, activeLat, activeLon, sideMetersX, sideMetersZ, supportsUint32));
            }
        };
        const onMessage = (e) => {
            // 通过 reqId 配对请求与响应，防止多个并发 build 互相抢错第一个返回的结果
            if (!e.data || e.data.reqId !== reqId) return;
            finish(e.data);
        };
        const onError = (err) => {
            console.warn('Worker 异常，回退主线程:', err.message || err);
            finish({ error: err.message || String(err) });
        };

        worker.addEventListener('message', onMessage);
        worker.addEventListener('error', onError);
        worker.postMessage({
            type: 'build',
            reqId,
            elevation: elevationGrid,
            gridSize,
            size,
            exaggeration,
            activeLat,
            activeLon,
            sideMetersX,
            sideMetersZ,
            allowUint32: supportsUint32
        }, []);
    });
}

/**
 * 主线程同步回退实现：与 terrainWorker.js 共用 buildGeometryData，算法与索引类型完全一致。
 */
function buildTerrainGeometrySync(elevationGrid, gridSize, size, exaggeration, activeLat, activeLon, sideMetersX, sideMetersZ, allowUint32) {
    return buildGeometryData({
        elevationGrid,
        gridSize,
        size,
        exaggeration,
        activeLat,
        activeLon,
        sideMetersX,
        sideMetersZ,
        allowUint32: allowUint32 !== undefined ? allowUint32 : browserSupportsUint32Index()
    });
}

// 暴露给 main.js / 测试
window.fetchRealElevation = fetchRealElevation;
window.fetchOpenMeteoFallback = fetchOpenMeteoFallback;
window.interpolateHeight = (u, v, grid) => interpolateHeightBicubic(u, v, grid);
window.setElevationGridSize = setElevationGridSize;
window.getElevationGridSize = getElevationGridSize;
window.clearDemMemoryCache = clearDemMemoryCache;
window.buildTerrainGeometryAsync = buildTerrainGeometryAsync;
window.buildTerrainGeometrySync = buildTerrainGeometrySync;

export { fetchRealElevation, buildTerrainGeometryAsync, buildTerrainGeometrySync, slopeDegAt };
