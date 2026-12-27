import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { expandWorkoutBlocks, parseWorkoutFile, serializeToZWO } from '../js/workouts/parser.js';
import { WorkoutEngine } from '../js/workouts/engine.js';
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
