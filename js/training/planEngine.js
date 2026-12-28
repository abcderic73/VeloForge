// ============================================================================
// Deterministic Adaptive Training Plan Engine & Workout Safety Validator
// Generates periodized Base -> Build -> Specialty -> Taper plans using
// VeloForge's 100-workout library, adapts automatically after rides, and
// validates any future AI-generated workout blocks against strict safety bounds.
// ============================================================================

import { formatLocalYmd, addDaysYmd, diffDaysYmd } from './pmc.js';
import {
  DEFAULT_PROGRESSION_LEVELS,
  clampLevel,
  normalizeProgressionLevels,
  findBestWorkout,
  getWorkoutSummaryFast,
} from './progression.js';

export const PLAN_DISCIPLINES = [
  {
    id: 'general',
    name: 'All-Around Fitness',
    icon: '⚡',
    desc: 'Balanced aerobic endurance, sweet spot, threshold, and VO2 Max progression.',
    buildFocus: ['Sweet Spot', 'Threshold', 'VO2 Max'],
    specialtyFocus: ['Threshold', 'Sweet Spot', 'VO2 Max'],
  },
  {
    id: 'gran-fondo',
    name: 'Gran Fondo / Century',
    icon: '🏔️',
    desc: 'Deep aerobic stamina, tempo durability, and sustained sweet spot pacing.',
    buildFocus: ['Sweet Spot', 'Tempo', 'Threshold'],
    specialtyFocus: ['Sweet Spot', 'Endurance', 'Tempo'],
  },
  {
    id: 'climbing',
    name: 'Climbing / Mountain Event',
    icon: '⛰️',
    desc: 'High W/kg threshold power, over-unders, and sustained climbing repeatability.',
    buildFocus: ['Threshold', 'Sweet Spot', 'VO2 Max'],
    specialtyFocus: ['Threshold', 'VO2 Max', 'Sweet Spot'],
  },
  {
    id: 'crit',
    name: 'Criterium / Road Race',
    icon: '🏁',
    desc: 'Sharp VO2 Max surges, anaerobic repeatability, and sprint finishes.',
    buildFocus: ['VO2 Max', 'Threshold', 'Anaerobic'],
    specialtyFocus: ['Anaerobic', 'VO2 Max', 'Sprint'],
  },
  {
    id: 'tt',
    name: 'Time Trial / Sustained Power',
    icon: '⏱️',
    desc: 'Long threshold intervals and aero sweet spot blocks to push FTP higher.',
    buildFocus: ['Threshold', 'Sweet Spot', 'Tempo'],
    specialtyFocus: ['Threshold', 'Sweet Spot', 'Threshold'],
  },
  {
    id: 'gravel',
    name: 'Gravel / Endurance Racing',
    icon: '🌲',
    desc: 'Long aerobic base combined with punchy surges and variable tempo grit.',
    buildFocus: ['Sweet Spot', 'Tempo', 'VO2 Max'],
    specialtyFocus: ['Tempo', 'Sweet Spot', 'Anaerobic'],
  },
];

export const HIGH_INTENSITY_CATEGORIES = new Set(['Threshold', 'VO2 Max', 'Anaerobic', 'Sprint']);
export const MODERATE_INTENSITY_CATEGORIES = new Set(['Sweet Spot', 'Tempo']);

export const DAY_NAMES_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function getDisciplineMeta(id) {
  return PLAN_DISCIPLINES.find((d) => d.id === id) || PLAN_DISCIPLINES[0];
}

/**
 * Determine the Monday of the week containing ymd (or start directly on ymd).
 */
function getWeekStartMonday(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 12, 0, 0, 0);
  const dow = dt.getDay(); // 0=Sun..6=Sat
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  return addDaysYmd(ymd, diffToMon);
}

function getDayOfWeek(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0).getDay();
}

/**
 * Build phase breakdown across N weeks (Base -> Build -> Specialty -> optional Taper).
 */
export function buildPhaseSchedule(totalWeeks, hasEventDate = false) {
  const weeks = Math.max(4, Math.min(24, Math.trunc(totalWeeks || 8)));
  const taperWeeks = hasEventDate && weeks >= 6 ? 1 : 0;
  const activeWeeks = weeks - taperWeeks;

  let baseWeeks, buildWeeks, specWeeks;
  if (activeWeeks <= 5) {
    baseWeeks = Math.max(2, Math.floor(activeWeeks * 0.5));
    buildWeeks = activeWeeks - baseWeeks;
    specWeeks = 0;
  } else {
    baseWeeks = Math.max(2, Math.round(activeWeeks * 0.42));
    buildWeeks = Math.max(2, Math.round(activeWeeks * 0.36));
    specWeeks = Math.max(0, activeWeeks - baseWeeks - buildWeeks);
  }

  const out = [];
  let cursor = 1;
  const pushPhase = (name, count) => {
    if (count <= 0) return;
    out.push({ name, startWeek: cursor, endWeek: cursor + count - 1, weeks: count });
    cursor += count;
  };
  pushPhase('Base', baseWeeks);
  pushPhase('Build', buildWeeks);
  pushPhase('Specialty', specWeeks);
  pushPhase('Taper', taperWeeks);
  return out;
}

/**
 * Generate a complete, periodized multi-week training plan using VeloForge's
 * structured workout library, respecting available days, long ride day,
 * recovery weeks, and consecutive hard-day spacing.
 */
export function generateTrainingPlan(goalInput = {}, {
  workouts = [],
  progressionLevels = DEFAULT_PROGRESSION_LEVELS,
  pmc = null,
  ftp = 250,
  startDate = formatLocalYmd(new Date()),
} = {}) {
  const discipline = getDisciplineMeta(goalInput.discipline);
  const startYmd = typeof startDate === 'string' ? startDate : formatLocalYmd(startDate);
  const eventDate = goalInput.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(goalInput.eventDate)
    ? goalInput.eventDate
    : null;

  let totalWeeks = Number(goalInput.weeks || 8);
  if (eventDate) {
    const daysUntil = diffDaysYmd(startYmd, eventDate);
    totalWeeks = Math.max(4, Math.min(24, Math.ceil(Math.max(28, daysUntil) / 7)));
  } else {
    totalWeeks = Math.max(4, Math.min(16, Math.trunc(totalWeeks || 8)));
  }

  const weeklyHoursTarget = Math.max(2, Math.min(16, Number(goalInput.weeklyHoursTarget || 5)));
  let availableDays = Array.isArray(goalInput.availableDays)
    ? Array.from(new Set(goalInput.availableDays.map(Number).filter((d) => d >= 0 && d <= 6)))
    : [2, 4, 6, 0]; // Tue, Thu, Sat, Sun default
  if (availableDays.length < 2) availableDays = [2, 4, 6];

  const longRideDay = availableDays.includes(Number(goalInput.longRideDay))
    ? Number(goalInput.longRideDay)
    : (availableDays.includes(6) ? 6 : availableDays.includes(0) ? 0 : availableDays[availableDays.length - 1]);

  const includeFtpTest = Boolean(goalInput.includeFtpTest);
  const levels = normalizeProgressionLevels(progressionLevels);
  const baseCtl = Math.max(15, Number(pmc?.current?.ctl || 30));

  const phaseDefs = buildPhaseSchedule(totalWeeks, Boolean(eventDate));
  const week0Monday = getWeekStartMonday(startYmd);

  const phases = phaseDefs.map((p) => ({
    name: p.name,
    startWeek: p.startWeek,
    endWeek: p.endWeek,
    startDate: addDaysYmd(week0Monday, (p.startWeek - 1) * 7),
    endDate: addDaysYmd(week0Monday, p.endWeek * 7 - 1),
  }));

  const phaseForWeek = (wNum) =>
    phases.find((p) => wNum >= p.startWeek && wNum <= p.endWeek)?.name || 'Base';

  const sessions = [];
  const recentlyUsed = [];
  const trackUsed = (id) => {
    if (!id) return;
    recentlyUsed.push(id);
    if (recentlyUsed.length > 8) recentlyUsed.shift();
  };

  // Pick a Ramp Test workout if requested
  const ftpTestWorkout = workouts.find((w) => w.id === 'builtin-test-ramp')
    || workouts.find((w) => w.category === 'Test')
    || null;

  // Keep track of per-category progressive target levels over the plan
  const workingLevels = { ...levels };

  // Order weekdays Mon..Sun (1,2,3,4,5,6,0) so sessions read chronologically each week
  const weekDayOrder = [1, 2, 3, 4, 5, 6, 0];

  for (let wIdx = 0; wIdx < totalWeeks; wIdx++) {
    const weekNum = wIdx + 1;
    const phase = phaseForWeek(weekNum);
    const isTaper = phase === 'Taper';
    // Every 4th week is a deload/recovery week (except final taper week or 4-week short sprint)
    const isRecoveryWeek = !isTaper && totalWeeks >= 5 && (weekNum % 4 === 0);

    const weekMon = addDaysYmd(week0Monday, wIdx * 7);
    const weekDays = [];
    for (let dOffset = 0; dOffset < 7; dOffset++) {
      const date = addDaysYmd(weekMon, dOffset);
      const dow = getDayOfWeek(date);
      if (date < startYmd) continue;
      if (eventDate && date > eventDate) continue;
      if (availableDays.includes(dow)) {
        weekDays.push({ date, dow });
      }
    }
    if (weekDays.length === 0) continue;

    // Distribute weekly hours across available days (long ride gets ~35-42% of weekly volume)
    const volumeScale = isTaper ? 0.58 : isRecoveryWeek ? 0.65 : Math.min(1.12, 0.88 + (wIdx / Math.max(1, totalWeeks - 1)) * 0.22);
    const weekTotalSec = Math.round(weeklyHoursTarget * 3600 * volumeScale);
    const hasLongDay = weekDays.some((d) => d.dow === longRideDay) && weekDays.length >= 2;
    const longShare = hasLongDay ? (weekDays.length >= 4 ? 0.34 : 0.42) : 1 / weekDays.length;
    const otherCount = Math.max(1, weekDays.length - (hasLongDay ? 1 : 0));
    const longSec = Math.max(2400, Math.min(10800, Math.round(weekTotalSec * longShare)));
    const normalSec = Math.max(1800, Math.min(5400, Math.round((weekTotalSec * (1 - (hasLongDay ? longShare : 0))) / otherCount)));

    // Choose focus sequence for the week's key workouts (max 2-3 quality days depending on frequency)
    const maxKeyDays = isTaper ? 1 : isRecoveryWeek ? 0 : (weekDays.length >= 5 ? 3 : weekDays.length >= 3 ? 2 : 1);
    const keyFocusPool = phase === 'Base'
      ? ['Sweet Spot', 'Tempo', 'Endurance']
      : phase === 'Build'
        ? discipline.buildFocus
        : phase === 'Specialty'
          ? discipline.specialtyFocus
          : ['Threshold', 'VO2 Max'];

    // Assign each day in the week a focus while preventing >2 consecutive high-intensity days
    let keyAssigned = 0;
    let consecutiveHard = 0;
    let prevDate = sessions.length > 0 ? sessions[sessions.length - 1].date : null;
    let prevWasHard = sessions.length > 0 && HIGH_INTENSITY_CATEGORIES.has(sessions[sessions.length - 1].focus);

    for (let i = 0; i < weekDays.length; i++) {
      const { date, dow } = weekDays[i];
      const isLongDay = hasLongDay && dow === longRideDay;
      const isAdjacentToPrev = prevDate ? diffDaysYmd(prevDate, date) === 1 : false;
      if (!isAdjacentToPrev) {
        consecutiveHard = 0;
      } else if (prevWasHard && consecutiveHard === 0) {
        consecutiveHard = 1;
      }

      // Optional starting FTP Ramp Test on Day 1 of Week 1
      if (includeFtpTest && wIdx === 0 && i === 0 && ftpTestWorkout) {
        const stats = getWorkoutSummaryFast(ftpTestWorkout, ftp);
        sessions.push({
          id: `sess-${date}`,
          date,
          week: weekNum,
          phase,
          isRecoveryWeek,
          focus: 'Test',
          targetLevel: 0,
          workoutId: ftpTestWorkout.id,
          workoutName: ftpTestWorkout.name,
          targetDurationSec: stats.duration,
          targetTss: stats.tss,
          targetIf: Number((stats.ifactor || 0).toFixed(2)),
          status: 'planned',
          completedRideId: null,
          rationale: 'Baseline FTP test to calibrate your training zones and ERG targets for the plan.',
          adaptationReason: null,
        });
        prevDate = date;
        prevWasHard = true;
        consecutiveHard = 1;
        keyAssigned++;
        continue;
      }

      let focus = 'Endurance';
      let targetDur = isLongDay ? longSec : normalSec;
      let rationale = '';

      if (isRecoveryWeek) {
        if (i === 0 || (i === weekDays.length - 1 && weekDays.length >= 4)) {
          focus = 'Recovery';
          targetDur = Math.min(2700, normalSec);
          rationale = 'Recovery week flush — spin light to absorb training load and shed fatigue.';
        } else {
          focus = 'Endurance';
          targetDur = Math.min(isLongDay ? Math.round(longSec * 0.85) : normalSec, 5400);
          rationale = 'Recovery week aerobic spin — keep power comfortably in Zone 2.';
        }
      } else if (isTaper) {
        if (keyAssigned === 0 && !isLongDay) {
          focus = keyFocusPool[0] || 'Threshold';
          targetDur = Math.min(2700, normalSec);
          rationale = 'Taper opener — brief sharp efforts to keep legs responsive without adding fatigue.';
          keyAssigned++;
        } else {
          focus = i === weekDays.length - 1 ? 'Recovery' : 'Endurance';
          targetDur = Math.min(2700, normalSec);
          rationale = 'Taper freshness spin — arrive at event day rested and sharp.';
        }
      } else if (isLongDay) {
        // Long ride day: Endurance or Tempo/Sweet Spot for Gran Fondo/Gravel in Build
        if (phase === 'Build' && (discipline.id === 'gran-fondo' || discipline.id === 'gravel') && consecutiveHard === 0) {
          focus = weekNum % 2 === 0 ? 'Endurance' : 'Tempo';
          rationale = `Long ${focus.toLowerCase()} ride to build deep race-specific durability.`;
        } else {
          focus = 'Endurance';
          rationale = 'Weekly long aerobic endurance ride — builds mitochondrial density and fat oxidation.';
        }
      } else if (keyAssigned < maxKeyDays && consecutiveHard < 1) {
        // Key quality session!
        focus = keyFocusPool[(keyAssigned + wIdx) % keyFocusPool.length];
        rationale = buildSessionRationale(phase, focus, discipline.name);
        keyAssigned++;
      } else if (keyAssigned < maxKeyDays && consecutiveHard === 1 && !HIGH_INTENSITY_CATEGORIES.has(keyFocusPool[keyAssigned % keyFocusPool.length])) {
        focus = keyFocusPool[keyAssigned % keyFocusPool.length];
        rationale = buildSessionRationale(phase, focus, discipline.name);
        keyAssigned++;
      } else {
        focus = (consecutiveHard >= 1 && weekDays.length >= 4) ? 'Recovery' : 'Endurance';
        if (focus === 'Recovery') targetDur = Math.min(2400, normalSec);
        rationale = focus === 'Recovery'
          ? 'Active recovery between hard sessions to maximize adaptation.'
          : 'Aerobic base volume to support higher-intensity work later this week.';
      }

      // Compute progressive target level for this session
      let targetLevel = focus === 'Recovery' ? 1.8 : (workingLevels[focus] ?? 3.0);
      if (isRecoveryWeek && focus !== 'Recovery') {
        targetLevel = clampLevel(Math.max(2.0, targetLevel - 0.8));
      } else if (isTaper && focus !== 'Recovery') {
        targetLevel = clampLevel(Math.max(2.2, targetLevel - 0.6));
      }

      const { match } = findBestWorkout({
        workouts,
        category: focus,
        targetLevel,
        targetDurationSec: targetDur,
        maxDurationSec: Math.round(targetDur * 1.25),
        ftp,
        excludeIds: recentlyUsed,
      });

      const chosen = match?.workout || null;
      const stats = match?.stats || { duration: targetDur, tss: Math.round((targetDur / 3600) * 55), ifactor: 0.72 };
      const chosenLevel = match?.level ?? targetLevel;

      if (chosen) trackUsed(chosen.id);

      // Gentle weekly progression in planned working levels during non-recovery/taper weeks
      if (!isRecoveryWeek && !isTaper && focus in workingLevels) {
        workingLevels[focus] = clampLevel(workingLevels[focus] + 0.25);
      }

      sessions.push({
        id: `sess-${date}`,
        date,
        week: weekNum,
        phase,
        isRecoveryWeek,
        focus,
        targetLevel: chosenLevel,
        workoutId: chosen?.id || null,
        workoutName: chosen?.name || `${focus} Session`,
        targetDurationSec: stats.duration || targetDur,
        targetTss: stats.tss || 0,
        targetIf: Number((stats.ifactor || 0).toFixed(2)),
        status: 'planned',
        completedRideId: null,
        rationale,
        adaptationReason: null,
      });

      const isHard = HIGH_INTENSITY_CATEGORIES.has(focus);
      consecutiveHard = isHard ? consecutiveHard + 1 : 0;
      prevDate = date;
      prevWasHard = isHard;
    }
  }

  const eventLabel = (goalInput.eventName || '').trim();
  const planName = eventLabel
    ? `${eventLabel} (${totalWeeks}w ${discipline.name})`
    : `${totalWeeks}-Week ${discipline.name} Plan`;

  const now = Date.now();
  return {
    id: `plan-${now}`,
    name: planName,
    status: 'active',
    createdBy: 'local',
    startDate: startYmd,
    endDate: eventDate || addDaysYmd(week0Monday, totalWeeks * 7 - 1),
    totalWeeks,
    startingCtl: baseCtl,
    goal: {
      discipline: discipline.id,
      eventName: eventLabel,
      eventDate,
      weeklyHoursTarget,
      availableDays: weekDayOrder.filter((d) => availableDays.includes(d)),
      longRideDay,
      includeFtpTest,
      notes: (goalInput.notes || '').trim(),
    },
    phases,
    sessions,
    createdAt: now,
    updatedAt: now,
  };
}

function buildSessionRationale(phase, focus, disciplineName) {
  switch (focus) {
    case 'Sweet Spot':
      return `${phase} phase — high aerobic stimulus per hour to build muscular endurance for ${disciplineName}.`;
    case 'Tempo':
      return `${phase} phase — sustained Zone 3 effort to strengthen aerobic durability and fatigue resistance.`;
    case 'Threshold':
      return `${phase} phase — pushes sustainable FTP power and lactate clearance.`;
    case 'VO2 Max':
      return `${phase} phase — raises aerobic ceiling (VO2 Max) and high-end climbing/attack power.`;
    case 'Anaerobic':
      return `${phase} phase — builds surge repeatability and tolerance above threshold.`;
    case 'Sprint':
      return `${phase} phase — sharpens neuromuscular snap and peak sprint power.`;
    default:
      return `${phase} phase — aerobic endurance foundation.`;
  }
}

/**
 * Adapt an active plan automatically after a rider saves a ride.
 * - Links & marks matching planned session as completed.
 * - Adjusts upcoming 7 days of sessions based on fatigue (TSB), RPE (1–10), and compliance.
 */
export function adaptPlanAfterRide(plan, {
  ride,
  workout = null,
  rpe = null,
  compliance = null,
  pmc = null,
  progressionLevels = DEFAULT_PROGRESSION_LEVELS,
  workouts = [],
  ftp = 250,
  todayYmd = null,
} = {}) {
  if (!plan || plan.status !== 'active' || !Array.isArray(plan.sessions)) {
    return { plan, matchedSession: null, adaptations: [] };
  }

  const rideDateYmd = todayYmd || formatLocalYmd(new Date(ride?.startedAt || Date.now()));
  const nextSessions = plan.sessions.map((s) => ({ ...s }));
  const adaptations = [];

  // 1. Match completed ride to a planned session (explicit ID first, else same-day planned session)
  let matchedIdx = -1;
  if (ride?.planSessionId) {
    matchedIdx = nextSessions.findIndex((s) => s.id === ride.planSessionId);
  }
  if (matchedIdx === -1) {
    matchedIdx = nextSessions.findIndex(
      (s) => s.date === rideDateYmd && s.status !== 'completed' && (!ride?.workoutId || s.workoutId === ride.workoutId)
    );
  }
  if (matchedIdx === -1) {
    matchedIdx = nextSessions.findIndex((s) => s.date === rideDateYmd && s.status === 'planned');
  }

  let matchedSession = null;
  if (matchedIdx >= 0) {
    nextSessions[matchedIdx] = {
      ...nextSessions[matchedIdx],
      status: 'completed',
      completedRideId: ride?.id || null,
      completedAt: ride?.startedAt || Date.now(),
      completedRpe: rpe ?? ride?.rpe ?? null,
    };
    matchedSession = nextSessions[matchedIdx];
  }

  // 2. Determine whether upcoming 7-day sessions should be softened or progressed
  const tsb = Number(pmc?.current?.tsb ?? 0);
  const effRpe = Number.isFinite(Number(rpe)) ? Number(rpe) : Number(ride?.rpe || 0);
  const struggled = compliance?.status === 'struggled' || (effRpe >= 9 && (compliance?.scorePct ?? 100) < 85);
  const highFatigue = tsb <= -22 || (tsb <= -16 && effRpe >= 8);
  const strongPerformance = !highFatigue && !struggled && effRpe > 0 && effRpe <= 5 && (compliance?.scorePct ?? 90) >= 88;

  const horizonEnd = addDaysYmd(rideDateYmd, 7);
  const recentIds = new Set(nextSessions.filter((s) => s.status === 'completed').slice(-5).map((s) => s.workoutId).filter(Boolean));
  if (workout?.id) recentIds.add(workout.id);

  if (highFatigue || struggled) {
    // Soften the very next upcoming hard or moderate session in the next 7 days
    const targetIdx = nextSessions.findIndex(
      (s) => s.date > rideDateYmd && s.date <= horizonEnd && (s.status === 'planned' || s.status === 'adapted')
        && (HIGH_INTENSITY_CATEGORIES.has(s.focus) || MODERATE_INTENSITY_CATEGORIES.has(s.focus))
    );

    if (targetIdx >= 0) {
      const s = nextSessions[targetIdx];
      const deepFatigue = tsb <= -26;
      const newFocus = deepFatigue ? 'Recovery' : (HIGH_INTENSITY_CATEGORIES.has(s.focus) && struggled ? 'Endurance' : s.focus);
      const newTargetLevel = newFocus === 'Recovery'
        ? 1.8
        : clampLevel(Math.max(2.0, (progressionLevels[newFocus] ?? s.targetLevel ?? 3.0) - 0.6));

      const { match } = findBestWorkout({
        workouts,
        category: newFocus,
        targetLevel: newTargetLevel,
        targetDurationSec: deepFatigue ? Math.min(2400, s.targetDurationSec) : Math.round(s.targetDurationSec * 0.9),
        ftp,
        excludeIds: recentIds,
      });

      if (match?.workout && match.workout.id !== s.workoutId) {
        const reason = deepFatigue
          ? `Fatigue is high (TSB ${tsb.toFixed(0)}) — swapped to an easy recovery spin to prevent overtraining.`
          : struggled
            ? `Recent ride felt tough (RPE ${effRpe || '—'}/10) — eased intensity to keep consistency high.`
            : `Elevated fatigue (TSB ${tsb.toFixed(0)}) — stepped down workout difficulty slightly.`;

        adaptations.push({
          sessionId: s.id,
          date: s.date,
          oldWorkoutName: s.workoutName,
          newWorkoutName: match.workout.name,
          reason,
        });

        nextSessions[targetIdx] = {
          ...s,
          focus: newFocus,
          targetLevel: match.level,
          workoutId: match.workout.id,
          workoutName: match.workout.name,
          targetDurationSec: match.stats.duration,
          targetTss: match.stats.tss,
          targetIf: Number((match.stats.ifactor || 0).toFixed(2)),
          status: 'adapted',
          adaptationReason: reason,
        };
      }
    }
  } else if (strongPerformance && matchedSession?.focus && matchedSession.focus in progressionLevels) {
    // Progress the next upcoming session in the same focus up to the rider's new Progression Level
    const focus = matchedSession.focus;
    const newLevel = clampLevel(progressionLevels[focus]);
    const targetIdx = nextSessions.findIndex(
      (s) => s.date > rideDateYmd && s.date <= addDaysYmd(rideDateYmd, 14)
        && (s.status === 'planned' || s.status === 'adapted')
        && !s.isRecoveryWeek
        && s.focus === focus
        && s.targetLevel < newLevel - 0.25
    );

    if (targetIdx >= 0) {
      const s = nextSessions[targetIdx];
      const { match } = findBestWorkout({
        workouts,
        category: focus,
        targetLevel: newLevel,
        targetDurationSec: s.targetDurationSec,
        maxDurationSec: Math.round(s.targetDurationSec * 1.15),
        ftp,
        excludeIds: recentIds,
      });

      if (match?.workout && match.workout.id !== s.workoutId && match.level > s.targetLevel) {
        const reason = `Strong performance (RPE ${effRpe}/10) raised ${focus} level to ${newLevel.toFixed(1)} — upgraded next session.`;
        adaptations.push({
          sessionId: s.id,
          date: s.date,
          oldWorkoutName: s.workoutName,
          newWorkoutName: match.workout.name,
          reason,
        });

        nextSessions[targetIdx] = {
          ...s,
          targetLevel: match.level,
          workoutId: match.workout.id,
          workoutName: match.workout.name,
          targetDurationSec: match.stats.duration,
          targetTss: match.stats.tss,
          targetIf: Number((match.stats.ifactor || 0).toFixed(2)),
          status: 'adapted',
          adaptationReason: reason,
        };
      }
    }
  }

  const updatedPlan = {
    ...plan,
    sessions: nextSessions,
    updatedAt: Date.now(),
  };

  return { plan: updatedPlan, matchedSession, adaptations };
}

/**
 * On-demand single-session adaptation from the Plan UI
 * (e.g., Easier, Harder, Short on Time, Swap to Recovery, Pick Alternate, Skip).
 */
export function adaptSingleSession(plan, sessionId, {
  mode = 'easier', // 'easier' | 'harder' | 'shorter' | 'recovery' | 'skip' | 'restore' | 'swap'
  maxDurationSec = 2400,
  swapWorkout = null,
  workouts = [],
  ftp = 250,
} = {}) {
  if (!plan || !Array.isArray(plan.sessions)) return { plan, session: null };
  const idx = plan.sessions.findIndex((s) => s.id === sessionId);
  if (idx === -1) return { plan, session: null };

  const orig = plan.sessions[idx];
  let updated = { ...orig };

  if (mode === 'skip') {
    updated.status = 'skipped';
    updated.adaptationReason = 'Marked skipped by athlete.';
  } else if (mode === 'restore') {
    updated.status = 'planned';
    updated.adaptationReason = null;
  } else if (mode === 'swap' && swapWorkout) {
    const stats = getWorkoutSummaryFast(swapWorkout, ftp);
    updated = {
      ...orig,
      focus: swapWorkout.category || orig.focus,
      targetLevel: Number(swapWorkout.level || orig.targetLevel || 3.0),
      workoutId: swapWorkout.id,
      workoutName: swapWorkout.name,
      targetDurationSec: stats.duration,
      targetTss: stats.tss,
      targetIf: Number((stats.ifactor || 0).toFixed(2)),
      status: 'adapted',
      adaptationReason: 'Swapped workout manually.',
    };
  } else {
    const exclude = new Set(orig.workoutId ? [orig.workoutId] : []);
    let focus = orig.focus;
    let targetLevel = orig.targetLevel || 3.0;
    let targetDurationSec = orig.targetDurationSec || 3600;
    let capDur = null;
    let reason = '';

    if (mode === 'recovery') {
      focus = 'Recovery';
      targetLevel = 1.8;
      targetDurationSec = Math.min(2400, targetDurationSec);
      capDur = 2700;
      reason = 'Swapped to an easy recovery spin.';
    } else if (mode === 'easier') {
      targetLevel = clampLevel(Math.max(1.5, targetLevel - 0.9));
      reason = 'Dialed back intensity for fresher legs.';
    } else if (mode === 'harder') {
      targetLevel = clampLevel(Math.min(9.5, targetLevel + 0.9));
      reason = 'Stepped up difficulty for extra stimulus.';
    } else if (mode === 'shorter') {
      targetDurationSec = Math.max(1200, Number(maxDurationSec || 2400));
      capDur = targetDurationSec + 300;
      reason = `Adjusted to fit ~${Math.round(targetDurationSec / 60)} min schedule.`;
    }

    const { match } = findBestWorkout({
      workouts,
      category: focus,
      targetLevel,
      targetDurationSec,
      maxDurationSec: capDur,
      ftp,
      excludeIds: exclude,
    });

    if (match?.workout) {
      updated = {
        ...orig,
        focus,
        targetLevel: match.level,
        workoutId: match.workout.id,
        workoutName: match.workout.name,
        targetDurationSec: match.stats.duration,
        targetTss: match.stats.tss,
        targetIf: Number((match.stats.ifactor || 0).toFixed(2)),
        status: 'adapted',
        adaptationReason: reason,
      };
    }
  }

  const nextSessions = plan.sessions.map((s, i) => (i === idx ? updated : s));
  return {
    plan: { ...plan, sessions: nextSessions, updatedAt: Date.now() },
    session: updated,
  };
}

/**
 * Strict deterministic safety validator for workout blocks (used both locally
 * and as the Layer A guardrail for Phase 3 AI-generated workouts).
 * Clamps or rejects unsafe wattage targets, extreme durations, or malformed blocks.
 */
export function validateWorkoutBlocks(blocks) {
  const errors = [];
  const warnings = [];
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return { valid: false, blocks: [], errors: ['Workout must contain at least one block.'], warnings };
  }

  const clampPct = (v, min = 0.30, max = 2.00) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0.55;
    if (n < min) {
      warnings.push(`Clamped power ${Math.round(n * 100)}% up to ${Math.round(min * 100)}% FTP.`);
      return min;
    }
    if (n > max) {
      warnings.push(`Clamped power ${Math.round(n * 100)}% down to ${Math.round(max * 100)}% FTP.`);
      return max;
    }
    return Number(n.toFixed(2));
  };

  const sanitized = [];
  let totalSec = 0;

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || typeof b !== 'object') {
      errors.push(`Block #${i + 1} is malformed.`);
      continue;
    }
    const type = String(b.type || 'steady').toLowerCase();

    if (type === 'intervals') {
      const repeat = Math.max(1, Math.min(30, Math.round(Number(b.repeat || 1))));
      const onDuration = Math.max(5, Math.min(3600, Math.round(Number(b.onDuration || 60))));
      const offDuration = Math.max(5, Math.min(1800, Math.round(Number(b.offDuration || 60))));
      const maxOn = onDuration > 600 ? 1.10 : onDuration > 180 ? 1.30 : 2.00;
      const onPower = clampPct(b.onPower ?? 1.0, 0.40, maxOn);
      const offPower = clampPct(b.offPower ?? 0.50, 0.30, 0.90);
      totalSec += repeat * (onDuration + offDuration);
      sanitized.push({
        type: 'intervals',
        repeat,
        onDuration,
        onPower,
        offDuration,
        offPower,
        label: String(b.label || 'Intervals').slice(0, 60),
        message: String(b.message || '').slice(0, 180),
      });
    } else if (type === 'warmup' || type === 'cooldown' || type === 'ramp') {
      const duration = Math.max(30, Math.min(3600, Math.round(Number(b.duration || 300))));
      const powerLow = clampPct(b.powerLow ?? (type === 'cooldown' ? 0.65 : 0.45), 0.30, 1.35);
      const powerHigh = clampPct(b.powerHigh ?? (type === 'cooldown' ? 0.40 : 0.75), 0.30, 1.35);
      totalSec += duration;
      sanitized.push({
        type,
        duration,
        powerLow,
        powerHigh,
        label: String(b.label || (type === 'cooldown' ? 'Cooldown' : type === 'warmup' ? 'Warmup' : 'Ramp')).slice(0, 60),
        message: String(b.message || '').slice(0, 180),
      });
    } else if (type === 'freeride') {
      const duration = Math.max(30, Math.min(7200, Math.round(Number(b.duration || 300))));
      totalSec += duration;
      sanitized.push({
        type: 'freeride',
        duration,
        power: clampPct(b.power ?? 0.65, 0.30, 1.05),
        label: String(b.label || 'Free Ride').slice(0, 60),
        message: String(b.message || '').slice(0, 180),
      });
    } else {
      const duration = Math.max(10, Math.min(7200, Math.round(Number(b.duration || 300))));
      // Guardrail: sustained steady blocks > 10 min cannot exceed 110% FTP
      const maxSteady = duration > 600 ? 1.10 : duration > 180 ? 1.30 : 2.00;
      const power = clampPct(b.power ?? 0.65, 0.30, maxSteady);
      totalSec += duration;
      sanitized.push({
        type: 'steady',
        duration,
        power,
        label: String(b.label || 'Steady').slice(0, 60),
        message: String(b.message || '').slice(0, 180),
      });
    }
  }

  if (totalSec < 300) {
    errors.push('Total workout duration must be at least 5 minutes.');
  }
  if (totalSec > 6 * 3600) {
    errors.push('Total workout duration cannot exceed 6 hours.');
  }

  return {
    valid: errors.length === 0 && sanitized.length > 0,
    blocks: sanitized,
    totalSec,
    errors,
    warnings,
  };
}
