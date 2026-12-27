// 大模型交互面板：自然语言指令 → 模拟 → 讲解；大模型不可用时本地规则降级
// 设计见 docs/superpowers/specs/2026-12-27-landslide-demo-design.md 第 4 节
import { parseCommandLocal, validateCommand, describeCommand } from './commandParser.js';

const $ = id => document.getElementById(id);
let busy = false;

function addMsg(text, who) {
    const box = $('llmMessages'); if (!box) return;
    const div = document.createElement('div');
    div.className = who === 'user'
        ? 'ml-8 px-3 py-2 rounded-lg bg-blue-600 text-white text-sm'
        : 'mr-8 px-3 py-2 rounded-lg bg-slate-800 text-slate-200 text-sm';
    div.textContent = text;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
}

async function callProxy(type, prompt) {
    const resp = await fetch('/api/proxy/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, type })
    });
    if (!resp.ok) throw new Error('proxy ' + resp.status);
    return resp.json();
}

// 模板讲解（断网降级）：数字全部来自模型计算结果
function templateExplain(st) {
    const head = st.failT !== null
        ? `${st.scenarioName}在 ${st.rainRate}mm/h 降雨持续 ${st.dur} 小时下，安全系数从 ${st.fsInit} 降至最低 ${st.fsMin}，约 ${st.failT} 小时失稳。`
        : `${st.scenarioName}在 ${st.rainRate}mm/h 降雨持续 ${st.dur} 小时下未失稳，安全系数最低 ${st.fsMin}。`;
    const why = `原因是雨水入渗使土体饱和度升至 ${Math.round(st.satPeak * 100)}%，孔隙水压力增大、抗剪强度下降。`;
    const tip = st.drainage
        ? '排水工程降低了饱和度峰值，是本场景保持稳定的关键。'
        : (st.veg < 30 ? '植被覆盖较低，根系固土作用弱；提高植被或增设排水可显著延缓失稳。'
                       : '提高植被覆盖或增设排水工程可进一步提高安全系数。');
    return head + why + tip;
}

async function explain(st) {
    try {
        const r = await callProxy('explain', JSON.stringify(st));
        if (r && typeof r.reply === 'string' && r.reply) return r.reply;
        throw new Error('empty');
    } catch {
        return templateExplain(st);
    }
}

async function handle(text) {
    if (busy || !text.trim()) return;
    busy = true;
    addMsg(text, 'user');
    const current = window.getDemoState();
    let cmd = null, viaLLM = false;
    try {
        const raw = await callProxy('command',
            `【当前状态】${JSON.stringify(current)}\n【用户】${text}`);
        cmd = validateCommand(raw, current);
        viaLLM = !!cmd;
    } catch { /* 大模型不可用，走本地规则 */ }
    if (!cmd) cmd = parseCommandLocal(text, current);

    if (!cmd) {
        addMsg('没听懂这个指令。可以试试：「模拟黄土陡坡下两天暴雨，看看没植被会怎样」或「打开排水工程再试一次」。', 'sys');
        busy = false; return;
    }
    if (cmd.action === 'answer') {
        addMsg(cmd.reply, 'sys');
        busy = false; return;
    }
    addMsg(`已理解为：${describeCommand(cmd)}${viaLLM ? '' : '（本地规则解析）'}，开始模拟。`, 'sys');
    window.applyDemoCommand(cmd);
    const st = window.getDemoState();
    addMsg(await explain(st), 'sys');
    busy = false;
}

window.initLlmPanel = function () {
    if (!$('llmInput')) return;
    const send = () => { const v = $('llmInput').value; $('llmInput').value = ''; handle(v); };
    $('llmSend').onclick = send;
    $('llmInput').addEventListener('keydown', e => { if (e.key === 'Enter') send(); });
    document.querySelectorAll('#llmPresets button').forEach(b => {
        b.onclick = () => handle(b.textContent.trim());
    });
    addMsg('你好，我是滑坡机理模拟助手。直接用一句话告诉我想模拟什么，比如「模拟黄土陡坡下两天暴雨，看看没植被会怎样」。', 'sys');
};
