import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { factorOfSafety } from '../js/slopeModel.js';
import {
    getScenarioBetaRef, thicknessFactor, isBedrockSlope, fsForSlope, computeFsStats, BEDROCK_SLOPE_DEG
} from '../js/fsField.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const baseParams = {
    soilC: 10 + 0.6 * 6, // 13.6 kPa
    tanPhi: Math.tan(28 * Math.PI / 180),
    gammaZ: 17 * 3.5,     // 59.5 kPa
    waterRatio: 9.81 / 17,
    saturation: 0.15,
    betaRef: 32,
    thicknessK: 0
};

test('β_ref 取场景标定坡角 32/38/24，不随面板坡角滑杆改变', () => {
    assert.equal(getScenarioBetaRef('residual'), 32);
    assert.equal(getScenarioBetaRef('loess'), 38);
    assert.equal(getScenarioBetaRef('gentle'), 24);
    // fsForSlope 仅按场景参数计算：β_ref 相同、只改 S.beta 对应的调用方字段不会混入公式
    const src = readFileSync(path.join(__dirname, '../js/fsField.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.ok(!src.includes('S.beta'), 'fsField.js 代码不应引用面板当前坡角 S.beta');
    assert.equal(thicknessFactor(40, getScenarioBetaRef('residual'), 0.01), 0.92);
});

test('k=0 时厚度耦合退化为 1，逐点 FS 与 slopeModel.factorOfSafety 完全一致', () => {
    for (const slope of [0.5, 10, 24, 32, 45, 60, 85]) {
        const p = { ...baseParams, thicknessK: 0 };
        const ours = fsForSlope(slope, p);
        const ref = factorOfSafety({ betaDeg: slope, z: 3.5, gamma: 17, c: 10, phiDeg: 28, rootCohesion: 3.6, saturation: 0.15 }).fs;
        assert.ok(Math.abs(ours - Math.min(2, Math.max(0.4, ref))) < 1e-9, `slope=${slope}: ours=${ours}, ref=${ref}`);
        assert.equal(thicknessFactor(slope, 32, 0), 1);
    }
});

test('厚度系数 f 上下限钳制在 [0.4, 1.25]，陡坡薄土降低 γz 与孔压', () => {
    assert.equal(thicknessFactor(90, 32, 0.5), 0.4);
    assert.equal(thicknessFactor(0.5, 32, 0.5), 1.25);
    // 高于 βref 的坡：f<1 使 γz 与 u 同比例缩小，固定黏聚力下驱动应力减小，FS 增大
    assert.ok(fsForSlope(50, { ...baseParams, thicknessK: 0.01 }) > fsForSlope(50, { ...baseParams, thicknessK: 0 }));
    // 低于 βref 的坡（选 FS 未被 2.0 上限截断的 25°）：f>1 模拟坡脚堆积厚土，固定黏聚力占比下降，FS 降低
    assert.ok(fsForSlope(25, { ...baseParams, thicknessK: 0.01 }) < fsForSlope(25, { ...baseParams, thicknessK: 0 }));
});

test('>55° 基岩掩膜严格大于阈值，且不计入 FS<1 分母', () => {
    assert.equal(isBedrockSlope(55, true), false);
    assert.equal(isBedrockSlope(55.01, true), true);
    assert.equal(isBedrockSlope(70, false), false);
    assert.equal(BEDROCK_SLOPE_DEG, 55);

    const slopes = new Float32Array([10, 10, 65, 70]);
    // 基岩极陡壁单独用低黏聚力、高含水参数令 65°/70° 若参与计算必失稳，同时保持 10° 缓坡稳定
    const p = { ...baseParams, saturation: 0.9, soilC: 8, thicknessK: 0, bedrockSlopeDeg: 55 };
    const masked = computeFsStats(slopes, { ...p, bedrockMask: true });
    const unmasked = computeFsStats(slopes, { ...p, bedrockMask: false });
    assert.ok(fsForSlope(10, p) > 1 && fsForSlope(65, p) < 1 && fsForSlope(70, p) < 1);
    assert.equal(masked.bedrockCount, 2);
    assert.equal(masked.soilCount, 2);
    assert.equal(masked.failCount, 0); // 两个 10° 缓坡不失稳，两个基岩坡被排除
    assert.equal(unmasked.failCount, 2);
    assert.equal(unmasked.soilCount, 4);
});

test('FS<1 失稳统计严格按 1.0 判据，与色带 0.9/1.1 过渡段解耦', () => {
    // 二分找 FS=1 临界坡角，再取略陡 0.02° 使 FS 落在 (0.99, 1.0)（高于红色段 0.9，但仍应计入失稳）
    let lo = 30, hi = 50;
    for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (fsForSlope(mid, baseParams) >= 1) lo = mid; else hi = mid;
    }
    const targetSlope = lo + 0.02;
    const targetFs = fsForSlope(targetSlope, baseParams);
    assert.ok(targetFs < 1.0 && targetFs > 0.9, `目标 FS=${targetFs} 应在 (0.9,1.0) 内`);
    const stats = computeFsStats(new Float32Array([targetSlope]), { ...baseParams, thicknessK: 0, bedrockMask: false });
    assert.equal(stats.failCount, 1);
    assert.equal(stats.failRatioPct, 100);
});

test('shader 中厚度耦合公式与 1.0 失稳色带未被篡改', () => {
    const shaderSrc = readFileSync(path.join(__dirname, '../js/shaders.js'), 'utf8');
    assert.ok(shaderSrc.includes('clamp(1.0 - uThicknessK * (vSlopeDeg - uBetaRef), 0.4, 1.25)'));
    assert.ok(shaderSrc.includes('smoothstep(0.9, 1.1, fs)'));
    assert.ok(shaderSrc.includes('smoothstep(1.1, 1.3, fs)'));
});
