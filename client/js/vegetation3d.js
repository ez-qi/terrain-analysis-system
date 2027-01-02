// 阶段 6：三维植被小树
// 需求修订（2026-01-02 验收）：植被不铺满全地形，只在用户选中的 A—B 剖面圆形范围内显示；
// 树冠分两类外形避免单调：偶数站 = 单个球形树冠，奇数站 = 两个球形重叠树冠。
// 纯函数部分（vegetationMaxCountForRadius / sampleCircleTreeSites / vegetationTreeCount /
// vegetationShapeCounts / computeTreeTransforms / writeTreeMatrices）不依赖 DOM 与全局 THREE，可在 Node 单测；
// 渲染部分复用 5C 的实时地表采样器贴地，用两个 InstancedMesh 分别绘制两类树形。

import { createTerrainHeightSampler } from './terrainHeight.js';
import { sampleScalarBilinear } from './patchProfile.js';

export const VEG_MAX_COUNT = 150;            // 圆半径达到参考半径（30%）时的树数上限
export const VEG_MAX_SLOPE_DEG = 50;         // aSlopeDeg 超过 50° 的极陡壁不长树
export const VEG_SLOPE_POOL_FACTOR = 4;      // 候选池倍数：剔除圆外与陡壁后仍尽量凑满
export const VEG_REF_RADIUS_PCT = 0.30;      // 参考圆半径（占选区边长）：该半径下上限 150 棵
export const VEG_MIN_COUNT_IN_CIRCLE = 4;    // 小半径圆的保底棵数
export const VEG_CIRCLE_MARGIN = 0.96;       // 采样半径相对圆环的内缩系数（树不越出圆环）
export const VEG_TREE_SHAPES = ['single', 'two'];

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function fract(x) { return x - Math.floor(x); }

/** Halton 低差异序列第 index 项（1-based，base 为 2 或 3） */
function halton(index, base) {
    let f = 1, r = 0, i = index;
    while (i > 0) {
        f /= base;
        r += f * (i % base);
        i = Math.floor(i / base);
    }
    return r;
}

/** 确定性哈希伪随机（保证重建/恢复时同一候选点的 scale、rotY 不跳动） */
function hash01(seed) {
    let h = Math.imul(seed >>> 0, 374761393) ^ 0x5bf03635;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * 选中圆形坡体内的树数上限：随圆面积（半径平方）缩放，保持与全地形时相近的树木间距。
 * 30% 半径（最大）→ 150 棵；15%（默认）→ 38 棵；5%（最小）→ 保底 4 棵。
 */
export function vegetationMaxCountForRadius(radiusPct, maxTotal = VEG_MAX_COUNT) {
    const r = Number(radiusPct);
    const mt = Math.max(1, Math.floor(Number(maxTotal) || 0));
    if (!(r > 0)) return 0;
    const scaled = Math.round(mt * (r / VEG_REF_RADIUS_PCT) ** 2);
    return clamp(scaled, Math.min(VEG_MIN_COUNT_IN_CIRCLE, mt), mt);
}

/** 第 index 个确定性圆域候选点：单位圆盘 Halton 低差异序列 + 哈希抖动，半径内缩 VEG_CIRCLE_MARGIN */
export function circleCandidateSite(index, cx, cz, radiusWorld, size = 5000) {
    const ja = (hash01(index * 2 + 1) - 0.5) * 0.35 / Math.sqrt(index);
    const jb = (hash01(index * 2 + 2) - 0.5) * 0.35 / Math.sqrt(index);
    const a = clamp(halton(index, 2) + ja, 0, 1);
    const b = fract(halton(index, 3) + jb);
    const rr = radiusWorld * VEG_CIRCLE_MARGIN * Math.sqrt(a);
    const th = 2 * Math.PI * b;
    const x = cx + rr * Math.cos(th);
    const z = cz + rr * Math.sin(th);
    return {
        u: x / size + 0.5,
        v: z / size + 0.5,
        x, z, dist: rr,
        scale: 0.85 + 0.35 * hash01(index * 2 + 101),
        rotY: 2 * Math.PI * hash01(index * 2 + 202)
    };
}

/**
 * 在选中圆形坡体（圆心 cx/cz 世界坐标、半径 radiusWorld）内按低差异序列取树站。
 * 所有站点满足 dist ≤ radiusWorld（圆内），并排除地形边界外的点与坡度 > maxSlopeDeg 的极陡壁点。
 * @returns {Array<{u,v,x,z,dist,scale,rotY}>} 最多 maxCount 个（不足时返回实际可用数）
 */
export function sampleCircleTreeSites({
    gridSize = 64,
    size = 5000,
    cx = 0,
    cz = 0,
    radiusWorld = 0,
    maxCount = VEG_MAX_COUNT,
    slopeArray = null,
    maxSlopeDeg = VEG_MAX_SLOPE_DEG,
    marginUV = 0.02
} = {}) {
    const mc = Math.max(0, Math.floor(Number(maxCount) || 0));
    const sz = Number(size) > 0 ? Number(size) : 1;
    const R = Number(radiusWorld);
    if (mc === 0 || !(R > 0)) return [];
    const hasSlope = !!(slopeArray && slopeArray.length >= (gridSize + 1) * (gridSize + 1));
    const poolSize = mc * VEG_SLOPE_POOL_FACTOR;
    const sites = [];
    for (let idx = 1; idx <= poolSize && sites.length < mc; idx++) {
        const c = circleCandidateSite(idx, cx, cz, R, sz);
        if (c.u < marginUV || c.u > 1 - marginUV || c.v < marginUV || c.v > 1 - marginUV) continue;
        if (hasSlope) {
            const s = sampleScalarBilinear(slopeArray, gridSize, c.u, c.v);
            if (Number.isFinite(s) && s > maxSlopeDeg) continue;
        }
        sites.push(c);
    }
    return sites;
}

/** 站序对应的树冠外形：偶数站为单球形（single），奇数站为两球重叠（two） */
export function treeShapeForIndex(index) {
    const i = Math.max(0, Math.floor(Number(index) || 0));
    return i % 2 === 0 ? 'single' : 'two';
}

/** 可见树总数 T 拆到两类 InstancedMesh：偶数站 single 占 ceil(T/2)，奇数站 two 占 floor(T/2) */
export function vegetationShapeCounts(totalCount) {
    const t = Math.max(0, Math.floor(Number(totalCount) || 0));
    return { single: Math.ceil(t / 2), two: Math.floor(t / 2) };
}

/** 植被覆盖率 0–100 相对圆内上限 maxCount 的目标树数：round(maxCount × veg/100)，钳制在 [0, maxCount] */
export function vegetationTreeCount(vegPct, maxCount = VEG_MAX_COUNT) {
    const mc = Math.max(0, Number(maxCount) || 0);
    const frac = clamp((Number(vegPct) || 0) / 100, 0, 1);
    return Math.round(mc * frac);
}

/**
 * 计算每棵树的落地变换（纯函数）：y 直接取当前地表高度，groundError 恒为 0。
 * 树干几何底部略伸入地下（防斜坡悬空），因此实例原点就在地表点，x/z 不因形变跳动。
 * @returns {Array<{x:number,y:number,z:number,scale:number,rotY:number,groundY:number,shape:string}>}
 */
export function computeTreeTransforms(sites, sampler, count = sites.length) {
    const out = [];
    const n = Math.min(sites.length, Math.max(0, Math.floor(count)));
    for (let i = 0; i < n; i++) {
        const s = sites[i];
        const g = sampler && typeof sampler.sample === 'function' ? sampler.sample(s.x, s.z) : null;
        const groundY = (g !== null && g !== undefined && Number.isFinite(g)) ? g : 0;
        out.push({ x: s.x, y: groundY, z: s.z, scale: s.scale, rotY: s.rotY, groundY, shape: treeShapeForIndex(i) });
    }
    return out;
}

/** 将变换写入 InstancedMesh 的列主序 instanceMatrix 数组（旋转 Y × 均匀缩放 + 平移） */
export function writeTreeMatrices(array, transforms, offsetInstance = 0) {
    for (let i = 0; i < transforms.length; i++) {
        const t = transforms[i];
        const k = (offsetInstance + i) * 16;
        const c = Math.cos(t.rotY) * t.scale, s = Math.sin(t.rotY) * t.scale;
        array[k] = c; array[k + 1] = 0; array[k + 2] = -s; array[k + 3] = 0;
        array[k + 4] = 0; array[k + 5] = t.scale; array[k + 6] = 0; array[k + 7] = 0;
        array[k + 8] = s; array[k + 9] = 0; array[k + 10] = c; array[k + 11] = 0;
        array[k + 12] = t.x; array[k + 13] = t.y; array[k + 14] = t.z; array[k + 15] = 1;
    }
    return array;
}

// ---------------- 以下为浏览器 THREE 渲染层 ----------------

const EMPTY_RAYCAST = () => {};

const state = {
    inited: false,
    scene: null,
    meshSingle: null,   // 单球形树冠 InstancedMesh（偶数站）
    meshTwo: null,      // 两球重叠树冠 InstancedMesh（奇数站）
    geometrySingle: null,
    geometryTwo: null,
    geometrySize: 0,
    material: null,
    terrainMesh: null,
    groundSampler: null,
    gridSize: 0,
    size: 5000,
    slopeArray: null,
    sites: [],
    maxCount: 0,        // 当前圆域内的树数上限（随圆半径平方缩放）
    currentVegPct: 60,
    circle: null,       // { u, v, cx, cz, radiusPct, radiusWorld } | null
    lastExaggeration: 1,
    rebuildCount: 0
};

function makeColoredNonIndexed(THREE, geom, hex) {
    const nonIdx = geom.index ? geom.toNonIndexed() : geom;
    const n = nonIdx.attributes.position.count;
    const colors = new Float32Array(n * 3);
    const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
    // 项目 renderer 默认 LinearEncoding 输出，顶点色直接写 sRGB 归一化分量即可显示预期棕/绿
    for (let i = 0; i < n; i++) { colors[i * 3] = r; colors[i * 3 + 1] = g; colors[i * 3 + 2] = b; }
    nonIdx.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    nonIdx.computeVertexNormals(); // 非索引几何逐面法线 → 真正的低多边形棱角（Lambert 不支持 flatShading 参数）
    if (nonIdx !== geom) geom.dispose();
    return nonIdx;
}

function mergeColoredGeometries(THREE, parts) {
    let total = 0;
    for (const p of parts) total += p.attributes.position.count;
    const pos = new Float32Array(total * 3);
    const nor = new Float32Array(total * 3);
    const col = new Float32Array(total * 3);
    let offset = 0;
    for (const p of parts) {
        const cnt = p.attributes.position.count;
        const src = p.attributes.position.array, nrm = p.attributes.normal.array, c = p.attributes.color.array;
        for (let i = 0; i < cnt * 3; i++) {
            pos[offset * 3 + i] = src[i];
            nor[offset * 3 + i] = nrm[i];
            col[offset * 3 + i] = c[i];
        }
        offset += cnt;
        p.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    merged.setAttribute('color', new THREE.BufferAttribute(col, 3));
    merged.computeBoundingSphere();
    return merged;
}

/**
 * 构建单个 LoD 树几何（树干 + 球冠），shape:
 *  - 'single'：低多边形球形树冠（半径 0.017·size，球心在树干顶上方，包住树干上部）
 *  - 'two'   ：主球（0.0155·size）+ 偏上侧的小球（0.0112·size）两球重叠的云朵状树冠
 */
function buildTreeGeometry(THREE, size, shape = 'single') {
    const trunkH = size * 0.011, trunkR = size * 0.0032, sink = size * 0.0025;
    const parts = [];
    const trunk = new THREE.CylinderGeometry(trunkR * 0.85, trunkR, trunkH + sink, 6, 1, false);
    trunk.translate(0, (trunkH - sink) / 2, 0); // 几何底 -sink，顶 trunkH
    parts.push(makeColoredNonIndexed(THREE, trunk, 0x8b5a2b));
    const CROWN_HEX = 0x2e8b3a;
    if (shape === 'two') {
        const cr1 = size * 0.0155, cr2 = size * 0.0112;
        const y1 = trunkH + cr1 * 0.55;
        const g1 = new THREE.SphereGeometry(cr1, 7, 5); g1.translate(0, y1, 0);
        const g2 = new THREE.SphereGeometry(cr2, 7, 5); g2.translate(cr1 * 0.45, y1 + cr1 * 0.45, cr1 * 0.10);
        parts.push(makeColoredNonIndexed(THREE, g1, CROWN_HEX));
        parts.push(makeColoredNonIndexed(THREE, g2, CROWN_HEX));
    } else {
        const cr = size * 0.017;
        const g1 = new THREE.SphereGeometry(cr, 7, 5); g1.translate(0, trunkH + cr * 0.55, 0);
        parts.push(makeColoredNonIndexed(THREE, g1, CROWN_HEX));
    }
    return mergeColoredGeometries(THREE, parts);
}

function rebuildGeometries(THREE, size) {
    if (state.geometrySingle) state.geometrySingle.dispose();
    if (state.geometryTwo) state.geometryTwo.dispose();
    state.geometrySingle = buildTreeGeometry(THREE, size, 'single');
    state.geometryTwo = buildTreeGeometry(THREE, size, 'two');
    state.geometrySize = size;
    if (state.meshSingle) state.meshSingle.geometry = state.geometrySingle;
    if (state.meshTwo) state.meshTwo.geometry = state.geometryTwo;
}

function makeInstancedMesh(THREE, geometry, name, capacity) {
    const mesh = new THREE.InstancedMesh(geometry, state.material, capacity);
    mesh.name = name;
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false; // 实例集中在选中圆域，禁用基于原点的包围球剔除
    mesh.raycast = EMPTY_RAYCAST; // 不拦截地形点击/测高/选坡
    mesh.renderOrder = 0;
    return mesh;
}

export function initVegetation3D(scene) {
    if (state.inited && state.meshSingle) return state.meshSingle;
    const THREE = typeof window !== 'undefined' ? window.THREE : null;
    if (!THREE || !scene) return null;

    const domSize = typeof document !== 'undefined' ? parseFloat(document.getElementById('meshSize')?.value) : 5000;
    state.size = Number(domSize) || 5000;
    rebuildGeometries(THREE, state.size);
    state.material = new THREE.MeshLambertMaterial({
        vertexColors: true,
        depthWrite: true,
        depthTest: true
    });
    // 偶数站 single = ceil(150/2)=75 个实例容量；奇数站 two = floor(150/2)=75
    state.meshSingle = makeInstancedMesh(THREE, state.geometrySingle, 'vegetationTrees3D', Math.ceil(VEG_MAX_COUNT / 2));
    state.meshTwo = makeInstancedMesh(THREE, state.geometryTwo, 'vegetationTrees3DTwoSphere', Math.floor(VEG_MAX_COUNT / 2));
    state.scene = scene;
    state.scene.add(state.meshSingle);
    state.scene.add(state.meshTwo);
    state.inited = true;
    applyCount();
    return state.meshSingle;
}

/** 读取当前选中的 A—B 剖面圆形坡体（无选中返回 null：不显示任何树） */
function readSelectionCircle(size) {
    if (typeof window === 'undefined' || typeof window.getPatchSelection !== 'function') return null;
    let sel = null;
    try { sel = window.getPatchSelection(); } catch { sel = null; }
    if (!sel || !sel.active || !sel.patch) return null;
    const u = Number(sel.patch.u), v = Number(sel.patch.v), radiusPct = Number(sel.patch.radiusPct);
    if (!Number.isFinite(u) || !Number.isFinite(v) || !(radiusPct > 0)) return null;
    return {
        u, v, radiusPct,
        cx: (u - 0.5) * size,
        cz: (v - 0.5) * size,
        radiusWorld: radiusPct * size
    };
}

function sameCircle(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return Math.abs(a.u - b.u) < 1e-9 && Math.abs(a.v - b.v) < 1e-9 && Math.abs(a.radiusPct - b.radiusPct) < 1e-9;
}

function writeAllMatrices() {
    const mS = state.meshSingle, mT = state.meshTwo;
    if (!mS || !mT || !state.groundSampler) return;
    const transforms = computeTreeTransforms(state.sites, state.groundSampler, state.sites.length);
    const single = [], two = [];
    for (let i = 0; i < transforms.length; i++) (i % 2 === 0 ? single : two).push(transforms[i]);
    writeTreeMatrices(mS.instanceMatrix.array, single); // 偶站 → single mesh 第 j 实例 = sites[2j]
    writeTreeMatrices(mT.instanceMatrix.array, two);    // 奇站 → two mesh 第 j 实例 = sites[2j+1]
    mS.instanceMatrix.needsUpdate = true;
    mT.instanceMatrix.needsUpdate = true;
}

function applyCount() {
    const mS = state.meshSingle, mT = state.meshTwo;
    if (!mS || !mT) return { total: 0, single: 0, two: 0 };
    const total = Math.min(state.sites.length, vegetationTreeCount(state.currentVegPct, state.maxCount));
    const { single, two } = vegetationShapeCounts(total);
    const setCount = (m, n) => {
        const vis = n > 0;
        if (m.count === n && m.visible === vis) return;
        m.count = n;
        m.visible = vis; // 0 棵时连 draw call 都不产生
    };
    setCount(mS, single);
    setCount(mT, two);
    return { total: single + two, single, two };
}

export function rebuildVegetation3D(terrainMesh, exaggeration = 1) {
    const THREE = typeof window !== 'undefined' ? window.THREE : null;
    const mesh = terrainMesh || (typeof window !== 'undefined' ? window.terrainMesh : null);
    const sc = state.scene || (typeof window !== 'undefined' ? window.scene3d : null);
    if (!THREE || !mesh || !sc) return null;
    if (!state.inited || !state.meshSingle) initVegetation3D(sc);

    const posAttr = mesh.geometry?.attributes?.position;
    if (!posAttr?.array) return null;
    const vertexCount = posAttr.count ?? (posAttr.array.length / 3);
    const inferredGrid = Math.max(1, Math.round(Math.sqrt(vertexCount)) - 1);
    const gridSize = (typeof window !== 'undefined' && window.terrainBaseline?.gridSize) || inferredGrid;
    const size = (typeof window !== 'undefined' && window.terrainBaseline?.size)
        || parseFloat(typeof document !== 'undefined' ? document.getElementById('meshSize')?.value : 0)
        || state.size;

    state.terrainMesh = mesh;
    state.lastExaggeration = Number(exaggeration) || state.lastExaggeration || 1;

    // 选区尺寸变化 → 两类树形几何一起按新 size 比例重建（几何只重建一次）
    if (Math.abs(size - state.size) > 1e-3 || state.geometrySize !== size) {
        rebuildGeometries(THREE, size);
        state.size = size;
    }

    state.gridSize = gridSize;
    // positions 里已是视觉高程（真实高程 × exaggeration），采样器返回视觉 y，不可再乘 exaggeration
    state.groundSampler = createTerrainHeightSampler(posAttr.array, gridSize, size);
    state.slopeArray = mesh.geometry?.attributes?.aSlopeDeg?.array || null;

    // 只读当前 A—B 剖面选中的圆形坡体：树只长在该圆域内；未选中时不显示任何树
    const circle = readSelectionCircle(size);
    state.circle = circle;
    if (!circle) {
        state.sites = [];
        state.maxCount = 0;
    } else {
        state.maxCount = vegetationMaxCountForRadius(circle.radiusPct, VEG_MAX_COUNT);
        state.sites = sampleCircleTreeSites({
            gridSize, size,
            cx: circle.cx, cz: circle.cz, radiusWorld: circle.radiusWorld,
            maxCount: state.maxCount, slopeArray: state.slopeArray, maxSlopeDeg: VEG_MAX_SLOPE_DEG
        });
    }
    state.rebuildCount++;

    writeAllMatrices();
    applyCount();
    return state.meshSingle;
}

/** 仅改两个 InstancedMesh 的 count：矩阵在重建时已写满，拖滑块零矩阵重算 */
export function setVegetation3D(vegPct) {
    state.currentVegPct = clamp(Number(vegPct) || 0, 0, 100);
    const { total, single, two } = applyCount();
    return { vegPct: state.currentVegPct, actualCount: total, countSingle: single, countTwo: two };
}

/**
 * 5B 局部形变/恢复后重贴地：圆域未变时只重算 y（三角面实时采样），不重新抽点、不改变已可见棵数；
 * 若选中圆域（圆心 / 半径）已变化（如换坡体、调坡体圆半径），则按新圆域重新采点重建。
 */
export function refreshVegetation3D() {
    if (!state.terrainMesh || !state.meshSingle) return { updated: 0 };
    const circle = readSelectionCircle(state.size);
    if (!sameCircle(circle, state.circle)) {
        rebuildVegetation3D(state.terrainMesh, state.lastExaggeration);
        return { updated: state.sites.length, visibleCount: state.meshSingle.count + state.meshTwo.count, rebuilt: true };
    }
    if (!state.groundSampler) return { updated: 0 };
    writeAllMatrices(); // groundSampler 引用实时 position 数组，5B 原地 set 后立即取到新高度
    const { total } = applyCount();
    return { updated: state.sites.length, visibleCount: total, rebuilt: false };
}

/** 浏览器实测/验收指标：抽前 n 棵可见树核对 instanceMatrix 平移 y 与当前地表高度误差 */
export function getVegetationStats(sampleN = 20) {
    const mS = state.meshSingle, mT = state.meshTwo;
    const countS = mS ? mS.count : 0, countT = mT ? mT.count : 0;
    const actualCount = countS + countT;
    const visibleCount = (mS && mS.visible ? countS : 0) + (mT && mT.visible ? countT : 0);
    const groundYAt = (x, z) => state.groundSampler ? state.groundSampler.sample(x, z) : null;
    let groundErrorMax = 0;
    const samples = [];
    if (visibleCount > 0) {
        const n = Math.min(sampleN || visibleCount, visibleCount);
        // 先在 single（偶站）再在 two（奇站）里各取一部分，凑满 n 棵
        const perMesh = [];
        for (let j = 0; j < countS; j++) perMesh.push({ mesh: mS, j, siteIndex: 2 * j, shape: 'single' });
        for (let j = 0; j < countT; j++) perMesh.push({ mesh: mT, j, siteIndex: 2 * j + 1, shape: 'two' });
        // 交错取样，保证单球与双球两类树形都被抽到
        perMesh.sort((a, b) => (a.j - b.j) || (a.shape === 'single' ? -1 : 1));
        for (let k = 0; k < Math.min(n, perMesh.length); k++) {
            const it = perMesh[k];
            const arr = it.mesh.instanceMatrix.array;
            const p = it.j * 16;
            const x = arr[p + 12], y = arr[p + 13], z = arr[p + 14];
            const gy = groundYAt(x, z);
            const err = gy === null ? Infinity : Math.abs(y - gy);
            if (err > groundErrorMax) groundErrorMax = err;
            samples.push({ i: it.siteIndex, shape: it.shape, x: +x.toFixed(2), y: +y.toFixed(3), z: +z.toFixed(2), groundY: gy === null ? null : +gy.toFixed(3), error: +err.toFixed(6) });
        }
    }
    let maxSlopeOnTrees = 0;
    const slopeAttr = (typeof window !== 'undefined' ? window.terrainMesh?.geometry?.attributes?.aSlopeDeg : null);
    if (slopeAttr?.array && visibleCount > 0) {
        const checkSite = (siteIndex) => {
            const s = state.sites[siteIndex];
            if (!s) return;
            const sv = sampleScalarBilinear(slopeAttr.array, state.gridSize, s.u, s.v);
            if (sv > maxSlopeOnTrees) maxSlopeOnTrees = sv;
        };
        for (let j = 0; j < countS; j++) checkSite(2 * j);
        for (let j = 0; j < countT; j++) checkSite(2 * j + 1);
    }
    const drawCallContribution = (mS && mS.visible && mS.count > 0 ? 1 : 0) + (mT && mT.visible && mT.count > 0 ? 1 : 0);
    return {
        inited: state.inited,
        vegPct: state.currentVegPct,
        maxCount: state.maxCount,
        candidateSites: state.sites.length,
        actualCount,
        countSingle: countS,
        countTwo: countT,
        visibleCount,
        meshVisible: !!(mS && mS.visible) || !!(mT && mT.visible),
        inScene: !!(mS && state.scene && mS.parent === state.scene) && !!(mT && mT.parent === state.scene),
        drawCallContribution,
        raycastDisabled: !!(mS && mS.raycast === EMPTY_RAYCAST) && !!(mT && mT.raycast === EMPTY_RAYCAST),
        frustumCulled: !!(mS && mT && mS.frustumCulled === false && mT.frustumCulled === false),
        maxSlopeOnTreesDeg: +maxSlopeOnTrees.toFixed(2),
        groundErrorMax,
        rebuildCount: state.rebuildCount,
        circle: state.circle ? {
            u: state.circle.u, v: state.circle.v, radiusPct: state.circle.radiusPct,
            cx: state.circle.cx, cz: state.circle.cz, radiusWorld: state.circle.radiusWorld
        } : null,
        samples
    };
}

if (typeof window !== 'undefined') {
    window.initVegetation3D = initVegetation3D;
    window.rebuildVegetation3D = rebuildVegetation3D;
    window.setVegetation3D = setVegetation3D;
    window.refreshVegetation3D = refreshVegetation3D;
    window.getVegetationStats = getVegetationStats;
}
