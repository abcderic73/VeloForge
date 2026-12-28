import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { BUILTIN_WORKOUTS } from '../js/workouts/library.js';
import {
  formatLocalYmd,
  addDaysYmd,
  diffDaysYmd,
  computePmcSeries,
  computeAerobicDecoupling,
  computeRideCompliance,
} from '../js/training/pmc.js';
import {
  DEFAULT_PROGRESSION_LEVELS,
  seedProgressionLevelsFromRides,
  updateProgressionLevels,
  findBestWorkout,
} from '../js/training/progression.js';
import {
  HIGH_INTENSITY_CATEGORIES,
  generateTrainingPlan,
  adaptPlanAfterRide,
  adaptSingleSession,
  validateWorkoutBlocks,
} from '../js/training/planEngine.js';

describe('PMC (CTL / ATL / TSB) & Ride Physiology Math', () => {
  it('computes rising CTL/ATL and negative TSB across consecutive training days while excluding simulated rides', () => {
    const endDate = new Date(2026, 5, 20, 12, 0, 0); // 2026-06-20
    const endYmd = formatLocalYmd(endDate);
    const localRides = [];

    // 14 consecutive real rides of 80 TSS each + 1 fake 500 TSS simulated ride
    for (let i = 13; i >= 0; i--) {
      const ymd = addDaysYmd(endYmd, -i);
      const [y, m, d] = ymd.split('-').map(Number);
      localRides.push({
        id: `ride-${i}`,
        startedAt: new Date(y, m - 1, d, 9, 0, 0).getTime(),
        durationSec: 3600,
        tss: 80,
        simulated: false,
      });
    }
    localRides.push({
      id: 'sim-ignored',
      startedAt: endDate.getTime() - 3600 * 1000,
      durationSec: 3600,
      tss: 500,
      simulated: true,
    });

    const pmc = computePmcSeries({ localRides, days: 30, endDate });
    assert.equal(pmc.series.length, 30);
    assert.equal(pmc.current.weeklyTss, 560); // 7 * 80, simulated excluded
    assert.ok(pmc.current.ctl > 20 && pmc.current.ctl < 30, `unexpected CTL ${pmc.current.ctl}`);
    assert.ok(pmc.current.atl > 65 && pmc.current.atl < 75, `unexpected ATL ${pmc.current.atl}`);
    assert.ok(pmc.current.tsb < -35, `expected deep negative TSB, got ${pmc.current.tsb}`);
    assert.equal(pmc.current.status, 'overreaching');
  });

  it('deduplicates overlapping local and external Strava/Intervals rides in PMC', () => {
    const t0 = new Date(2026, 5, 18, 8, 0, 0).getTime();
    const pmc = computePmcSeries({
      localRides: [
        { id: 'r1', startedAt: t0, durationSec: 3600, tss: 70, stravaActivityId: 's123' },
      ],
      externalActivities: [
        // Same ride from Strava (must be deduped)
        { id: 'ext-1', source: 'strava', startedAt: t0 + 30000, durationSec: 3600, tss: 72, stravaActivityId: 's123' },
        // Separate outdoor ride next day (must be counted)
        { id: 'ext-2', source: 'intervals', startedAt: t0 + 86400000, durationSec: 5400, tss: 110, isIndoor: false },
      ],
      days: 14,
      endDate: new Date(2026, 5, 20, 12, 0, 0),
    });
    assert.equal(pmc.current.weeklyTss, 180);
    assert.equal(pmc.current.ridesLast7d, 2);
  });

  it('computes positive aerobic decoupling when HR drifts upward at constant power', () => {
    const samples = [];
    for (let t = 0; t < 3600; t++) {
      // Constant 200W, HR drifts from 140 bpm in first half to 154 bpm in second half (~10% drift)
      const hr = t < 1800 ? 140 : 154;
      samples.push({ t, p: 200, hr });
    }
    const drift = computeAerobicDecoupling(samples);
    assert.ok(drift !== null && drift > 8 && drift < 12, `expected ~9% decoupling, got ${drift}`);
  });

  it('scores structured workout compliance accurately for completed vs cut-short rides', () => {
    const workout = BUILTIN_WORKOUTS.find((w) => w.category === 'Sweet Spot');
    assert.ok(workout);

    const goodSamples = Array.from({ length: 3600 }, (_, t) => ({ t, p: 220, tgt: 220, hr: 150 }));
    const good = computeRideCompliance(
      { durationSec: 3600, np: 220, tss: 75, samples: goodSamples },
      workout,
      250
    );
    assert.ok(good.scorePct >= 80, `expected high compliance, got ${good.scorePct}`);
    assert.notEqual(good.status, 'struggled');

    const failed = computeRideCompliance(
      { durationSec: 900, np: 140, tss: 15, samples: goodSamples.slice(0, 900) },
      workout,
      250
    );
    assert.equal(failed.status, 'struggled');
    assert.ok(failed.scorePct < 68);
  });
});

describe('Progression Levels & Workout Library Matching', () => {
  it('increases progression level faster on easy RPE and eases down on struggled rides', () => {
    const workout = BUILTIN_WORKOUTS.find((w) => w.category === 'Sweet Spot' && w.level >= 3.0);
    assert.ok(workout);

    const easyRes = updateProgressionLevels(DEFAULT_PROGRESSION_LEVELS, {
      workout,
      rpe: 3,
      compliance: { scorePct: 96, status: 'completed' },
    });
    assert.ok(easyRes.newLevel > DEFAULT_PROGRESSION_LEVELS['Sweet Spot']);
    assert.ok(easyRes.delta >= 0.4);

    const hardRes = updateProgressionLevels(DEFAULT_PROGRESSION_LEVELS, {
      workout,
      rpe: 9,
      compliance: { scorePct: 55, status: 'struggled' },
    });
    assert.ok(hardRes.newLevel < DEFAULT_PROGRESSION_LEVELS['Sweet Spot']);
  });

  it('seeds starting levels from recent completed local rides', () => {
    const thWorkout = BUILTIN_WORKOUTS.find((w) => w.category === 'Threshold' && w.level >= 4.5);
    assert.ok(thWorkout);
    const seeded = seedProgressionLevelsFromRides(
      [{ id: 'r1', workoutId: thWorkout.id, startedAt: Date.now() - 86400000, rpe: 6, simulated: false }],
      BUILTIN_WORKOUTS
    );
    assert.ok(seeded.Threshold >= thWorkout.level);
  });

  it('matches best workout and alternates honoring category, level, duration cap, and exclusions', () => {
    const first = findBestWorkout({
      workouts: BUILTIN_WORKOUTS,
      category: 'Threshold',
      targetLevel: 4.0,
      targetDurationSec: 3600,
      maxDurationSec: 3900,
    });
    assert.ok(first.match?.workout);
    assert.equal(first.match.workout.category, 'Threshold');
    assert.ok(first.alternates.length >= 2);

    const second = findBestWorkout({
      workouts: BUILTIN_WORKOUTS,
      category: 'Threshold',
      targetLevel: 4.0,
      targetDurationSec: 3600,
      excludeIds: [first.match.workout.id],
    });
    assert.notEqual(second.match.workout.id, first.match.workout.id);
  });
});

describe('Adaptive Training Plan Generation, Post-Ride Adaptation & Safety Validator', () => {
  it('generates a multi-week periodized plan respecting available days, recovery weeks, and hard-day spacing', () => {
    const plan = generateTrainingPlan(
      {
        discipline: 'climbing',
        eventName: 'Alpine Gran Fondo',
        eventDate: '2026-09-13',
        weeklyHoursTarget: 6,
        availableDays: [2, 3, 4, 6, 0], // Tue, Wed, Thu, Sat, Sun (includes 3 consecutive weekdays)
        longRideDay: 6,
        includeFtpTest: true,
      },
      {
        workouts: BUILTIN_WORKOUTS,
        progressionLevels: DEFAULT_PROGRESSION_LEVELS,
        ftp: 260,
        startDate: '2026-07-06', // Monday
      }
    );

    assert.equal(plan.status, 'active');
    assert.ok(plan.totalWeeks >= 9 && plan.totalWeeks <= 11);
    assert.ok(plan.sessions.length >= 35);
    assert.equal(plan.sessions[0].focus, 'Test'); // Starting FTP test scheduled
    assert.ok(plan.phases.some((p) => p.name === 'Base'));
    assert.ok(plan.phases.some((p) => p.name === 'Build'));
    assert.ok(plan.phases.some((p) => p.name === 'Taper'));
    assert.ok(plan.sessions.some((s) => s.isRecoveryWeek));

    // Verify no >2 consecutive high-intensity calendar days anywhere in the plan
    let consecutiveHigh = 0;
    let prevDate = null;
    for (const s of plan.sessions) {
      const adjacent = prevDate && diffDaysYmd(prevDate, s.date) === 1;
      if (HIGH_INTENSITY_CATEGORIES.has(s.focus)) {
        consecutiveHigh = adjacent ? consecutiveHigh + 1 : 1;
      } else {
        consecutiveHigh = 0;
      }
      assert.ok(consecutiveHigh <= 2, `Found ${consecutiveHigh} consecutive high-intensity days ending ${s.date}`);
      prevDate = s.date;
    }
  });

  it('marks matching session completed and adapts upcoming hard workout when fatigue is high', () => {
    const plan = generateTrainingPlan(
      { discipline: 'general', weeks: 6, weeklyHoursTarget: 5, availableDays: [2, 4, 6, 0], longRideDay: 6 },
      { workouts: BUILTIN_WORKOUTS, progressionLevels: DEFAULT_PROGRESSION_LEVELS, ftp: 250, startDate: '2026-07-06' }
    );
    const first = plan.sessions[0];
    const { plan: adapted, matchedSession, adaptations } = adaptPlanAfterRide(plan, {
      ride: { id: 'ride-100', planSessionId: first.id, workoutId: first.workoutId, startedAt: Date.now(), rpe: 9 },
      rpe: 9,
      compliance: { scorePct: 60, status: 'struggled' },
      pmc: { current: { ctl: 40, atl: 68, tsb: -28 } },
      progressionLevels: DEFAULT_PROGRESSION_LEVELS,
      workouts: BUILTIN_WORKOUTS,
      ftp: 250,
      todayYmd: first.date,
    });

    assert.equal(matchedSession?.id, first.id);
    assert.equal(adapted.sessions[0].status, 'completed');
    assert.equal(adapted.sessions[0].completedRideId, 'ride-100');
    assert.ok(adaptations.length >= 1, 'Expected at least one fatigue adaptation in the next 7 days');
    const changed = adapted.sessions.find((s) => s.id === adaptations[0].sessionId);
    assert.equal(changed.status, 'adapted');
    assert.equal(changed.focus, 'Recovery');
  });

  it('supports on-demand single-session adaptations (shorter, easier, skip, restore)', () => {
    const plan = generateTrainingPlan(
      { discipline: 'tt', weeks: 4, weeklyHoursTarget: 6, availableDays: [2, 4, 6], longRideDay: 6 },
      { workouts: BUILTIN_WORKOUTS, ftp: 250, startDate: '2026-07-06' }
    );
    const target = plan.sessions[0];

    const { plan: pSkip, session: sSkip } = adaptSingleSession(plan, target.id, { mode: 'skip', workouts: BUILTIN_WORKOUTS });
    assert.equal(sSkip.status, 'skipped');

    const { plan: pRestore, session: sRestore } = adaptSingleSession(pSkip, target.id, { mode: 'restore', workouts: BUILTIN_WORKOUTS });
    assert.equal(sRestore.status, 'planned');

    const { session: sRec } = adaptSingleSession(pRestore, target.id, { mode: 'recovery', workouts: BUILTIN_WORKOUTS });
    assert.equal(sRec.focus, 'Recovery');
    assert.equal(sRec.status, 'adapted');
  });

  it('enforces strict physiological safety bounds in validateWorkoutBlocks', () => {
    // Rejects empty / too short
    assert.equal(validateWorkoutBlocks([]).valid, false);
    assert.equal(validateWorkoutBlocks([{ type: 'steady', duration: 60, power: 0.7 }]).valid, false);

    // Clamps absurd 300% FTP 20-min steady block down to safe 110% FTP max
    const res = validateWorkoutBlocks([
      { type: 'warmup', duration: 300, powerLow: 0.1, powerHigh: 0.7 },
      { type: 'steady', duration: 1200, power: 3.0, label: 'Impossible Block' },
      { type: 'cooldown', duration: 300, powerLow: 0.6, powerHigh: 0.4 },
    ]);
    assert.equal(res.valid, true);
    assert.equal(res.blocks[0].powerLow, 0.3);
    assert.equal(res.blocks[1].power, 1.1);
    assert.ok(res.warnings.length >= 2);
  });
});
