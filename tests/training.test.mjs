import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { BUILTIN_WORKOUTS } from '../js/workouts/library.js';
import {
  formatLocalYmd,
  addDaysYmd,
  diffDaysYmd,
  collectUnifiedRideHistory,
  computePmcSeries,
  computeAerobicDecoupling,
  computeRideCompliance,
  computeRideTotalsTable,
  computeVolumeTrendBuckets,
} from '../js/training/pmc.js';
import { normalizeStravaActivity } from '../js/integrations/strava.js';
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

    // Ramp tests naturally end at exhaustion + cooldown and must not be penalized as 'struggled'
    const rampWorkout = BUILTIN_WORKOUTS.find((w) => w.id === 'builtin-ramp-test');
    assert.ok(rampWorkout);
    const rampSamples = Array.from({ length: 1140 }, (_, t) => ({ t, p: 200, tgt: 200, hr: 165 }));
    const rampComp = computeRideCompliance(
      { durationSec: 1140, np: 200, tss: 25, samples: rampSamples },
      rampWorkout,
      250
    );
    assert.equal(rampComp.status, 'completed');
    assert.ok(rampComp.scorePct >= 90, `expected high ramp compliance, got ${rampComp.scorePct}`);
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

describe('Ride History Totals (Calendar vs Rolling), Strava #1 Enrichment & Volume Trends', () => {
  it('normalizes Strava cycling activities including total_elevation_gain and filters non-cycling sports', () => {
    const ride = normalizeStravaActivity({
      id: 4242,
      name: 'Morning Climb',
      sport_type: 'Ride',
      start_date: '2026-12-28T13:00:00Z',
      moving_time: 3600,
      distance: 32500,
      total_elevation_gain: 640.6,
      weighted_average_watts: 225,
      average_watts: 205,
      trainer: false,
    }, 250);
    assert.ok(ride);
    assert.equal(ride.source, 'strava');
    assert.equal(ride.elevationGainM, 641);
    assert.equal(ride.distanceMeters, 32500);
    assert.equal(ride.isIndoor, false);
    assert.ok(ride.tss > 70 && ride.tss < 90);

    const run = normalizeStravaActivity({
      id: 4243,
      sport_type: 'Run',
      start_date: '2026-12-28T15:00:00Z',
      moving_time: 1800,
      distance: 5000,
    }, 250);
    assert.equal(run, null);
  });

  it('keeps Strava #1 while enriching missing TSS/elevation from Intervals.icu without double counting', () => {
    const t0 = new Date(2026, 11, 29, 9, 0, 0).getTime();
    const unified = collectUnifiedRideHistory({
      localRides: [],
      externalActivities: [
        // Strava primary ride (no power meter -> tss 0)
        {
          source: 'strava',
          stravaActivityId: 's555',
          title: 'Gravel Loop',
          startedAt: t0,
          durationSec: 5400,
          distanceMeters: 42000,
          elevationGainM: 820,
          tss: 0,
          isIndoor: false,
        },
        // Same ride on Intervals.icu with HR-derived load
        {
          source: 'intervals',
          intervalsActivityId: 'i999',
          stravaActivityId: 's555',
          title: 'Gravel Loop',
          startedAt: t0 + 15000,
          durationSec: 5400,
          distanceMeters: 42000,
          elevationGainM: 810,
          tss: 112,
          isIndoor: false,
        },
      ],
    });
    assert.equal(unified.length, 1);
    assert.equal(unified[0].source, 'strava');
    assert.equal(unified[0].elevationGainM, 820);
    assert.equal(unified[0].tss, 112);
  });

  it('computes Calendar (This Week / This Month / YTD) and Rolling (7d / 30d / 365d) totals with indoor/outdoor filters', () => {
    // Reference date: Wednesday Dec 30, 2026
    const now = new Date(2026, 11, 30, 14, 0, 0);
    const localRides = [
      // This week (Tue Dec 29, 2026) - indoor
      { id: 'vf-1', startedAt: new Date(2026, 11, 29, 8, 0, 0).getTime(), durationSec: 3600, distanceMeters: 30000, elevationGainM: 300, tss: 75, simulated: false },
      // Simulated ride must be excluded
      { id: 'vf-sim', startedAt: new Date(2026, 11, 29, 12, 0, 0).getTime(), durationSec: 3600, distanceMeters: 30000, elevationGainM: 900, tss: 100, simulated: true },
    ];
    const externalActivities = [
      // Last week (Tue Dec 22, 2026) - outdoor
      { source: 'strava', stravaActivityId: 's-1', startedAt: new Date(2026, 11, 22, 9, 0, 0).getTime(), durationSec: 7200, distanceMeters: 60000, elevationGainM: 900, tss: 130, isIndoor: false },
      // Earlier this year (May 10, 2026) - outdoor
      { source: 'strava', stravaActivityId: 's-2', startedAt: new Date(2026, 4, 10, 9, 0, 0).getTime(), durationSec: 10800, distanceMeters: 95000, elevationGainM: 1500, tss: 210, isIndoor: false },
      // Prior year YTD (May 10, 2025) - outdoor
      { source: 'intervals', intervalsActivityId: 'i-1', startedAt: new Date(2025, 4, 10, 9, 0, 0).getTime(), durationSec: 5400, distanceMeters: 50000, elevationGainM: 600, tss: 105, isIndoor: false },
    ];

    const cal = computeRideTotalsTable({ localRides, externalActivities, mode: 'calendar', filter: 'all', now });
    assert.equal(cal.mode, 'calendar');
    assert.equal(cal.rows.length, 3);
    // This Week: only vf-1 (Dec 29)
    assert.equal(cal.rows[0].rides, 1);
    assert.equal(cal.rows[0].durationSec, 3600);
    assert.equal(cal.rows[0].elevationGainM, 300);
    assert.equal(cal.rows[0].prev.rides, 1); // Last week: s-1 (Dec 22)
    assert.equal(cal.rows[0].deltas.durationPct, -50);
    // This Month (Dec 2026): vf-1 + s-1
    assert.equal(cal.rows[1].rides, 2);
    assert.equal(cal.rows[1].distanceMeters, 90000);
    assert.equal(cal.rows[1].elevationGainM, 1200);
    // This Year (2026 YTD): vf-1 + s-1 + s-2
    assert.equal(cal.rows[2].rides, 3);
    assert.equal(cal.rows[2].distanceMeters, 185000);
    assert.equal(cal.rows[2].elevationGainM, 2700);
    assert.equal(cal.rows[2].prev.rides, 1); // 2025 YTD: i-1
    assert.equal(cal.rows[2].deltas.distancePct, 270);

    // Rolling mode: Last 7d (Dec 24..30) = vf-1, Last 30d = vf-1 + s-1, Last 365d = vf-1 + s-1 + s-2
    const roll = computeRideTotalsTable({ localRides, externalActivities, mode: 'rolling', filter: 'all', now });
    assert.equal(roll.mode, 'rolling');
    assert.equal(roll.rows[0].label, 'Last 7 Days');
    assert.equal(roll.rows[0].rides, 1);
    assert.equal(roll.rows[1].rides, 2);
    assert.equal(roll.rows[2].rides, 3);

    // Outdoor-only filter excludes local VeloForge indoor ride
    const outdoor = computeRideTotalsTable({ localRides, externalActivities, mode: 'calendar', filter: 'outdoor', now });
    assert.equal(outdoor.rows[0].rides, 0);
    assert.equal(outdoor.rows[1].rides, 1);
    assert.equal(outdoor.rows[2].rides, 2);
  });

  it('computes 12-week and 12-month volume trend buckets accurately', () => {
    const now = new Date(2026, 11, 30, 14, 0, 0);
    const externalActivities = [
      { source: 'strava', stravaActivityId: 'a1', startedAt: new Date(2026, 11, 29, 9, 0, 0).getTime(), durationSec: 3600, distanceMeters: 32000, elevationGainM: 450, tss: 70, isIndoor: false },
      { source: 'strava', stravaActivityId: 'a2', startedAt: new Date(2026, 10, 15, 9, 0, 0).getTime(), durationSec: 5400, distanceMeters: 50000, elevationGainM: 800, tss: 110, isIndoor: false },
    ];
    const weekly = computeVolumeTrendBuckets({ externalActivities, bucket: 'weekly', count: 12, now });
    assert.equal(weekly.length, 12);
    assert.equal(weekly[11].elevationGainM, 450);

    const monthly = computeVolumeTrendBuckets({ externalActivities, bucket: 'monthly', count: 12, now });
    assert.equal(monthly.length, 12);
    assert.equal(monthly[11].distanceMeters, 32000); // Dec 2026
    assert.equal(monthly[10].distanceMeters, 50000); // Nov 2026
  });
});
