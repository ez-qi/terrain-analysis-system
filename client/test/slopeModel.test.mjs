import assert from 'node:assert';
import { test } from 'node:test';
import { SCENARIOS, simulateSlope } from '../js/slopeModel.js';

const base = { beta: 32, rainRate: 25, dur: 24, veg: 60, drainage: false };

test('残积土默认暴雨：17h 左右失稳', () => {
    const { series, failT } = simulateSlope(SCENARIOS.residual, base);
    assert.ok(series[0].fs > 1.2 && series[0].fs < 1.4);
    assert.ok(failT > 14 && failT < 20, `failT=${failT}`);
});

test('小雨不失稳', () => {
    const { failT } = simulateSlope(SCENARIOS.residual, { ...base, rainRate: 8 });
    assert.strictEqual(failT, null);
});

test('植被拉满可保住边坡，清零则更早失稳', () => {
    assert.strictEqual(simulateSlope(SCENARIOS.residual, { ...base, veg: 100 }).failT, null);
    const bare = simulateSlope(SCENARIOS.residual, { ...base, veg: 0 }).failT;
    assert.ok(bare !== null && bare < 10);
});

test('排水工程可保住边坡', () => {
    assert.strictEqual(simulateSlope(SCENARIOS.residual, { ...base, drainage: true }).failT, null);
});

test('黄土陡坡初始接近临界且快速失稳', () => {
    const s = SCENARIOS.loess;
    const { series, failT } = simulateSlope(s, { beta: s.beta, rainRate: 25, dur: 24, veg: s.veg, drainage: false });
    assert.ok(series[0].fs < 1.1);
    assert.ok(failT !== null && failT < 8);
});

test('缓坡对照组不失稳', () => {
    const s = SCENARIOS.gentle;
    assert.strictEqual(simulateSlope(s, { beta: s.beta, rainRate: 50, dur: 12, veg: s.veg, drainage: false }).failT, null);
});
