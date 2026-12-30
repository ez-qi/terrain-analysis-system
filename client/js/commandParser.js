// 自然语言指令解析：大模型输出校验/钳制 + 本地规则兜底解析（纯函数，可单测）
// 设计见 docs/superpowers/specs/2026-12-27-landslide-demo-design.md 第 4 节
import { SCENARIOS } from './slopeModel.js';

export const RANGES = { beta: [20, 45], rainRate: [0, 60], dur: [6, 48], veg: [0, 100] };

const clamp = (v, [lo, hi]) => Math.max(lo, Math.min(hi, v));

// 选中坡体时面板坡角量程随该坡体原始拟合 β 自适应（getDemoState().betaRange），指令 beta 按该量程钳制；
// 未选中坡体时沿用固定 [20,45]
function betaRangeOf(current) {
    const r = current?.betaRange;
    return Array.isArray(r) && r.length === 2 && Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[1] > r[0]
        ? r : RANGES.beta;
}

/** 校验并钳制大模型返回的指令对象；非法返回 null */
export function validateCommand(raw, current) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.action === 'answer') {
        return typeof raw.reply === 'string' && raw.reply
            ? { action: 'answer', reply: raw.reply } : null;
    }
    if (raw.action !== 'simulate') return null;
    const scen = SCENARIOS[raw.scenario] ? raw.scenario : current.scen;
    const base = scen !== current.scen
        ? { ...current, scen, beta: SCENARIOS[scen].beta, veg: SCENARIOS[scen].veg }
        : { ...current, scen };
    const cmd = { action: 'simulate', scen, reply: typeof raw.reply === 'string' ? raw.reply : '' };
    for (const k of Object.keys(RANGES)) {
        const v = Number(raw[k]);
        const range = k === 'beta' ? betaRangeOf(current) : RANGES[k];
        cmd[k] = Number.isFinite(v) ? clamp(Math.round(v), range) : base[k];
    }
    cmd.drainage = typeof raw.drainage === 'boolean' ? raw.drainage : base.drainage;
    return cmd;
}

const CN_NUM = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const num = s => (s in CN_NUM ? CN_NUM[s] : parseFloat(s));

/**
 * 本地规则解析（断网/无密钥降级，也作大模型失败兜底）。
 * 在当前状态基础上增量修改，只覆盖话里提到的字段；识别不了返回 null。
 */
export function parseCommandLocal(text, current) {
    if (!text || typeof text !== 'string') return null;
    const t = text.replace(/\s+/g, '');
    let cmd = { ...current };
    let touched = false;

    if (/黄土/.test(t)) { cmd = { ...cmd, scen: 'loess', beta: SCENARIOS.loess.beta, veg: SCENARIOS.loess.veg }; touched = true; }
    else if (/残积|花岗岩/.test(t)) { cmd = { ...cmd, scen: 'residual', beta: SCENARIOS.residual.beta, veg: SCENARIOS.residual.veg }; touched = true; }
    else if (/缓坡|丘陵/.test(t)) { cmd = { ...cmd, scen: 'gentle', beta: SCENARIOS.gentle.beta, veg: SCENARIOS.gentle.veg }; touched = true; }

    const rainExplicit = t.match(/(\d+(?:\.\d+)?)\s*(?:mm\/h|毫米每小时|毫米\/小时)/);
    if (rainExplicit) { cmd.rainRate = +rainExplicit[1]; touched = true; }
    else if (/暴雨|大暴雨|特大暴雨/.test(t)) { cmd.rainRate = 25; touched = true; }
    else if (/大雨/.test(t)) { cmd.rainRate = 15; touched = true; }
    else if (/中雨/.test(t)) { cmd.rainRate = 10; touched = true; }
    else if (/小雨|毛毛雨/.test(t)) { cmd.rainRate = 8; touched = true; }
    if (/雨(?:再)?大一倍|雨强翻倍/.test(t)) { cmd.rainRate = cmd.rainRate * 2; touched = true; }

    const durDay = t.match(/([一两二三四五六七八九十\d]+)\s*天/);
    const durHour = t.match(/(\d+)\s*(?:小时|h)/i);
    if (durDay) { cmd.dur = num(durDay[1]) * 24; touched = true; }
    else if (durHour) { cmd.dur = +durHour[1]; touched = true; }

    if (/没(?:有)?植被|植被(?:全)?没了|无植被|植被清零|砍光|光秃/.test(t)) { cmd.veg = 0; touched = true; }
    else if (/植被(?:拉满|全覆盖|恢复满)|满植被/.test(t)) { cmd.veg = 100; touched = true; }
    else {
        const vegM = t.match(/植被(?:覆盖)?(?:到|为|是)?\s*(\d+)\s*%?/);
        if (vegM) { cmd.veg = +vegM[1]; touched = true; }
    }

    if (/打开排水|排水工程|加排水|有排水/.test(t)) { cmd.drainage = true; touched = true; }
    else if (/关(?:闭|掉)排水|没排水|无排水/.test(t)) { cmd.drainage = false; touched = true; }

    const betaRelM = t.match(/(变陡|调陡|加陡|增陡|变缓|调缓|减缓|加缓)(?:了)?\s*(\d+(?:\.\d+)?)?\s*(?:度|°)?/);
    if (betaRelM) {
        const delta = betaRelM[2] !== undefined ? parseFloat(betaRelM[2]) : 5;
        const sign = /陡/.test(betaRelM[1]) ? 1 : -1;
        cmd.beta = cmd.beta + sign * delta;
        touched = true;
    } else {
        const betaM = t.match(/(\d+)\s*(?:度|°)/);
        if (betaM) { cmd.beta = +betaM[1]; touched = true; }
        else if (/坡(?:再)?陡/.test(t)) { cmd.beta = cmd.beta + 5; touched = true; }
        else if (/坡(?:再)?缓/.test(t)) { cmd.beta = cmd.beta - 5; touched = true; }
    }

    if (!touched) return null;
    return validateCommand({ action: 'simulate', scenario: cmd.scen, ...cmd }, current);
}

/** 把指令回显成一句人话，供用户确认理解是否正确 */
export function describeCommand(cmd) {
    const name = SCENARIOS[cmd.scen]?.name || cmd.scen;
    return `${name} / 坡角 ${cmd.beta}° / 雨强 ${cmd.rainRate}mm/h / 时长 ${cmd.dur}h / 植被 ${cmd.veg}% / 排水${cmd.drainage ? '开' : '关'}`;
}
