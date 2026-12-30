// 当前地表高度查询（纯函数模块，无 DOM / 无 THREE 依赖，可直接 Node 单测）
// 约定（与 terrainField.js / slopePatch.js 一致）：
//   u ∈ [0,1] → x = (u-0.5)*size（西→东），v ∈ [0,1] → z = (v-0.5)*size（南→北）
//   positions[i*3+1] 为视觉高度（真实海拔 × exaggeration），顶点索引 i = r*(gridSize+1) + c
//   三角剖分与 terrainField.js 的索引一致：单元内对角线连接 (r,c+1)-(r+1,c)
// 采样器直接引用实时 positions 数组：5B 形变/恢复通过 array.set() 原地写回时，无需重建采样器即刻生效。

/**
 * 创建当前地形高度采样器
 * @param {Float32Array|number[]} positions 实时顶点坐标数组（长度 3*(gridSize+1)^2）
 * @param {number} gridSize 网格分段数
 * @param {number} size 地形世界边长（与选区 meshSize 一致）
 */
export function createTerrainHeightSampler(positions, gridSize, size) {
    const segs = Math.floor(Number(gridSize));
    const sz = Number(size);
    const nSide = segs + 1;
    const half = sz / 2;
    const valid = !!(positions && positions.length >= nSide * nSide * 3 && segs >= 1 && sz > 0 && Number.isFinite(sz));

    const contains = (x, z) => Number.isFinite(x) && Number.isFinite(z) && x >= -half && x <= half && z >= -half && z <= half;

    /**
     * 查询世界坐标 (x,z) 处的当前地表视觉高度；超出地形范围返回 null
     * @returns {number|null}
     */
    function sample(x, z) {
        if (!valid || !contains(x, z)) return null;
        const u = (x + half) / sz; // 0..1
        const v = (z + half) / sz;
        const fu = Math.min(segs, Math.max(0, u * segs));
        const fv = Math.min(segs, Math.max(0, v * segs));
        const c0 = Math.min(segs - 1, Math.floor(fu));
        const r0 = Math.min(segs - 1, Math.floor(fv));
        const tx = fu - c0;
        const tz = fv - r0;
        const stride = nSide * 3;
        const iA = (r0 * nSide + c0) * 3 + 1;
        const hA = positions[iA];
        const hB = positions[iA + 3];        // 同排右侧 (r0, c0+1)
        const hC = positions[iA + stride];   // 下一排同列 (r0+1, c0)
        const hD = positions[iA + stride + 3]; // 右下 (r0+1, c0+1)
        // 与网格渲染三角剖分完全一致，避免粒子在粗网格上悬空或陷入
        if (tx + tz <= 1) return hA + (hB - hA) * tx + (hC - hA) * tz;
        return hD + (hC - hD) * (1 - tx) + (hB - hD) * (1 - tz);
    }

    return {
        sample,
        contains,
        get gridSize() { return segs; },
        get size() { return sz; },
        get halfSize() { return half; },
        get positions() { return positions; },
        get valid() { return valid; }
    };
}

/**
 * 从当前 terrainMesh 的 geometry.attributes.position 创建采样器（实时数组引用）
 * @param {{geometry?:{attributes?:{position?:{array?:Float32Array}}}}} mesh
 * @param {number} gridSize
 * @param {number} size
 */
export function createTerrainHeightSamplerFromMesh(mesh, gridSize, size) {
    const arr = mesh?.geometry?.attributes?.position?.array;
    return createTerrainHeightSampler(arr, gridSize, size);
}
