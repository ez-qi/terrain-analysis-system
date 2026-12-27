// 滑坡演示模型：无限边坡安全系数（纯计算，无 DOM 依赖，可单测）
// FS = [c' + 根系固土 + (γz·cos²β − u)·tanφ′] / (γz·sinβ·cosβ)
// u 为孔隙水压力，随降雨入渗、土体饱和度上升而增大。
// 教学演示模型，参数为典型量级，非工程预测。

export const SCENARIOS = {
    residual: {
        name: '花岗岩残积土山坡', beta: 32, z: 3.5, gamma: 17, c: 10, phi: 28,
        root: 6, Ks: 35, veg: 60, soil: '#b07a45', rock: '#6b7280',
        desc: '南方丘陵常见：残积土层厚、透水性强，暴雨长历时入渗后易沿土岩界面滑动。'
    },
    loess: {
        name: '黄土陡坡', beta: 38, z: 4, gamma: 16, c: 15, phi: 24,
        root: 3, Ks: 14, veg: 30, soil: '#d9b26a', rock: '#8a7a5c',
        desc: '黄土垂直节理发育、遇水强度骤降，平时勉强稳定，降雨后快速失稳。'
    },
    gentle: {
        name: '缓坡丘陵', beta: 24, z: 3, gamma: 17, c: 12, phi: 30,
        root: 6, Ks: 30, veg: 70, soil: '#9a7b4f', rock: '#6b7280',
        desc: '坡度缓、植被好，同样降雨下安全系数始终较高，作为对照组。'
    }
};

export function factorOfSafety({ betaDeg, z, gamma, c, phiDeg, rootCohesion, saturation }) {
    const beta = betaDeg * Math.PI / 180;
    const cosB = Math.cos(beta), sinB = Math.sin(beta);
    const u = saturation * 9.81 * z * cosB * cosB;
    const resisting = c + rootCohesion + (gamma * z * cosB * cosB - u) * Math.tan(phiDeg * Math.PI / 180);
    const driving = gamma * z * sinB * cosB;
    return { fs: resisting / driving, u };
}

/**
 * 模拟 0-72h：降雨入渗（有入渗上限、植被截留）→ 饱和度变化（排水降低）→ FS 序列
 * @returns {{series: Array, failT: number|null}}
 */
export function simulateSlope(scenario, { beta, rainRate, dur, veg, drainage }) {
    const p = scenario, vegFrac = veg / 100;
    const drain = drainage ? 14 : 1.2;   // mm/h 等效排水速率
    const porosity = 0.16;               // 有效储水孔隙率
    const dt = 0.1;
    let m = 0.15;                        // 初始饱和度
    const series = [];
    let failT = null;
    for (let i = 0; i <= 720; i++) {
        const t = i * dt;
        const { fs, u } = factorOfSafety({
            betaDeg: beta, z: p.z, gamma: p.gamma, c: p.c, phiDeg: p.phi,
            rootCohesion: vegFrac * p.root, saturation: m
        });
        series.push({ t, m, u, fs, rain: Math.min(t, dur) * rainRate });
        if (failT === null && fs < 1) failT = t;
        const infiltration = t < dur ? Math.min(rainRate, p.Ks) * (1 - 0.35 * vegFrac) : 0;
        m = Math.max(0, Math.min(1, m + (infiltration - drain * m) / (p.z * porosity * 1000) * dt));
    }
    return { series, failT };
}
