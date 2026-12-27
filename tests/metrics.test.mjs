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
  computePeakPowers,
  estimateFtpFromRide,
  computePowerMatchOffset,
  computeWeeklySummary,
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

describe('Phase 5 Analytics: Peak Powers, FTP Estimation, PowerMatch & Weekly Summary', () => {
  it('computes peak 5s, 1m, 5m, and 20m average powers accurately', () => {
    // 100s ride: 200W baseline with a 5s sprint @ 600W
    const samples = Array.from({ length: 100 }, (_, i) => ({ p: i >= 40 && i < 45 ? 600 : 200 }));
    const peaks = computePeakPowers(samples, [5, 60, 300, 1200]);
    assert.equal(peaks[5], 600);
    assert.equal(peaks[60], Math.round((5 * 600 + 55 * 200) / 60));
    assert.equal(peaks[300], null);
    assert.equal(peaks[1200], null);
  });

  it('estimates FTP from 20-minute (95%), 8-minute (90%), and Ramp (75%) tests', () => {
    const samples20m = Array.from({ length: 1200 }, () => ({ p: 300 }));
    const est20 = estimateFtpFromRide(
      { title: '20-Min FTP Test', samples: samples20m },
      { workout: { category: 'Test', name: '20-Min FTP Test' }, currentFtp: 250 }
    );
    assert.equal(est20.estimatedFtp, 285);
    assert.equal(est20.isExplicitTest, true);
    assert.equal(est20.isBreakthrough, true);

    const samples8m = Array.from({ length: 480 }, () => ({ p: 300 }));
    const est8 = estimateFtpFromRide(
      { title: '8-Minute FTP Test (2x8m)', samples: samples8m },
      { workout: { category: 'Test', name: '8-Minute FTP Test (2x8m)' }, currentFtp: 250 }
    );
    assert.equal(est8.estimatedFtp, 270);
    assert.equal(est8.isExplicitTest, true);
    assert.equal(est8.isBreakthrough, true);

    const samplesRamp = Array.from({ length: 180 }, (_, i) => ({ p: i >= 120 ? 360 : 180 }));
    const estRamp = estimateFtpFromRide(
      { title: 'Ramp Test', samples: samplesRamp },
      { workout: { category: 'Test', name: 'Ramp Test' }, currentFtp: 250 }
    );
    assert.equal(estRamp.estimatedFtp, 270);
  });

  it('computes signed PowerMatch ERG offsets and clamps safely', () => {
    // Trainer reports 200W while Power Meter reports 180W -> add positive offset
    const up = computePowerMatchOffset({ pmPower: 180, trainerPower: 200, currentOffset: 0, alpha: 0.5 });
    assert.equal(up, 10);

    // Trainer reports 200W while Power Meter reports 220W -> subtract offset
    const down = computePowerMatchOffset({ pmPower: 220, trainerPower: 200, currentOffset: 0, alpha: 0.5 });
    assert.equal(down, -10);

    // Clamps to +/- maxOffset
    const clamped = computePowerMatchOffset({ pmPower: 100, trainerPower: 300, currentOffset: 45, maxOffset: 50, alpha: 1 });
    assert.equal(clamped, 50);

    // Ignores coasting / near-zero power
    const coast = computePowerMatchOffset({ pmPower: 0, trainerPower: 0, currentOffset: 12 });
    assert.equal(coast, 12);
  });

  it('aggregates 7-day weekly summary across VeloForge, Intervals.icu, and Strava without double-counting', () => {
    const now = Date.UTC(2026, 11, 23, 20, 0, 0);
    const dayMs = 24 * 60 * 60 * 1000;

    const localRides = [
      { id: 'r1', startedAt: now - 1 * dayMs, durationSec: 3600, distanceMeters: 30000, tss: 70, stravaActivityId: '999', simulated: false },
      { id: 'r-sim', startedAt: now - 1 * dayMs, durationSec: 1800, distanceMeters: 15000, tss: 40, simulated: true },
      { id: 'r-old', startedAt: now - 10 * dayMs, durationSec: 3600, distanceMeters: 30000, tss: 80, simulated: false },
    ];
    const externalActivities = [
      // Duplicate of r1 via stravaActivityId -> must be ignored
      { source: 'strava', stravaActivityId: '999', startedAt: now - 1 * dayMs, durationSec: 3600, distanceMeters: 30000, tss: 70, isIndoor: true },
      // Real outdoor ride synced to BOTH Intervals.icu and Strava -> must count ONCE
      { source: 'intervals', intervalsActivityId: 'i-1', stravaActivityId: '888', startedAt: now - 2 * dayMs, durationSec: 5400, distanceMeters: 45000, tss: 95, isIndoor: false },
      { source: 'strava', stravaActivityId: '888', startedAt: now - 2 * dayMs + 30000, durationSec: 5400, distanceMeters: 45000, tss: 90, isIndoor: false },
    ];

    const summary = computeWeeklySummary({ localRides, externalActivities, ftp: 250, days: 7, nowMs: now });
    assert.equal(summary.rideCount, 2);
    assert.equal(summary.indoorCount, 1);
    assert.equal(summary.outdoorCount, 1);
    assert.equal(summary.durationSec, 9000);
    assert.equal(summary.distanceMeters, 75000);
    assert.equal(summary.tss, 165);
  });
});
