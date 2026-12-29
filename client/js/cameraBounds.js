// client/js/cameraBounds.js
// 三维视口相机边界计算（纯函数，无 DOM / 无 THREE 依赖，可在 Node 中单测）。
//
// 背景：OrbitControls 默认 minDistance=0 / maxDistance=Infinity，鼠标滚轮可以无限后退，
// 地形在屏幕上不断缩小直至消失；同时透视相机 far 原为固定 10000，默认选区改为 5000 后
// 默认机位距原点已约 1.56×5000=7796，再后退一点就会越过远裁剪面被整块裁掉。
//
// 方案：所有距离与裁剪面都以「选区边长 size」为主尺度动态计算，地形重建时随之更新：
//   - 最远视距 maxDistance = 3.2 × size（约 2 个默认机位距离），此时地形仍占视口高度约 38%
//   - 远裁剪面 far = maxDistance + 包围球半径 × 1.15 + 余量，保证退到最远时四角也不被裁
//   - 最近视距 minDistance = 0.05 × size，避免相机钻进地形内部
//   - 平移目标点夹在选区范围与地形高程范围内，防止右键/双指拖拽把地形拖出视野

export const VIEW_FOV_DEG = 45;
export const MAX_DISTANCE_FACTOR = 3.2;          // 最远视距 / 选区边长
export const MIN_DISTANCE_FACTOR = 0.05;         // 最近视距 / 选区边长
export const DEFAULT_DISTANCE_FACTOR = 0.9 * Math.sqrt(3); // 默认机位 (0.9s, 0.9s, 0.9s) 到目标点的距离 / size

/**
 * @param {object} p
 * @param {number} p.size      选区平面边长（meshSize，地形平面单位）
 * @param {number} [p.minHeight] 地形最低顶点高度（已乘垂直夸张，可在基准面以下）
 * @param {number} [p.maxHeight] 地形最高顶点高度（已乘垂直夸张）
 * @param {number} [p.fovDeg]   相机垂直视角（度）
 */
export function computeCameraBounds({ size, minHeight = 0, maxHeight = 0, fovDeg = VIEW_FOV_DEG }) {
    const s = Number.isFinite(size) && size > 0 ? size : 2400;
    const lo = Number.isFinite(minHeight) ? minHeight : 0;
    const hi = Number.isFinite(maxHeight) ? maxHeight : 0;
    const hMin = Math.min(lo, hi);
    const hMax = Math.max(lo, hi);
    const heightSpan = hMax - hMin;

    // 与 buildTerrainSidesAndBottom 的基准面公式一致：baseHeight = min(-150, minH - 250)
    const bottomY = Math.min(-150, hMin - 250);
    const midY = (hMin + hMax) * 0.5;
    const verticalHalf = Math.max(hMax - midY, midY - bottomY);
    const horizontalHalfDiagonal = Math.SQRT2 * s * 0.5;
    // 以 OrbitControls target 为球心的包围球半径：最远点（底面角点）到球心的距离
    const boundingRadius = Math.hypot(horizontalHalfDiagonal, verticalHalf);

    const minDistance = Math.max(1, s * MIN_DISTANCE_FACTOR);
    const maxDistance = s * MAX_DISTANCE_FACTOR;
    const near = Math.max(0.5, s * 0.001);
    // 远裁剪面必须覆盖「最远视距 + 包围球半径」，留 15% 与 0.1s 的余量
    const far = maxDistance + boundingRadius * 1.15 + s * 0.1;

    const halfFovRad = (fovDeg * Math.PI) / 180 * 0.5;
    // 退到最远视距时，地形边长占视口高度的比例（正对时最大，越小越看不见）
    const terrainFractionAtMaxDistance = s / (2 * maxDistance * Math.tan(halfFovRad));

    return {
        minDistance,
        maxDistance,
        near,
        far,
        boundingRadius,
        defaultDistance: s * DEFAULT_DISTANCE_FACTOR,
        terrainFractionAtMaxDistance,
        // 平移目标点限制范围
        panLimitXZ: s * 0.5,
        panMinY: bottomY,
        panMaxY: hMax
    };
}