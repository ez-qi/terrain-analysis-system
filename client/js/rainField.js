// 阶段 5C：降雨粒子场（纯逻辑模块，无 DOM / 无 THREE 依赖，可直接 Node 单测）
// 负责：雨强→粒子数映射、按当前地表高度生成/落地重生、局部形变后刷新地面高度。
// THREE 几何体与材质仍由 rainSystem.js 中的 RainSystem 管理。

export const RAIN_MAX_PARTICLES = 12000;
export const RAIN_MAX_RATE = 60; // mm/h，与演示面板 demoRainRate 上限一致

/** 演示雨强 (mm/h) → 0..1 强度系数 */
export function rainIntensity(rainRate) {
    const r = Number(rainRate);
    if (!Number.isFinite(r) || r <= 0) return 0;
    return Math.min(1, r / RAIN_MAX_RATE);
}

/** 演示雨强 (mm/h) → 粒子数（0 → 0；8/25/60 三档线性分档；过少时归零） */
export function rainParticleCount(rainRate, maxParticles = RAIN_MAX_PARTICLES) {
    const inten = rainIntensity(rainRate);
    if (inten <= 0) return 0;
    const n = Math.floor(Math.max(0, Number(maxParticles) || 0) * inten);
    return n < 100 ? 0 : n;
}

/** 雨层厚度（视觉世界单位）：随地形高差与选区尺寸缩放，作为统一顶部雨层的厚度 */
export function rainDropHeight(terrainSize, maxVisualHeight) {
    const size = Math.max(1, Number(terrainSize) || 2400);
    const mh = Math.max(0, Number(maxVisualHeight) || 0);
    return Math.max(120, Math.min(mh * 0.6, size * 0.28));
}

/**
 * 创建降雨粒子场（固定容量 Float32Array，原地更新，无逐帧分配）
 * @param {object} opts
 * @param {number} opts.count 粒子数
 * @param {number} opts.size 地形世界边长
 * @param {{sample:(x:number,z:number)=>number|null}|null} [opts.sampler] 当前地表高度采样器；缺省按平地 y=0 处理
 * @param {number} [opts.dropHeight] 雨层厚度（世界单位）
 * @param {number} [opts.margin] 粒子离地最小余量（世界单位）
 * @param {()=>number} [opts.rng] 随机数函数（便于测试注入）
 */
export function createRainField({ count, size, sampler = null, dropHeight = 400, margin = 2, rng = Math.random }) {
    const n = Math.max(0, Math.floor(Number(count) || 0));
    const sz = Math.max(1, Number(size) || 1);
    const half = sz / 2;
    const m = Math.max(0, Number(margin) || 0);
    const dh = Math.max(1, Number(dropHeight) || 1);
    const rand = typeof rng === 'function' ? rng : Math.random;

    const positions = new Float32Array(n * 3);
    const velocities = new Float32Array(n);
    const groundY = new Float32Array(n);
    let respawnCount = 0;

    const sampleGround = (x, z) => {
        if (!sampler || typeof sampler.sample !== 'function') return 0;
        return sampler.sample(x, z);
    };

    // 统一雨滴生成高度：以整块地形的最高地表为基准定一个全局水平雨层顶面，
    // 雨滴不再按各自脚下海拔上下浮动（否则雨层会像“贴着山形的一层壳”，视觉高度不统一）。
    // 初始播种仍沿各自列从地面到统一顶面铺满，避免低谷区域一开始没有雨；落地重生统一从顶面附近出生。
    function computeMaxGroundY() {
        const pos = sampler && sampler.positions;
        if (pos && pos.length >= 3) {
            let max = -Infinity;
            for (let i = 1; i < pos.length; i += 3) {
                const y = pos[i];
                if (Number.isFinite(y) && y > max) max = y;
            }
            if (Number.isFinite(max)) return max;
        }
        if (sampler && typeof sampler.sample === 'function') {
            let max = -Infinity;
            for (let r = 0; r <= 4; r++) {
                for (let c = 0; c <= 4; c++) {
                    const y = sampleGround((c / 4 - 0.5) * sz, (r / 4 - 0.5) * sz);
                    if (Number.isFinite(y) && y > max) max = y;
                }
            }
            if (Number.isFinite(max)) return max;
        }
        return 0;
    }
    const maxGroundY = computeMaxGroundY();
    const topY = maxGroundY + m + dh; // 全局统一雨层顶面（世界高度）

    function spawn(i, topBand) {
        let x = 0, z = 0, g = null;
        for (let k = 0; k < 8; k++) {
            x = (rand() - 0.5) * sz;
            z = (rand() - 0.5) * sz;
            if (x < -half) x = -half; else if (x > half) x = half;
            if (z < -half) z = -half; else if (z > half) z = half;
            g = sampleGround(x, z);
            if (g !== null && g !== undefined && Number.isFinite(g)) break;
            g = null;
        }
        if (g === null) {
            // 采样器异常时退到中心点/平地，保证粒子仍在合法范围内
            const gc = sampleGround(0, 0);
            g = Number.isFinite(gc) ? gc : 0;
            x = 0; z = 0;
        }
        const floor = g + m;
        let y;
        if (topBand) {
            // 重生统一从全局雨层顶部 0.88~1.0 区间进入，与当地海拔无关
            const frac = 0.88 + rand() * 0.12;
            y = topY - (1 - frac) * dh;
        } else {
            // 初始播满整列：从当地地表上方一直到统一顶面，顶面高度全球一致
            const frac = 0.10 + rand() * 0.90;
            y = floor + frac * Math.max(0, topY - floor);
        }
        if (y < floor) y = floor; // 5B 局部形变后地表可能高于初始 maxGroundY，保证不埋地
        positions[i * 3] = x;
        positions[i * 3 + 1] = y;
        positions[i * 3 + 2] = z;
        groundY[i] = g;
        velocities[i] = 80 + rand() * 120;
    }

    for (let i = 0; i < n; i++) spawn(i, false);

    /**
     * 推进一帧：下落 + 风偏移；碰到当前地表（按新 x/z 实时采样，风偏移在斜坡上也不会穿地）
     * 或出界即在该处重生到雨层顶部
     * @returns {number} 本帧重生粒子数
     */
    function step(dt, speedMultiplier = 1, wind = null) {
        if (!(n > 0) || !(dt > 0)) return 0;
        const s = Math.max(0, Number(speedMultiplier) || 1) * dt;
        const wx = (wind?.x || 0) * s;
        const wz = (wind?.z || 0) * s;
        let respawns = 0;
        for (let i = 0; i < n; i++) {
            const k = i * 3;
            const x = positions[k] + wx;
            const y = positions[k + 1] - velocities[i] * s;
            const z = positions[k + 2] + wz;
            const g = (x < -half || x > half || z < -half || z > half) ? null : sampleGround(x, z);
            if (g === null || g === undefined || !Number.isFinite(g) || y <= g) {
                spawn(i, true);
                respawns++;
            } else {
                positions[k] = x;
                positions[k + 1] = y;
                positions[k + 2] = z;
                groundY[i] = g;
            }
        }
        respawnCount += respawns;
        return respawns;
    }

    /**
     * 地表变化（5B 形变/恢复、地形重建）后重新采样每个粒子的地面高度；
     * 若地面抬高超过粒子当前位置则把粒子抬到地表上方余量处，保证不穿地。
     * @returns {{lifted:number,respawned:number}}
     */
    function refreshGround() {
        if (!(n > 0)) return { lifted: 0, respawned: 0 };
        let lifted = 0, respawned = 0;
        for (let i = 0; i < n; i++) {
            const k = i * 3;
            const x = positions[k], z = positions[k + 2];
            const g = sampleGround(x, z);
            if (g === null || g === undefined || !Number.isFinite(g)) {
                spawn(i, true);
                respawned++;
                continue;
            }
            groundY[i] = g;
            const minY = g + m;
            if (positions[k + 1] < minY) {
                positions[k + 1] = minY;
                lifted++;
            }
        }
        return { lifted, respawned };
    }

    /** 用实时采样器逐粒子核对贴地率与最小离地余量（供验收/论文指标） */
    function stats() {
        let inBounds = 0, above = 0, minClear = Infinity, sumClear = 0, checked = 0;
        for (let i = 0; i < n; i++) {
            const k = i * 3;
            const x = positions[k], z = positions[k + 2];
            const g = sampleGround(x, z);
            if (g === null || g === undefined || !Number.isFinite(g)) continue;
            checked++;
            if (x >= -half && x <= half && z >= -half && z <= half) inBounds++;
            const c = positions[k + 1] - g;
            if (c < minClear) minClear = c;
            sumClear += c;
            if (c >= -1e-4) above++;
        }
        return {
            count: n,
            checked,
            inBoundsRate: checked > 0 ? inBounds / checked : 0,
            groundRate: checked > 0 ? above / checked : 0,
            minClearance: checked > 0 && Number.isFinite(minClear) ? +minClear.toFixed(3) : null,
            avgClearance: checked > 0 ? +(sumClear / checked).toFixed(3) : null
        };
    }

    return {
        count: n,
        positions,
        velocities,
        groundY,
        dropHeight: dh,
        margin: m,
        maxGroundY,
        topY,
        spawn,
        step,
        refreshGround,
        stats,
        get respawnCount() { return respawnCount; }
    };
}
