import assert from 'node:assert/strict';
import test from 'node:test';
import { deformPatch, computeFieldFromPositions, patchBetaRange } from '../js/slopePatch.js';
import { fitSlopeRawDeg } from '../js/patchProfile.js';
import { patchWeight } from '../js/slopePatch.js';

function makePlane({ gridSize = 64, size = 5000, span = 5000, exaggeration = 1.5, betaDeg = 30 } = {}) {
    const nSide = gridSize + 1;
    const positions = new Float32Array(nSide * nSide * 3);
    const tanB = Math.tan(betaDeg * Math.PI / 180);
    for (let r = 0; r < nSide; r++) {
        for (let c = 0; c < nSide; c++) {
            const i = r * nSide + c;
            const u = c / gridSize, v = r / gridSize;
            const gx = (u - 0.5) * span; // 沿 +x 为下坡方向（高程随 x 递减）
            positions[i * 3] = (u - 0.5) * size;
            positions[i * 3 + 1] = (1000 - gx * tanB) * exaggeration;
            positions[i * 3 + 2] = (v - 0.5) * size;
        }
    }
    const { slopeDeg } = computeFieldFromPositions(positions, gridSize, size, span, span, exaggeration);
    return { positions, slopeDeg, baselinePositions: positions, baselineSlopeDeg: slopeDeg, gridSize, size, spans: { x: span, z: span }, exaggeration };
}

test('5B: target==orig 时 positions 与 slopeDeg 与基线逐字节相等且不改动入参', () => {
    const base = makePlane({ betaDeg: 28 });
    const posCopy = new Float32Array(base.positions);
    const slopeCopy = new Float32Array(base.slopeDeg);
    const res = deformPatch({
        ...base,
        centerUV: { u: 0.48, v: 0.53 }, radiusMeters: 800,
        origBetaDeg: 28, targetBetaDeg: 28
    });
    assert.equal(res.isOriginal, true);
    assert.equal(res.changedVertices, 0);
    assert.equal(Buffer.compare(Buffer.from(res.positions.buffer), Buffer.from(base.positions.buffer)), 0);
    assert.equal(Buffer.compare(Buffer.from(res.slopeDeg.buffer), Buffer.from(base.slopeDeg.buffer)), 0);
    // 未修改输入快照
    assert.equal(Buffer.compare(Buffer.from(base.positions.buffer), Buffer.from(posCopy.buffer)), 0);
    assert.equal(Buffer.compare(Buffer.from(base.slopeDeg.buffer), Buffer.from(slopeCopy.buffer)), 0);
});

test('5B: 圆外顶点零位移，圆边 w(R)=0 无缝', () => {
    const base = makePlane({ betaDeg: 30 });
    const R = 700, cu = 0.45, cv = 0.55;
    const res = deformPatch({
        ...base, centerUV: { u: cu, v: cv }, radiusMeters: R,
        origBetaDeg: 30, targetBetaDeg: 42
    });
    assert.equal(res.isOriginal, false);
    assert.ok(res.changedVertices > 0);
    const nSide = base.gridSize + 1;
    let outsideMaxDelta = 0, circleEdgeMaxDelta = 0;
    for (let r = 0; r < nSide; r++) {
        for (let c = 0; c < nSide; c++) {
            const i = r * nSide + c;
            const gx = (c / base.gridSize - cu) * base.spans.x;
            const gz = (r / base.gridSize - cv) * base.spans.z;
            const d = Math.hypot(gx, gz);
            const dyReal = Math.abs(res.positions[i * 3 + 1] - base.positions[i * 3 + 1]) / base.exaggeration;
            if (d >= R) outsideMaxDelta = Math.max(outsideMaxDelta, dyReal);
            if (Math.abs(d - R) < base.spans.x / base.gridSize) circleEdgeMaxDelta = Math.max(circleEdgeMaxDelta, dyReal);
        }
    }
    assert.equal(outsideMaxDelta, 0);
    // 边界权重严格归零且单调过渡（避免网格采样位置恰好在圆边内侧导致的像素级差异）
    assert.equal(patchWeight(R, R), 0);
    assert.equal(patchWeight(R * 1.01, R), 0);
    assert.ok(patchWeight(R * 0.99, R) < patchWeight(R * 0.9, R));
});

test('5B: 合成斜面 30°→40° 后剖面拟合坡角误差 <2°（20°→35° 软化方向同理）', () => {
    const base = makePlane({ betaDeg: 30 });
    const R = 750;
    const steeper = deformPatch({
        ...base, centerUV: { u: 0.5, v: 0.5 }, radiusMeters: R, dirUV: [1, 0],
        origBetaDeg: 30, targetBetaDeg: 40
    });
    assert.ok(Math.abs(steeper.fitBetaRawAfter - 40) < 2, `30→40 拟合结果 ${steeper.fitBetaRawAfter.toFixed(2)}°`);
    assert.ok(Math.abs(steeper.fitBetaAfter - 40) < 2);

    const plane20 = makePlane({ betaDeg: 20 });
    const steeper2 = deformPatch({
        ...plane20, centerUV: { u: 0.5, v: 0.5 }, radiusMeters: R, dirUV: [1, 0],
        origBetaDeg: 20, targetBetaDeg: 35
    });
    assert.ok(Math.abs(steeper2.fitBetaRawAfter - 35) < 2, `20→35 拟合结果 ${steeper2.fitBetaRawAfter.toFixed(2)}°`);
});

test('5B: 目标角钳制（±15°、下限 min(orig,2°)、上限 60°）与高差上限整块钳制', () => {
    const base = makePlane({ betaDeg: 30 });
    const up = deformPatch({ ...base, centerUV: { u: 0.5, v: 0.5 }, radiusMeters: 600, origBetaDeg: 30, targetBetaDeg: 80 });
    assert.equal(up.effectiveTargetBetaDeg, 45); // 30+15
    const down = deformPatch({ ...base, centerUV: { u: 0.5, v: 0.5 }, radiusMeters: 600, origBetaDeg: 30, targetBetaDeg: 5 });
    assert.equal(down.effectiveTargetBetaDeg, 15); // 30-15
    const hiClamp = deformPatch({ ...base, centerUV: { u: 0.5, v: 0.5 }, radiusMeters: 600, origBetaDeg: 50, targetBetaDeg: 70 });
    assert.equal(hiClamp.effectiveTargetBetaDeg, 60); // min(50+15,60)

    // 普通缓坡（orig<12°）：旧版 12° 硬下限已去掉，可向下变缓到 2°，向上仍为 orig+15°
    const gentle = makePlane({ betaDeg: 5 });
    const gDown = deformPatch({ ...gentle, centerUV: { u: 0.5, v: 0.5 }, radiusMeters: 600, origBetaDeg: 5, targetBetaDeg: 1 });
    assert.equal(gDown.effectiveTargetBetaDeg, 2); // 2° 防退化地板
    const gUp = deformPatch({ ...gentle, centerUV: { u: 0.5, v: 0.5 }, radiusMeters: 600, origBetaDeg: 5, targetBetaDeg: 30 });
    assert.equal(gUp.effectiveTargetBetaDeg, 20); // 5+15
    // 极缓坡（orig<2°）时地板取 orig，保证回到基线永远可达（isOriginal）
    const veryFlat = makePlane({ betaDeg: 1 });
    const vDown = deformPatch({ ...veryFlat, centerUV: { u: 0.5, v: 0.5 }, radiusMeters: 600, origBetaDeg: 1.2, targetBetaDeg: 0.5 });
    assert.equal(vDown.effectiveTargetBetaDeg, 1.2);
    assert.equal(vDown.isOriginal, true);

    // 平地 relief 极小 → maxDeltaH 被 0.25*(maxH-minH) 整块缩放钳住，不越上限
    const flat = makePlane({ betaDeg: 0 });
    const capRes = deformPatch({ ...flat, centerUV: { u: 0.5, v: 0.5 }, radiusMeters: 600, origBetaDeg: 12, targetBetaDeg: 27 });
    assert.equal(capRes.clampedByDeltaH, true);
    assert.ok(capRes.maxDeltaH <= capRes.maxDeltaCap + 1e-6);
    assert.ok(Math.abs(fitSlopeRawDeg(capRes.profileAfter)) < 12); // 整块按比例缩放后远低于 27°
});

test('5B: 选中坡体坡角滑杆自适应量程（缓坡全行程有效、基线可达、上限 45°）', () => {
    assert.deepEqual(patchBetaRange(5), { min: 2, max: 20 });
    assert.deepEqual(patchBetaRange(3.24), { min: 2, max: 18.3 });
    assert.deepEqual(patchBetaRange(1.2), { min: 1.2, max: 16.2 });
    assert.deepEqual(patchBetaRange(25.19), { min: 10.1, max: 40.2 });
    assert.deepEqual(patchBetaRange(40), { min: 25, max: 45 });
    assert.deepEqual(patchBetaRange(50), { min: 35, max: 45 }); // 极陡崖上限截在 45°
    // 0.5°–45° 的任意 orig 都必须落在自适应量程内（基线可通过滑杆精确滑回）
    for (const orig of [0.5, 0.8, 1.2, 2, 3, 5, 8, 11, 12, 15, 20, 25, 30, 40, 44.9, 45]) {
        const r = patchBetaRange(orig);
        assert.ok(r.min <= orig + 1e-9 && orig <= r.max + 1e-9, `orig ${orig} 必须在 [${r.min}, ${r.max}] 内`);
        assert.ok(r.max <= 45 + 1e-9 && r.min >= 0.5, `量程越界 [${r.min}, ${r.max}]`);
    }
});
