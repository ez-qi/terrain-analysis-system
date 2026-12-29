// client/js/terrainField.js
// 纯数学地形场模块（无 DOM / 无 THREE 依赖）：同时被 terrainWorker.js 与主线程回退引用，
// 保证两条路径的插值、噪声、高度函数、坡度、法线、索引完全一致，且可直接在 Node 中做单测。

export function hash(x, y) {
    const h = Math.sin(x * 12.1 + y * 37.7) * 437.54;
    return h - Math.floor(h);
}

export function noise(x, y) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3.0 - 2.0 * fx), uy = fy * fy * (3.0 - 2.0 * fy);
    const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
    return a * (1.0 - ux) * (1.0 - uy) + b * ux * (1.0 - uy) + c * (1.0 - ux) * uy + d * ux * uy;
}

export function fbm(x, y) {
    let value = 0.0, amplitude = 0.5, frequency = 1.0;
    for (let i = 0; i < 4; i++) {
        value += amplitude * noise(x * frequency, y * frequency);
        frequency *= 2.0; amplitude *= 0.5;
    }
    return value;
}

/**
 * 1D Catmull-Rom 样条（t ∈ [0,1] 在 p1 与 p2 之间），节点处严格插值（过控制点）。
 */
export function catmullRom1D(p0, p1, p2, p3, t) {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * ((2.0 * p1) + (-p0 + p2) * t +
        (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2 +
        (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3);
}

/**
 * 双线性插值（保留用于对比测试与可选 A/B 评估）。
 * grid 行方向：第 0 行 = 南侧 v=0；列方向：第 0 列 = 西侧 u=0。
 */
export function interpolateBilinear(u, v, grid) {
    if (!grid || !grid.length) return 0;
    const n = Math.round(Math.sqrt(grid.length));
    if (n < 2 || n * n !== grid.length) return 0;
    const vv = Math.min(1, Math.max(0, v)) * (n - 1);
    const uu = Math.min(1, Math.max(0, u)) * (n - 1);
    const r0 = Math.floor(vv), c0 = Math.floor(uu);
    const r1 = Math.min(n - 1, r0 + 1), c1 = Math.min(n - 1, c0 + 1);
    const fr = vv - r0, fc = uu - c0;
    const h00 = grid[r0 * n + c0], h01 = grid[r0 * n + c1];
    const h10 = grid[r1 * n + c0], h11 = grid[r1 * n + c1];
    if (![h00, h01, h10, h11].every(Number.isFinite)) return 0;
    const top = h00 * (1 - fc) + h01 * fc;
    const bottom = h10 * (1 - fc) + h11 * fc;
    return top * (1 - fr) + bottom * fr;
}

/**
 * Catmull-Rom 双三次插值（4×4=16 控制点，可分离两次一维计算），带控制点过冲钳制：
 * 结果严格钳在包围采样点的 4 个相邻控制点高程 [min, max] 内，杜绝山脊/山顶出现过冲尖刺或凹陷。
 * 网格边长 N 直接从 grid.length 推断（兼容 10/20/48 等任意方阵），边界索引做边缘复制。
 */
export function interpolateHeightBicubic(u, v, grid, opts = {}) {
    const clamp = opts.clamp !== false;
    if (!grid || !grid.length) return 0;
    const n = Math.round(Math.sqrt(grid.length));
    if (n < 2 || n * n !== grid.length) return 0;

    const vv = Math.min(1, Math.max(0, v)) * (n - 1);
    const uu = Math.min(1, Math.max(0, u)) * (n - 1);
    // 保证 r0/r1 是包围区间的两个相邻行/列
    const r0 = Math.min(n - 2, Math.floor(vv));
    const c0 = Math.min(n - 2, Math.floor(uu));
    const fr = vv - r0, fc = uu - c0;
    const r1 = r0 + 1, c1 = c0 + 1;

    const cIdx = [Math.max(0, c0 - 1), c0, c1, Math.min(n - 1, c0 + 2)];
    const at = (r, k) => {
        const val = grid[r * n + cIdx[k]];
        return Number.isFinite(val) ? val : 0;
    };
    // 沿 u 方向对 4 个相邻行（边界索引钳制到 [0, n-1]）分别做 Catmull-Rom
    const rTaps = [Math.max(0, r0 - 1), r0, r1, Math.min(n - 1, r0 + 2)];
    const colVals = rTaps.map(rr => catmullRom1D(at(rr, 0), at(rr, 1), at(rr, 2), at(rr, 3), fc));
    let res = catmullRom1D(colVals[0], colVals[1], colVals[2], colVals[3], fr);

    if (clamp) {
        const h00 = grid[r0 * n + c0], h01 = grid[r0 * n + c1];
        const h10 = grid[r1 * n + c0], h11 = grid[r1 * n + c1];
        if ([h00, h01, h10, h11].every(Number.isFinite)) {
            const mn = Math.min(h00, h01, h10, h11);
            const mx = Math.max(h00, h01, h10, h11);
            res = Math.min(mx, Math.max(mn, res));
        }
    }
    return res;
}

/**
 * 统一高度函数：DEM 插值 + 低幅高频细节噪声（按高程自适应），未提供 DEM 时使用程序化地形。
 * 默认噪声幅度 12 m、频率 9（替代原 35 m、频率 15）。
 */
export function makeHeightAt(elevationGrid, activeLat, activeLon, noiseOpts = {}) {
    const amp = noiseOpts.amp !== undefined ? noiseOpts.amp : 12.0;
    const freq = noiseOpts.freq !== undefined ? noiseOpts.freq : 9.0;
    const useBilinear = noiseOpts.interpMode === 'bilinear';
    const hasDem = !!(elevationGrid && elevationGrid.length);

    return (u, v) => {
        if (hasDem) {
            let h = useBilinear ? interpolateBilinear(u, v, elevationGrid) : interpolateHeightBicubic(u, v, elevationGrid);
            const detailIntensity = Math.min(1.0, Math.max(0, h) / 1000.0);
            h += fbm(u * freq + activeLon, v * freq + activeLat) * amp * detailIntensity;
            return h;
        }
        const macroBase = fbm(u * 3.0 + activeLon * 2.3, v * 3.0 + activeLat * 1.7) * 600.0;
        const microDetail = fbm(u * 12.0 - activeLon, v * 12.0 - activeLat) * 45.0;
        return Math.max(5.0, macroBase + microDetail);
    };
}

/**
 * 构建地形几何体数据（纯函数）：顶点、UV、解析中心差分法线、真实坡角 aSlopeDeg、Uint16/Uint32 索引。
 * 坐标约定（与阶段 1/2 验证一致）：
 *   u ∈ [0,1] → x = (u-0.5)*size（西→东）
 *   v ∈ [0,1] → z = (v-0.5)*size（南→北），uv = (u, v)，DEM grid 第 0 行 = 南侧 v=0
 *   y = height * exaggeration
 */
export function buildGeometryData(params) {
    const {
        elevationGrid, size, exaggeration, activeLat, activeLon,
        sideMetersX, sideMetersZ, allowUint32 = true, noiseOpts = {}
    } = params;

    // 不支持 32 位索引（WebGL1 无 OES_element_index_uint）时把分段数限制在 192（193²=37249 < 65535）
    const reqSegs = params.gridSize;
    const segs = (!allowUint32 && reqSegs > 192) ? 192 : reqSegs;

    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const vertsPerSide = segs + 1;
    const vertexCount = vertsPerSide * vertsPerSide;
    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const normals = new Float32Array(vertexCount * 3);
    const slopeDeg = new Float32Array(vertexCount);
    const useUint32 = vertexCount > 65535;
    const indices = useUint32 ? new Uint32Array(segs * segs * 6) : new Uint16Array(segs * segs * 6);

    const heightAt = makeHeightAt(elevationGrid, activeLat, activeLon, noiseOpts);
    const spanX = sideMetersX > 0 ? sideMetersX : 11132;
    const spanZ = sideMetersZ > 0 ? sideMetersZ : 11132;
    const eps = 1.0 / segs;

    let minHeight = Infinity, maxHeight = -Infinity;
    let sumH = 0;

    // 第一遍：高度与真实坡度（中心差分与地面实际间距，与阶段 1 同源）
    for (let r = 0; r < vertsPerSide; r++) {
        for (let c = 0; c < vertsPerSide; c++) {
            const i = r * vertsPerSide + c;
            const u = c / segs, v = r / segs;
            const h = heightAt(u, v);
            positions[i * 3] = (u - 0.5) * size;
            positions[i * 3 + 1] = h * exaggeration;
            positions[i * 3 + 2] = (v - 0.5) * size;
            uvs[i * 2] = u;
            uvs[i * 2 + 1] = v;

            const u0 = Math.max(0, u - eps), u1 = Math.min(1, u + eps);
            const v0 = Math.max(0, v - eps), v1 = Math.min(1, v + eps);
            const dHdu = (heightAt(u1, v) - heightAt(u0, v)) / Math.max((u1 - u0) * spanX, 1e-6);
            const dHdv = (heightAt(u, v1) - heightAt(u, v0)) / Math.max((v1 - v0) * spanZ, 1e-6);
            slopeDeg[i] = Math.atan(Math.hypot(dHdu, dHdv)) * 180.0 / Math.PI;

            // 视觉网格解析法线：∂P/∂u = (size, dH/du*exaggeration, 0)，法线 ∝ (-dY/du/size, 1, -dY/dv/size)
            // 其中 dY/du = dHdu_ground * spanX * exaggeration（与面法线累加方向一致但完全连续无折面）
            const nx = -dHdu * spanX * exaggeration / size;
            const nz = -dHdv * spanZ * exaggeration / size;
            const invLen = 1.0 / Math.sqrt(nx * nx + 1.0 + nz * nz);
            normals[i * 3] = nx * invLen;
            normals[i * 3 + 1] = invLen;
            normals[i * 3 + 2] = nz * invLen;

            if (h < minHeight) minHeight = h;
            if (h > maxHeight) maxHeight = h;
            sumH += h;
        }
    }

    // 索引（每格 2 个三角形，绕序 (a, cc, b) / (b, cc, d) 对应 +Y 法线）
    let idx = 0;
    for (let r = 0; r < segs; r++) {
        for (let c = 0; c < segs; c++) {
            const a = r * vertsPerSide + c;
            const b = a + 1;
            const cc = (r + 1) * vertsPerSide + c;
            const d = cc + 1;
            indices[idx++] = a; indices[idx++] = cc; indices[idx++] = b;
            indices[idx++] = b; indices[idx++] = cc; indices[idx++] = d;
        }
    }

    const t1 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    return {
        positions, normals, uvs, indices, slopeDeg, minHeight, maxHeight,
        meanHeight: sumH / vertexCount,
        gridSize: segs,
        indexType: useUint32 ? 'Uint32Array' : 'Uint16Array',
        buildMs: t1 - t0
    };
}

/**
 * Terrarium RGB 编码解码高程：h = R*256 + G + B/256 - 32768（纯函数，供单测与采样器复用）。
 */
export function decodeTerrariumRGB(r, g, b) {
    return r * 256 + g + b / 256 - 32768;
}

/**
 * Web Mercator 经纬度转浮点瓦片坐标（纯函数）。
 */
export function lonToTileX(lon, z) {
    return (lon + 180) / 360 * Math.pow(2, z);
}
export function latToTileY(lat, z) {
    const rad = lat * Math.PI / 180;
    return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * Math.pow(2, z);
}

/**
 * 计算覆盖地面正方形选区所需的瓦片范围（含边界收缩判断，纯函数）。
 * 返回 { tx0, tx1, ty0, ty1, cols, rows, count, latMin, latMax, lonMin, lonMax }
 */
export function computeTerrariumTileRange(centerLat, centerLon, meshSize, z) {
    const halfLatDeg = (meshSize / 2400) * 0.05;
    const halfLonDeg = halfLatDeg / Math.cos(centerLat * Math.PI / 180);
    const latMin = centerLat - halfLatDeg, latMax = centerLat + halfLatDeg;
    const lonMin = centerLon - halfLonDeg, lonMax = centerLon + halfLonDeg;
    const fx0 = lonToTileX(lonMin, z), fx1 = lonToTileX(lonMax, z);
    const fy0 = latToYClamp(latMax, z), fy1 = latToYClamp(latMin, z);
    const tx0 = Math.floor(fx0), tx1 = Math.floor(fx1);
    const ty0 = Math.floor(fy0), ty1 = Math.floor(fy1);
    return {
        tx0, tx1, ty0, ty1,
        cols: tx1 - tx0 + 1, rows: ty1 - ty0 + 1, count: (tx1 - tx0 + 1) * (ty1 - ty0 + 1),
        latMin, latMax, lonMin, lonMax, z
    };
}

function latToYClamp(lat, z) {
    return Math.min(Math.pow(2, z) - 1e-6, Math.max(0, latToTileY(lat, z)));
}

/**
 * 从已解码的瓦片高度字典（key = `${tx}_${ty}` → Float32Array(256*256)）双线性采样 N×N 高程网格。
 * 第 0 行 = 南侧 latMin，第 0 列 = 西侧 lonMin（与 interpolateHeight 约定一致）。纯函数可单测。
 */
export function sampleTerrariumGrid(tileHeights, range, n) {
    const { lonMin, lonMax, latMin, latMax, z } = range;
    const out = new Float32Array(n * n);
    const maxTile = Math.pow(2, z) - 1;

    for (let i = 0; i < n; i++) {
        const lat = latMin + (i / (n - 1)) * (latMax - latMin);
        const gy = Math.min(Math.pow(2, z) - 1e-6, latToTileY(lat, z));
        const ty = Math.floor(gy);
        const uPy = (gy - ty) * 256; // [0, 256] 瓦片边缘连续像素坐标
        for (let j = 0; j < n; j++) {
            const lon = lonMin + (j / (n - 1)) * (lonMax - lonMin);
            const gx = lonToTileX(lon, z);
            const tx = Math.floor(gx);
            const uPx = (gx - tx) * 256;
            out[i * n + j] = bilinearSampleTile(tileHeights, tx, ty, uPx, uPy, maxTile);
        }
    }
    return out;
}

function bilinearSampleTile(tileHeights, tx, ty, uPx, uPy, maxTile) {
    // 像素 k 的中心位于连续坐标 k+0.5，故像素索引坐标为 uPx - 0.5
    const cx = Math.min(255, Math.max(0, uPx - 0.5));
    const cy = Math.min(255, Math.max(0, uPy - 0.5));
    const x0 = Math.floor(cx), y0 = Math.floor(cy);
    const x1 = Math.min(255, x0 + 1), y1 = Math.min(255, y0 + 1);
    const fx = cx - x0, fy = cy - y0;
    const samplePix = (xx, yy) => {
        const h = tileHeights.get(`${Math.min(maxTile, Math.max(0, tx))}_${Math.min(maxTile, Math.max(0, ty))}`);
        return h ? h[yy * 256 + xx] : 0;
    };
    const h00 = samplePix(x0, y0), h10 = samplePix(x1, y0);
    const h01 = samplePix(x0, y1), h11 = samplePix(x1, y1);
    return (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
}
