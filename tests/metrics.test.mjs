import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  getPowerZone,
  getPowerZoneByFraction,
  getHrZone,
  computeNormalizedPower,
  computeIF,
  computeTSS,
  estimateSpeedKmh,
  stepCyclingSpeedMps,
  formatDuration,
  formatDurationLong,
  formatSpeed,
  formatDistance,
  formatElevation,
  summarizeWorkoutSegments,
} from '../js/utils/metrics.js';

describe('Cycling Zones', () => {
  it('classifies Coggan power zones accurately across boundaries', () => {
    assert.equal(getPowerZone(100, 250).key, 'Z1'); // 40%
    assert.equal(getPowerZone(165, 250).key, 'Z2'); // 66%
    assert.equal(getPowerZone(210, 250).key, 'Z3'); // 84%
    assert.equal(getPowerZone(250, 250).key, 'Z4'); // 100%
    assert.equal(getPowerZone(290, 250).key, 'Z5'); // 116%
    assert.equal(getPowerZone(340, 250).key, 'Z6'); // 136%
    assert.equal(getPowerZone(500, 250).key, 'Z7'); // 200%
    assert.equal(getPowerZoneByFraction(0.95).key, 'Z4');
  });

  it('classifies HR zones and handles invalid/zero inputs safely', () => {
    assert.equal(getHrZone(0, 190).key, 'Z1');
    assert.equal(getHrZone(125, 190).key, 'Z2'); // ~65.8%
    assert.equal(getHrZone(160, 190).key, 'Z4'); // ~84.2%
    assert.equal(getHrZone(185, 190).key, 'Z5'); // ~97.4%
  });
});

describe('NP, IF, and TSS Math', () => {
  it('computes NP equal to steady power for constant efforts', () => {
    const steady = Array(600).fill(250);
    assert.equal(computeNormalizedPower(steady), 250);
    assert.equal(computeIF(250, 250), 1);
    assert.equal(computeTSS(3600, 250, 250), 100);
  });

  it('weights variable intervals higher than arithmetic average power', () => {
    // 5 x (60s @ 350W / 60s @ 150W) -> avg = 250W, NP must be significantly higher
    const samples = [];
    for (let rep = 0; rep < 5; rep++) {
      for (let i = 0; i < 60; i++) samples.push(350);
      for (let i = 0; i < 60; i++) samples.push(150);
    }
    const np = computeNormalizedPower(samples);
    assert.ok(np > 270 && np < 320, `Expected NP between 270 and 320, got ${np}`);
  });

  it('handles short rides under 30 seconds gracefully', () => {
    assert.equal(computeNormalizedPower([]), 0);
    assert.equal(computeNormalizedPower([200, 220, 240]), 220);
  });
});

describe('Cycling Speed & Momentum Physics', () => {
  it('estimates realistic flat, uphill, and downhill speeds from watts', () => {
    assert.equal(estimateSpeedKmh(0, 75, 0), 0);
    const flat = estimateSpeedKmh(250, 75, 0);
    const climb = estimateSpeedKmh(250, 75, 8);
    const descent = estimateSpeedKmh(250, 75, -5);

    assert.ok(flat > 30 && flat < 40, `Expected ~35 km/h flat @ 250W, got ${flat.toFixed(1)}`);
    assert.ok(climb > 10 && climb < 16, `Expected ~12 km/h on 8% climb @ 250W, got ${climb.toFixed(1)}`);
    assert.ok(descent > flat, `Expected descent (${descent.toFixed(1)}) > flat (${flat.toFixed(1)})`);
  });

  it('models parked state, acceleration, uphill coasting stop, and downhill coasting', () => {
    // Parked stays parked at 0W
    assert.equal(stepCyclingSpeedMps(0, 0, 75, 0, 1.0), 0);

    // Pedaling accelerates from standstill
    let v = 0;
    for (let i = 0; i < 15; i++) {
      v = stepCyclingSpeedMps(v, 250, 75, 0, 1.0);
    }
    assert.ok(v * 3.6 > 25, `Expected speed > 25 km/h after 15s @ 250W, got ${(v * 3.6).toFixed(1)}`);

    // Coasting on a steep climb decelerates to 0
    let climbV = 5.0;
    for (let i = 0; i < 20; i++) {
      climbV = stepCyclingSpeedMps(climbV, 0, 75, 8, 1.0);
    }
    assert.equal(climbV, 0);

    // Coasting while already moving on a -6% descent accelerates via gravity
    const vStart = 8.0;
    const vAfter = stepCyclingSpeedMps(vStart, 0, 75, -6, 1.0);
    assert.ok(vAfter > vStart, `Expected downhill coast acceleration: ${vAfter} > ${vStart}`);
  });
});

describe('Formatting & Workout Summary Helpers', () => {
  it('formats durations, speed, distance, and elevation in metric and imperial', () => {
    assert.equal(formatDuration(65), '01:05');
    assert.equal(formatDuration(3661), '01:01:01');
    assert.equal(formatDurationLong(3900), '1h 5m');
    assert.equal(formatSpeed(36, 'metric'), '36.0');
    assert.equal(formatSpeed(36, 'imperial'), '22.4');
    assert.equal(formatDistance(10000, 'metric'), '10.00');
    assert.equal(formatDistance(1609.34, 'imperial'), '1.00');
    assert.equal(formatElevation(1000, 'metric'), '1000 m');
    assert.equal(formatElevation(1000, 'imperial'), '3281 ft');
  });

  it('summarizes steady and ramp workout segments accurately', () => {
    const summary = summarizeWorkoutSegments([
      { duration: 1800, powerStart: 1.0, powerEnd: 1.0 },
      { duration: 1800, powerStart: 1.0, powerEnd: 1.0 },
    ], 250);
    assert.equal(summary.duration, 3600);
    assert.equal(summary.np, 250);
    assert.equal(summary.ifactor, 1);
    assert.equal(summary.tss, 100);
    assert.equal(summary.kj, 900);
  });
});
