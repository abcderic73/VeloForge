import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildProcessedRoute, BUILTIN_ROUTES } from '../js/routes/gpxParser.js';
import { VirtualGearbox } from '../js/routes/gearbox.js';
import { RouteEngine } from '../js/routes/routeEngine.js';

function makeSyntheticClimbRoute() {
  // ~1 km straight north climb rising 60m (~6% grade)
  const rawPoints = [];
  for (let i = 0; i <= 20; i++) {
    rawPoints.push({
      lat: 40.0 + i * 0.00045, // ~50m per step
      lon: -105.0,
      ele: 1600 + i * 3.0,     // 3m per 50m = 6% grade
    });
  }
  return buildProcessedRoute({
    id: 'test-climb',
    name: 'Test Climb',
    rawPoints,
  });
}

describe('GPX Route Processing & Built-in Library', () => {
  it('resamples, smooths elevation, and computes grade & gain accurately', () => {
    const route = makeSyntheticClimbRoute();
    assert.ok(route.totalDistanceM > 950 && route.totalDistanceM < 1050);
    assert.ok(route.elevationGainM >= 55 && route.elevationGainM <= 65);
    assert.ok(route.maxGradePct >= 5.0 && route.maxGradePct <= 7.0);
    assert.equal(route.hasElevation, true);
  });

  it('rejects routes with too few points or distance under 100m', () => {
    assert.throws(() => buildProcessedRoute({ name: 'Bad', rawPoints: [{ lat: 0, lon: 0, ele: 0 }] }));
    assert.throws(() => buildProcessedRoute({
      name: 'Short',
      rawPoints: [
        { lat: 40.0, lon: -105.0, ele: 100 },
        { lat: 40.0001, lon: -105.0, ele: 100 },
      ],
    }));
  });

  it('verifies all built-in U.S. routes are valid and have unique IDs', () => {
    const ids = new Set();
    assert.ok(BUILTIN_ROUTES.length >= 20);
    for (const rt of BUILTIN_ROUTES) {
      assert.ok(rt.id && !ids.has(rt.id), `Duplicate or missing route id: ${rt.id}`);
      ids.add(rt.id);
      assert.ok(rt.totalDistanceM >= 500, `Route ${rt.id} too short`);
      assert.ok(rt.points.length >= 10, `Route ${rt.id} too few points`);
    }
  });
});

describe('VirtualGearbox', () => {
  it('shifts sequentially within 1..24 bounds and reports increasing ratios', () => {
    const gb = new VirtualGearbox('zwift-24');
    const startRatio = gb.getState().ratio;
    assert.equal(gb.shiftUp(), true);
    assert.ok(gb.getState().ratio > startRatio);
    assert.equal(gb.shiftDown(), true);
    assert.equal(gb.getState().ratio, startRatio);

    for (let i = 0; i < 30; i++) gb.shiftUp();
    assert.equal(gb.getState().rearPosition, 24);
    assert.equal(gb.shiftUp(), false);
  });

  it('supports SRAM 2x12 automatic front-ring cross-chain shift and physical riser mode', () => {
    const sram = new VirtualGearbox('sram-climbing');
    assert.equal(sram.frontIndex, 0); // 33T small ring
    // Shifting up into hard gears should auto-bump to 46T big ring
    for (let i = 0; i < 8; i++) sram.shiftUp();
    assert.equal(sram.frontIndex, 1);

    const phys = new VirtualGearbox('physical');
    assert.equal(phys.getState().gradeOffsetPct, 0);
    assert.equal(phys.shiftUp(), false);
  });
});

describe('RouteEngine', () => {
  it('advances distance, scales trainer difficulty, and separates riser grade from virtual shift offset', () => {
    const route = makeSyntheticClimbRoute();
    const sentGrades = [];
    const engine = new RouteEngine({
      getSettings: () => ({ weightKg: 75 }),
      onGradeChange: (g, state) => sentGrades.push({ g, riser: state.riserGradePct }),
    });

    engine.load(route, { gearboxPreset: 'zwift-24', trainerDifficultyPct: 50 });
    engine.dispatchEffectiveGrade(true);

    // Shift harder -> trainer grade increases, but pure riser road grade stays unchanged
    const before = engine.getCurrentState();
    engine.shiftUp();
    const after = engine.getCurrentState();
    assert.ok(after.trainerGradePct > before.trainerGradePct);
    assert.equal(after.riserGradePct, before.riserGradePct);

    // Advance 20 seconds at 260W
    for (let i = 0; i < 20; i++) {
      engine.tickSecond(260);
    }
    assert.ok(engine.distanceM > 30, `Expected rider to advance along climb, got ${engine.distanceM}m`);
    assert.ok(engine.elevationGainM > 1, `Expected positive elevation gain, got ${engine.elevationGainM}m`);
    assert.ok(sentGrades.length >= 2);
  });
});
