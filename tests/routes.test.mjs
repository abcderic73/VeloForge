import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildProcessedRoute, BUILTIN_ROUTES } from '../js/routes/gpxParser.js';
import { VirtualGearbox } from '../js/routes/gearbox.js';
import { RouteEngine } from '../js/routes/routeEngine.js';
import { sampleVelodromeAt, computeCornerGLoad } from '../js/routes/velodrome.js';
import { stepCyclingSpeedMps } from '../js/utils/metrics.js';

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

  it('verifies all built-in routes are valid and have unique IDs', () => {
    const ids = new Set();
    assert.ok(BUILTIN_ROUTES.length >= 20);
    for (const rt of BUILTIN_ROUTES) {
      assert.ok(rt.id && !ids.has(rt.id), `Duplicate or missing route id: ${rt.id}`);
      ids.add(rt.id);
      const minLen = rt.velodrome ? 200 : 500;
      assert.ok(rt.totalDistanceM >= minLen, `Route ${rt.id} too short`);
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

describe('Velodrome Mode (Velódromo Bicentenario, Aguascalientes)', () => {
  it('provides exact 250m high-resolution geometry, banking profile, and corner G-load', () => {
    const veloRoute = BUILTIN_ROUTES.find((r) => r.id === 'velo-aguascalientes-bicentenario');
    assert.ok(veloRoute, 'Expected Aguascalientes built-in velodrome route');
    assert.equal(veloRoute.totalDistanceM, 250);
    assert.equal(veloRoute.velodrome.elevationM, 1887);
    assert.ok(veloRoute.points.length >= 100, `Expected high-res oval points, got ${veloRoute.points.length}`);

    // Verify GPS track is oriented NNW-SSE (longer North-South than East-West) to match the real hall
    const lats = veloRoute.points.map((p) => p.lat);
    const lons = veloRoute.points.map((p) => p.lon);
    const latSpanM = (Math.max(...lats) - Math.min(...lats)) * 111195;
    const lonSpanM = (Math.max(...lons) - Math.min(...lons)) * 111195 * Math.cos((21.8977 * Math.PI) / 180);
    assert.ok(latSpanM > 85 && latSpanM < 98, `Expected ~92m N-S span, got ${latSpanM.toFixed(1)}m`);
    assert.ok(lonSpanM > 52 && lonSpanM < 70, `Expected ~65m E-W span, got ${lonSpanM.toFixed(1)}m`);

    const straight = sampleVelodromeAt(veloRoute.velodrome, 0);
    const turnApex = sampleVelodromeAt(veloRoute.velodrome, 52.5);
    assert.equal(straight.section, 'Home Straight');
    assert.ok(straight.bankAngleDeg <= 15);
    assert.equal(turnApex.section, 'Turn 1–2');
    assert.ok(turnApex.bankAngleDeg >= 40);

    const gStraight = computeCornerGLoad(14.0, straight.curvatureInvM);
    const gTurn = computeCornerGLoad(14.0, turnApex.curvatureInvM);
    assert.equal(gStraight, 1.0);
    assert.ok(gTurn > 1.25 && gTurn < 1.8, `Expected realistic corner G-load, got ${gTurn}`);
  });

  it('models high-altitude wood-track speed advantage, sub-second lap splits, and 1km event completion', () => {
    const veloRoute = BUILTIN_ROUTES.find((r) => r.id === 'velo-aguascalientes-bicentenario');
    assert.ok(veloRoute);

    // Compare steady-state speed at 300W: Aguascalientes Pursuit Aero vs sea-level road
    let vRoad = 10;
    let vTrack = 10;
    for (let i = 0; i < 60; i++) {
      vRoad = stepCyclingSpeedMps(vRoad, 300, 75, 0, 1.0);
      vTrack = stepCyclingSpeedMps(vTrack, 300, 75, 0, 1.0, { ...veloRoute.physics, cda: 0.215 });
    }
    assert.ok(vTrack * 3.6 > vRoad * 3.6 + 6, `Expected significant altitude+aero speed gain (track ${(vTrack * 3.6).toFixed(1)} vs road ${(vRoad * 3.6).toFixed(1)})`);

    // Simulate a 1 km Time Trial (4 laps) in RouteEngine
    let completed = false;
    const engine = new RouteEngine({
      getSettings: () => ({ weightKg: 75 }),
      onComplete: () => { completed = true; },
    });
    engine.load(veloRoute, { gearboxPreset: 'track-fixed', trackEventId: 'kilo', trackAeroId: 'pursuit' });
    assert.equal(engine.loopRoute, true);
    assert.equal(engine.gearbox.getState().style, 'track');
    assert.ok(engine.gearbox.getState().gearInches > 80);

    for (let sec = 0; sec < 120 && !completed; sec++) {
      engine.tickSecond(360);
    }
    assert.equal(completed, true, 'Expected 1 km Kilo (4 laps) to complete within 120s at 360W');
    const finalState = engine.getCurrentState();
    assert.equal(finalState.velodrome.lapHistory.length, 4);
    assert.ok(finalState.velodrome.bestLap.timeSec > 10 && finalState.velodrome.bestLap.timeSec < 25);
  });
});
