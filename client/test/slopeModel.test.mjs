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

// ---------- 阶段 7：失稳后冻结 ----------

test('失稳后冻结：默认剧情 failT≈17h，之后 fs/m/u 全部定格不变（不再回升或继续下降）', () => {
    const { series, failT } = simulateSlope(SCENARIOS.residual, base);
    assert.ok(failT !== null && failT > 16 && failT < 18, `failT=${failT}`);
    const idxFail = Math.round(failT / 0.1);
    const at = series[idxFail];
    assert.ok(at.fs < 1, `失稳时刻 fs 应 <1，实际 ${at.fs}`);
    assert.strictEqual(at.failed, true);
    assert.ok(series.slice(0, idxFail).every(p => p.failed === false), '失稳前 failed 均应为 false');
    // failT 之后所有点（0.1h 步长到 72h）严格等于失稳时刻读数
    const after = series.slice(idxFail);
    assert.strictEqual(after.length, series.length - idxFail);
    assert.ok(after.every(p => p.fs === at.fs && p.m === at.m && p.u === at.u && p.failed === true));
    // 雨停（24h）后、72h 末刻度均等于失稳值，不回升也不继续下降
    const at24 = series.find(p => p.t === 24), at72 = series.find(p => p.t === 72);
    assert.strictEqual(at24.fs, at.fs); assert.strictEqual(at72.fs, at.fs);
    assert.strictEqual(at72.m, at.m); assert.strictEqual(at72.u, at.u);
    // 失稳后最大漂移 = 0
    const maxDrift = Math.max(...after.map(p => Math.abs(p.fs - at.fs)));
    assert.strictEqual(maxDrift, 0);
});

test('失稳后冻结：未失稳的小雨场景保持原行为，雨停后 FS 缓慢回升', () => {
    const { series, failT } = simulateSlope(SCENARIOS.residual, { ...base, rainRate: 8 });
    assert.strictEqual(failT, null);
    assert.ok(series.every(p => p.failed === false), '未失稳场景不应有 failed 标记');
    const at24 = series.find(p => p.t === 24), at48 = series.find(p => p.t === 48), at72 = series.find(p => p.t === 72);
    assert.ok(at24.fs > 1 && at48.fs > at24.fs && at72.fs > at48.fs, `雨停后应回升：${at24.fs} → ${at48.fs} → ${at72.fs}`);
    assert.ok(at72.fs - at24.fs > 0.005, '回升幅度应明显大于 0');
});

test('失稳后冻结：滑坡时间只由首次 fs<1 决定，步长与判定条件不变', () => {
    const { series, failT } = simulateSlope(SCENARIOS.residual, base);
    const idxFail = Math.round(failT / 0.1);
    assert.ok(series[idxFail].fs < 1);
    assert.ok(idxFail === 0 || series[idxFail - 1].fs >= 1, 'failT 必须是首次 fs<1 的时刻');
    assert.ok(series.slice(idxFail - 3, idxFail).every(p => p.m < 1 && p.failed === false));
});
