import assert from 'node:assert';
import { test } from 'node:test';
import { parseCommandLocal, validateCommand } from '../js/commandParser.js';

const cur = { scen: 'residual', beta: 32, rainRate: 25, dur: 24, veg: 60, drainage: false };

test('答辩脚本1：残积土暴雨三天', () => {
    const c = parseCommandLocal('模拟花岗岩残积土山坡下三天暴雨', cur);
    assert.strictEqual(c.scen, 'residual');
    assert.strictEqual(c.rainRate, 25);
    assert.strictEqual(c.dur, 48); // 时长上限钳制 48h
});

test('答辩脚本2：植被全没了（增量修改）', () => {
    const c = parseCommandLocal('如果植被全没了呢', cur);
    assert.strictEqual(c.veg, 0);
    assert.strictEqual(c.scen, 'residual');
    assert.strictEqual(c.rainRate, 25);
});

test('答辩脚本3：打开排水工程', () => {
    const c = parseCommandLocal('打开排水工程再试一次', cur);
    assert.strictEqual(c.drainage, true);
});

test('黄土陡坡两天暴雨没植被', () => {
    const c = parseCommandLocal('模拟黄土陡坡下两天暴雨，看看没植被会怎样', cur);
    assert.strictEqual(c.scen, 'loess');
    assert.strictEqual(c.beta, 38);
    assert.strictEqual(c.dur, 48);
    assert.strictEqual(c.veg, 0);
});

test('显式数值：坡角/雨强/时长/植被', () => {
    const c = parseCommandLocal('坡角40度，雨强30mm/h，下12小时，植被80%', cur);
    assert.strictEqual(c.beta, 40);
    assert.strictEqual(c.rainRate, 30);
    assert.strictEqual(c.dur, 12);
    assert.strictEqual(c.veg, 80);
});

test('无关输入返回 null', () => {
    assert.strictEqual(parseCommandLocal('今天天气怎么样', cur), null);
    assert.strictEqual(parseCommandLocal('', cur), null);
});

test('大模型输出校验：越界钳制、非法拒绝', () => {
    const c = validateCommand({ action: 'simulate', scenario: 'loess', beta: 99, rainRate: 500, dur: 1, veg: -5, drainage: true }, cur);
    assert.strictEqual(c.beta, 45);
    assert.strictEqual(c.rainRate, 60);
    assert.strictEqual(c.dur, 6);
    assert.strictEqual(c.veg, 0);
    assert.strictEqual(validateCommand({ action: 'hack' }, cur), null);
    assert.strictEqual(validateCommand(null, cur), null);
    assert.strictEqual(validateCommand({ action: 'answer', reply: '因为饱和度上升' }, cur).action, 'answer');
});

test('相对坡角指令：「把这块坡变陡 5 度」按当前坡角增量计算', () => {
    assert.strictEqual(parseCommandLocal('把这块坡变陡5度', cur).beta, 37);
    assert.strictEqual(parseCommandLocal('让这块坡变缓3度', cur).beta, 29);
});

test('缓坡自适应量程：beta 按 current.betaRange 钳制，不被人为抬到 20°', () => {
    const low = { scen: 'residual', beta: 6, rainRate: 25, dur: 24, veg: 60, drainage: false, betaRange: [2, 21] };
    assert.strictEqual(parseCommandLocal('把这块坡变陡5度', low).beta, 11);
    assert.strictEqual(parseCommandLocal('让这块坡变缓3度', low).beta, 3);
    assert.strictEqual(parseCommandLocal('坡角30度', low).beta, 21); // 钳到自适应上限
    assert.strictEqual(validateCommand({ action: 'simulate', scenario: 'residual', beta: 1, rainRate: 25, dur: 24, veg: 60 }, low).beta, 2); // 钳到自适应下限
    // 未传 betaRange 时保持原 [20,45] 规则
    assert.strictEqual(validateCommand({ action: 'simulate', scenario: 'residual', beta: 10, rainRate: 25, dur: 24, veg: 60 }, cur).beta, 20);
});
