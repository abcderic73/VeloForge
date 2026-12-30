import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { expandWorkoutBlocks, parseWorkoutFile, serializeToZWO } from '../js/workouts/parser.js';
import { WorkoutEngine, isRampTestWorkout, RAMP_FAILURE_CONFIG } from '../js/workouts/engine.js';
import { BUILTIN_WORKOUTS } from '../js/workouts/library.js';
import { convertIntervalsEventToWorkout } from '../js/integrations/intervals.js';

describe('Workout Block Expansion & Parsing', () => {
  it('expands all block types into contiguous timeline segments', () => {
    const blocks = [
      { type: 'warmup', duration: 120, powerLow: 0.45, powerHigh: 0.70 },
      { type: 'intervals', repeat: 3, onDuration: 30, offDuration: 30, onPower: 1.15, offPower: 0.55 },
      { type: 'freeride', duration: 60 },
      { type: 'cooldown', duration: 120, powerLow: 0.60, powerHigh: 0.40 },
    ];
    const segs = expandWorkoutBlocks(blocks);
    assert.equal(segs.length, 1 + 6 + 1 + 1);
    assert.equal(segs[0].startSec, 0);
    assert.equal(segs[segs.length - 1].endSec, 480);

    // Check strict contiguity
    for (let i = 1; i < segs.length; i++) {
      assert.equal(segs[i].startSec, segs[i - 1].endSec);
    }
    assert.equal(segs[7].freeRide, true);
  });

  it('parses .mrc (%FTP) and .erg (watts) workout files', () => {
    const mrc = [
      '[COURSE HEADER]',
      'FILE NAME = SweetSpotTest.mrc',
      'DESCRIPTION = 2x5m Sweet Spot',
      '[END COURSE HEADER]',
      '[COURSE DATA]',
      '0.00 50',
      '5.00 75',
      '5.00 90',
      '10.00 90',
      '[END COURSE DATA]',
    ].join('\n');

    const parsedMrc = parseWorkoutFile('SweetSpotTest.mrc', mrc, 250);
    assert.equal(parsedMrc.name, 'SweetSpotTest');
    assert.equal(parsedMrc.blocks.length, 2);
    assert.equal(parsedMrc.blocks[0].type, 'warmup');
    assert.equal(parsedMrc.blocks[0].powerLow, 0.5);
    assert.equal(parsedMrc.blocks[0].powerHigh, 0.75);
    assert.equal(parsedMrc.blocks[1].type, 'steady');
    assert.equal(parsedMrc.blocks[1].power, 0.9);

    const erg = [
      '[COURSE HEADER]',
      'FTP = 200',
      '[END COURSE HEADER]',
      '[COURSE DATA]',
      '0.00 200',
      '10.00 200',
      '[END COURSE DATA]',
    ].join('\n');
    const parsedErg = parseWorkoutFile('ftp.erg', erg, 250);
    assert.equal(parsedErg.blocks[0].power, 1.0);
  });

  it('serializes workouts to valid escaped .zwo XML', () => {
    const xml = serializeToZWO({
      name: 'VO2 & Threshold "Special"',
      author: 'VeloForge',
      description: 'Hard <session>',
      blocks: [
        { type: 'warmup', duration: 300, powerLow: 0.45, powerHigh: 0.75, message: 'Spin easy & relax' },
        { type: 'intervals', repeat: 4, onDuration: 180, offDuration: 180, onPower: 1.15, offPower: 0.55 },
        { type: 'freeride', duration: 120 },
      ],
    });
    assert.match(xml, /<name>VO2 &amp; Threshold &quot;Special&quot;<\/name>/);
    assert.match(xml, /<description>Hard &lt;session&gt;<\/description>/);
    assert.match(xml, /<IntervalsT Repeat="4" OnDuration="180" OffDuration="180" OnPower="1\.15" OffPower="0\.55">/);
    assert.match(xml, /<FreeRide Duration="120">/);
  });
});

describe('WorkoutEngine', () => {
  it('interpolates ramps, applies bias clamping, skips intervals, and completes cleanly', () => {
    const targets = [];
    let completed = false;
    const engine = new WorkoutEngine({
      getFtp: () => 200,
      onTargetChange: (t) => targets.push(t),
      onComplete: () => { completed = true; },
    });

    engine.load({
      id: 'test-w',
      name: 'Test',
      blocks: [
        { type: 'ramp', duration: 10, powerLow: 0.5, powerHigh: 1.0 },
        { type: 'freeride', duration: 5 },
      ],
    });

    assert.equal(engine.getCurrentState().targetWatts, 100);
    for (let i = 0; i < 5; i++) engine.tickSecond();
    assert.equal(engine.getCurrentState().targetWatts, 150);

    // Bias scaling and bounds clamping (70%..130%)
    engine.setBiasPct(150);
    assert.equal(engine.biasPct, 130);
    assert.equal(engine.getCurrentState().targetWatts, 195);
    engine.setBiasPct(100);

    // Skip to freeride segment
    engine.skipInterval(1);
    assert.equal(engine.getCurrentState().segment.freeRide, true);
    assert.equal(targets[targets.length - 1].freeRide, true);

    // Finish workout
    for (let i = 0; i < 5; i++) engine.tickSecond();
    assert.equal(completed, true);
    assert.equal(engine.getCurrentState().completed, true);
  });

  it('auto-ends FTP Ramp Test into 5-min cooldown on pedaling stop / collapse, preserving timeline alignment', () => {
    const rampWorkout = BUILTIN_WORKOUTS.find((w) => w.id === 'builtin-ramp-test');
    assert.ok(rampWorkout);
    assert.equal(isRampTestWorkout(rampWorkout), true);

    const targets = [];
    const rampEnds = [];
    let completed = false;
    const engine = new WorkoutEngine({
      getFtp: () => 200,
      onTargetChange: (t) => targets.push(t),
      onRampEnd: (info) => rampEnds.push(info),
      onComplete: () => { completed = true; },
    });
    engine.load(rampWorkout);

    // During 5-min warmup (300s), dropping power to 0W must NOT trigger ramp failure
    for (let i = 0; i < 10; i++) {
      engine.tickSecond({ power: 0, cadence: 0, hasPowerSource: true });
    }
    assert.equal(engine.rampTestEnded, false);
    assert.equal(engine.isInRampTestPhase, false);

    // Complete rest of warmup smoothly with cadence reported
    for (let i = 10; i < 300; i++) {
      engine.tickSecond({ power: 92, cadence: 88, hasPowerSource: true });
    }
    assert.equal(engine.isInRampTestPhase, true);

    // Ride 3 full steps + 20s into Step 4 smoothly on target
    for (let i = 0; i < 200; i++) {
      const tgt = engine.getCurrentState().targetWatts;
      engine.tickSecond({ power: tgt, cadence: 90, hasPowerSource: true });
    }
    assert.equal(engine.rampTestEnded, false);
    assert.equal(engine.elapsedSec, 500);

    // Stop pedaling -> 4s of countdown warnings, then 5th second transitions to 5-min cooldown
    for (let i = 1; i < RAMP_FAILURE_CONFIG.collapseSec; i++) {
      const st = engine.tickSecond({ power: 0, cadence: 0, hasPowerSource: true });
      assert.equal(engine.rampTestEnded, false);
      assert.equal(st.rampTest.warningCountdownSec, RAMP_FAILURE_CONFIG.collapseSec - i);
      assert.equal(st.rampTest.warningReason, 'collapse');
    }

    const afterEnd = engine.tickSecond({ power: 0, cadence: 0, hasPowerSource: true });
    assert.equal(engine.rampTestEnded, true);
    assert.equal(rampEnds.length, 1);
    assert.equal(rampEnds[0].reason, 'collapse');
    assert.equal(rampEnds[0].cooldownDuration, 300);
    assert.equal(afterEnd.segment.type, 'cooldown');
    assert.equal(afterEnd.segRemaining, 300);
    assert.equal(afterEnd.targetWatts, 90); // 45% of 200W
    assert.equal(targets[targets.length - 1].targetWatts, 90);
    assert.equal(engine.totalDuration, engine.elapsedSec + 300);

    // Verify all truncated + cooldown segments remain strictly contiguous
    for (let i = 1; i < engine.segments.length; i++) {
      assert.equal(engine.segments[i].startSec, engine.segments[i - 1].endSec);
    }

    // Complete 5-min cooldown cleanly
    for (let i = 0; i < 300; i++) {
      engine.tickSecond({ power: 80, cadence: 82, hasPowerSource: true });
    }
    assert.equal(completed, true);
  });

  it('auto-ends FTP Ramp Test on sustained <85% power with step-entry grace and recovery reset', () => {
    const rampWorkout = BUILTIN_WORKOUTS.find((w) => w.id === 'builtin-ramp-test');
    const rampEnds = [];
    const engine = new WorkoutEngine({
      getFtp: () => 200,
      onRampEnd: (info) => rampEnds.push(info),
    });
    engine.load(rampWorkout);

    // Jump through warmup cleanly
    for (let i = 0; i < 300; i++) {
      engine.tickSecond({ power: 92, cadence: 90, hasPowerSource: true });
    }

    // Step-entry grace: first 4 seconds at 78% target should not increment lowPowerSec
    for (let i = 0; i < 4; i++) {
      const tgt = engine.getCurrentState().targetWatts;
      engine.tickSecond({ power: Math.round(tgt * 0.78), cadence: 85, hasPowerSource: true });
    }
    assert.equal(engine.getCurrentState().rampTest.lowPowerSec, 0);

    // Wait 1 more second past grace, then struggle for 4s and recover -> counter resets
    const tgt1 = engine.getCurrentState().targetWatts;
    engine.tickSecond({ power: tgt1, cadence: 88, hasPowerSource: true });
    for (let i = 0; i < 4; i++) {
      engine.tickSecond({ power: Math.round(tgt1 * 0.78), cadence: 80, hasPowerSource: true });
    }
    assert.equal(engine.getCurrentState().rampTest.lowPowerSec, 4);
    engine.tickSecond({ power: Math.round(tgt1 * 0.95), cadence: 88, hasPowerSource: true });
    assert.equal(engine.getCurrentState().rampTest.lowPowerSec, 0);
    assert.equal(engine.getCurrentState().rampTest.warningCountdownSec, null);

    // Sustained 9s at 75% target triggers low-power auto-cooldown
    for (let i = 0; i < RAMP_FAILURE_CONFIG.lowPowerSec; i++) {
      const tgt = engine.getCurrentState().targetWatts;
      engine.tickSecond({ power: Math.round(tgt * 0.75), cadence: 78, hasPowerSource: true });
    }
    assert.equal(engine.rampTestEnded, true);
    assert.equal(rampEnds.length, 1);
    assert.equal(rampEnds[0].reason, 'low-power');
    assert.equal(engine.getCurrentState().segment.type, 'cooldown');
  });

  it('does not false-trigger cadence collapse for power-only riders or without a power source, and supports manual end + draft restore', () => {
    const rampWorkout = BUILTIN_WORKOUTS.find((w) => w.id === 'builtin-ramp-test');
    const engine = new WorkoutEngine({ getFtp: () => 250 });
    engine.load(rampWorkout);

    // Manual end during warmup is a no-op
    assert.equal(engine.endRampTestToCooldown('manual'), false);

    // Advance past warmup with no power source connected -> never auto-ends
    for (let i = 0; i < 320; i++) {
      engine.tickSecond({ power: 0, cadence: 0, hasPowerSource: false });
    }
    assert.equal(engine.rampTestEnded, false);

    // Power-only rider (cadence always 0, hitting target watts) -> never false-triggers
    for (let i = 0; i < 20; i++) {
      const tgt = engine.getCurrentState().targetWatts;
      engine.tickSecond({ power: tgt, cadence: 0, hasPowerSource: true });
    }
    assert.equal(engine.rampTestEnded, false);

    // Manual end transitions immediately to 5-min cooldown
    assert.equal(engine.endRampTestToCooldown('manual'), true);
    assert.equal(engine.rampTestEnded, true);
    assert.equal(engine.rampEndReason, 'manual');
    engine.rampEstimatedFtp = 265;
    engine.rampPeak1mWatts = 353;

    // Draft restore preserves truncated cooldown segments and estimated FTP
    const restored = new WorkoutEngine({ getFtp: () => 250 });
    restored.load(rampWorkout);
    restored.restoreDraftState({
      segments: engine.segments,
      elapsedSec: engine.elapsedSec + 30,
      biasPct: 100,
      ergEnabled: true,
      rampTestEnded: true,
      rampEndReason: 'manual',
      rampEstimatedFtp: 265,
      rampPeak1mWatts: 353,
    });
    const st = restored.getCurrentState();
    assert.equal(st.segment.type, 'cooldown');
    assert.equal(st.segRemaining, 270);
    assert.equal(st.rampTest.ended, true);
    assert.equal(st.rampTest.estimatedFtp, 265);
  });
});

describe('Built-in Workouts & Intervals.icu Conversion', () => {
  it('ensures every built-in workout has unique ID, valid segments, and full coverage across all zones', () => {
    const ids = new Set();
    const names = new Set();
    const byCategory = new Map();
    assert.ok(BUILTIN_WORKOUTS.length >= 100, `Expected at least 100 built-in workouts, got ${BUILTIN_WORKOUTS.length}`);

    for (const w of BUILTIN_WORKOUTS) {
      assert.ok(w.id && !ids.has(w.id), `Duplicate or missing workout id: ${w.id}`);
      assert.ok(w.name && !names.has(w.name), `Duplicate or missing workout name: ${w.name}`);
      ids.add(w.id);
      names.add(w.name);

      const segs = expandWorkoutBlocks(w.blocks);
      assert.ok(segs.length > 0, `Workout ${w.id} has no segments`);
      const total = segs.reduce((s, x) => s + x.duration, 0);
      assert.ok(total >= 300, `Workout ${w.id} unexpectedly short (${total}s)`);

      // Ensure contiguous segments and reasonable power targets
      for (let i = 0; i < segs.length; i++) {
        if (i > 0) assert.equal(segs[i].startSec, segs[i - 1].endSec, `Non-contiguous segments in ${w.id}`);
        assert.ok(segs[i].powerStart > 0 && segs[i].powerStart <= 2.2, `Out-of-range powerStart in ${w.id}`);
        assert.ok(segs[i].powerEnd > 0 && segs[i].powerEnd <= 2.2, `Out-of-range powerEnd in ${w.id}`);
      }

      byCategory.set(w.category, (byCategory.get(w.category) || 0) + 1);
    }

    const expectedCategories = [
      'Recovery',
      'Endurance',
      'Tempo',
      'Sweet Spot',
      'Threshold',
      'VO2 Max',
      'Anaerobic',
      'Sprint',
      'Test',
    ];
    for (const cat of expectedCategories) {
      const count = byCategory.get(cat) || 0;
      const minExpected = cat === 'Test' ? 4 : 7;
      assert.ok(count >= minExpected, `Category ${cat} has only ${count} workouts (expected >= ${minExpected})`);
    }
  });

  it('converts Intervals.icu workout_doc repeats, ramps, and zones into VeloForge blocks', () => {
    const ev = {
      id: 4242,
      name: 'Coach VO2 Session',
      type: 'Ride',
      category: 'WORKOUT',
      start_date_local: '2026-12-21T08:00:00',
      description: 'Keep cadence high',
      workout_doc: {
        ftp: 250,
        steps: [
          { duration: 600, warmup: true, ramp: true, power: { start: 50, end: 75, units: '%ftp' } },
          {
            reps: 4,
            text: 'VO2 Repeats',
            steps: [
              { duration: 180, power: { value: 115, units: '%ftp' }, cadence: { value: 95 } },
              { duration: 180, power: { value: 55, units: '%ftp' } },
            ],
          },
          { duration: 300, power: { value: 2, units: 'power_zone' } },
        ],
      },
    };

    const w = convertIntervalsEventToWorkout(ev, 250);
    assert.equal(w.id, 'intervals-ev-4242');
    assert.equal(w.scheduledDate, '2026-12-21');
    assert.equal(w.blocks.length, 3);
    assert.equal(w.blocks[0].type, 'warmup');
    assert.equal(w.blocks[1].type, 'intervals');
    assert.equal(w.blocks[1].repeat, 4);
    assert.equal(w.blocks[1].onPower, 1.15);
    assert.equal(w.blocks[1].cadenceTarget, 95);
    assert.equal(w.blocks[2].type, 'steady');
    assert.equal(w.blocks[2].power, 0.65);
  });
});
