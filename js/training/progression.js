// ============================================================================
// Progression Levels & Adaptive Workout Matcher
// Tracks per-energy-system capability (1.0–10.0) aligned with BUILTIN_WORKOUTS
// ============================================================================

import { summarizeWorkoutSegments } from '../utils/metrics.js';
import { expandWorkoutBlocks } from '../workouts/parser.js';

export const PROGRESSION_CATEGORIES = [
  { key: 'Endurance',  zone: 'Z2', color: '#38bdf8', shortLabel: 'Endurance' },
  { key: 'Tempo',      zone: 'Z3', color: '#22c55e', shortLabel: 'Tempo' },
  { key: 'Sweet Spot', zone: 'SS', color: '#84cc16', shortLabel: 'Sweet Spot' },
  { key: 'Threshold',  zone: 'Z4', color: '#eab308', shortLabel: 'Threshold' },
  { key: 'VO2 Max',    zone: 'Z5', color: '#f97316', shortLabel: 'VO2 Max' },
  { key: 'Anaerobic',  zone: 'Z6', color: '#ef4444', shortLabel: 'Anaerobic' },
  { key: 'Sprint',     zone: 'Z7', color: '#c084fc', shortLabel: 'Sprint' },
];

export const DEFAULT_PROGRESSION_LEVELS = {
  Endurance: 3.0,
  Tempo: 2.8,
  'Sweet Spot': 2.8,
  Threshold: 2.5,
  'VO2 Max': 2.5,
  Anaerobic: 2.2,
  Sprint: 2.2,
};

export function clampLevel(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 2.5;
  return Number(Math.max(1.0, Math.min(10.0, n)).toFixed(1));
}

export function normalizeProgressionLevels(levels = {}) {
  const out = {};
  for (const cat of PROGRESSION_CATEGORIES) {
    out[cat.key] = clampLevel(levels?.[cat.key] ?? DEFAULT_PROGRESSION_LEVELS[cat.key]);
  }
  return out;
}

/**
 * Resolve a workout's primary progression category from its metadata or power profile.
 */
export function resolveWorkoutCategory(workout, ftp = 250) {
  if (!workout) return null;
  if (workout.category === 'Recovery' || workout.category === 'Test') return workout.category;
  const known = PROGRESSION_CATEGORIES.find((c) => c.key === workout.category);
  if (known) return known.key;

  // Fallback for custom / Intervals.icu workouts: classify by Intensity Factor
  if (Array.isArray(workout.blocks) && workout.blocks.length > 0) {
    const stats = summarizeWorkoutSegments(expandWorkoutBlocks(workout.blocks), ftp || 250);
    const inf = stats.ifactor || 0;
    if (inf < 0.60) return 'Recovery';
    if (inf < 0.74) return 'Endurance';
    if (inf < 0.84) return 'Tempo';
    if (inf < 0.91) return 'Sweet Spot';
    if (inf < 0.98) return 'Threshold';
    return 'VO2 Max';
  }
  return 'Endurance';
}

/**
 * Estimate a workout's difficulty level (1.0-10.0) if not explicitly tagged.
 */
export function resolveWorkoutLevel(workout, ftp = 250) {
  if (Number.isFinite(Number(workout?.level)) && Number(workout.level) > 0) {
    return clampLevel(workout.level);
  }
  if (!Array.isArray(workout?.blocks) || workout.blocks.length === 0) return 3.0;
  const stats = summarizeWorkoutSegments(expandWorkoutBlocks(workout.blocks), ftp || 250);
  // Rough heuristic from TSS & IF
  const approx = (stats.tss / 18) + Math.max(0, (stats.ifactor - 0.65) * 6);
  return clampLevel(approx);
}

/**
 * Seed initial progression levels from the last 42 days of non-simulated local rides
 * so returning VeloForge riders immediately get realistic levels.
 */
export function seedProgressionLevelsFromRides(rides = [], allWorkouts = [], { nowMs = Date.now(), ftp = 250 } = {}) {
  const levels = normalizeProgressionLevels(DEFAULT_PROGRESSION_LEVELS);
  const cutoff = nowMs - 42 * 24 * 60 * 60 * 1000;
  const workoutById = new Map((allWorkouts || []).map((w) => [w.id, w]));

  const recent = (rides || [])
    .filter((r) => r && !r.simulated && Number(r.startedAt || 0) >= cutoff)
    .sort((a, b) => Number(a.startedAt) - Number(b.startedAt));

  for (const r of recent) {
    const w = r.workoutId ? workoutById.get(r.workoutId) : null;
    if (!w) continue;
    const cat = resolveWorkoutCategory(w, r.ftpUsed || ftp);
    if (!cat || !(cat in levels)) continue;
    const wLevel = resolveWorkoutLevel(w, r.ftpUsed || ftp);
    const rpe = Number(r.rpe || 0);
    if (rpe >= 9) {
      levels[cat] = clampLevel(Math.max(levels[cat], wLevel - 0.2));
    } else if (wLevel > levels[cat]) {
      levels[cat] = clampLevel(wLevel);
    }
  }

  return levels;
}

/**
 * Update Progression Levels after completing a ride using VeloForge's 1–10 RPE scale
 * and compliance score.
 */
export function updateProgressionLevels(currentLevels, {
  workout = null,
  ride = null,
  rpe = null,
  compliance = null,
  ftp = 250,
} = {}) {
  const levels = normalizeProgressionLevels(currentLevels);
  const cat = workout ? resolveWorkoutCategory(workout, ftp) : null;

  if (!cat || !(cat in levels)) {
    return {
      levels,
      changed: false,
      category: cat,
      previousLevel: null,
      newLevel: null,
      delta: 0,
      reason: cat === 'Recovery' ? 'Recovery ride — levels held steady.' : 'Unstructured ride logged.',
    };
  }

  const prev = levels[cat];
  const wLevel = resolveWorkoutLevel(workout, ftp);
  const effRpe = Number.isFinite(Number(rpe)) && Number(rpe) >= 1 && Number(rpe) <= 10
    ? Number(rpe)
    : Number.isFinite(Number(ride?.rpe))
      ? Number(ride.rpe)
      : null;

  const scorePct = compliance?.scorePct ?? 90;
  const struggled = compliance?.status === 'struggled' || scorePct < 70;
  const partial = compliance?.status === 'partial' || (scorePct >= 70 && scorePct < 82);

  let next = prev;
  let reason = '';

  if (struggled) {
    // Struggled or cut short: step down gently so next workout is achievable
    next = clampLevel(Math.max(1.5, prev - 0.4));
    reason = `Workout compliance was low (${scorePct}%) — easing ${cat} level to keep progression sustainable.`;
  } else if (effRpe !== null) {
    if (effRpe <= 3) {
      // Easy
      next = clampLevel(Math.max(prev + 0.5, wLevel + 0.4));
      reason = `Felt Easy (RPE ${effRpe}/10) — bumping ${cat} level up faster.`;
    } else if (effRpe <= 6) {
      // Moderate
      next = clampLevel(Math.max(prev + 0.3, wLevel + 0.2));
      reason = `Felt Moderate (RPE ${effRpe}/10) — solid ${cat} progression.`;
    } else if (effRpe <= 8) {
      // Hard (productive)
      next = clampLevel(Math.max(prev + 0.15, wLevel + 0.1));
      reason = `Felt Hard (RPE ${effRpe}/10) — steady ${cat} gain.`;
    } else {
      // 9–10 Very Hard / All-Out
      if (partial) {
        next = clampLevel(Math.max(1.5, prev - 0.2));
        reason = `Very Hard (RPE ${effRpe}/10) with partial completion — consolidating ${cat} level.`;
      } else {
        next = clampLevel(Math.max(prev, wLevel));
        reason = `Max effort (RPE ${effRpe}/10) — holding ${cat} level to consolidate gains.`;
      }
    }
  } else {
    // No RPE entered: use compliance alone
    if (partial) {
      next = prev;
      reason = `Partial completion (${scorePct}%) — holding ${cat} level steady.`;
    } else {
      next = clampLevel(Math.max(prev + 0.2, wLevel + 0.1));
      reason = `Completed ${workout.name} (${scorePct}%) — advancing ${cat} level.`;
    }
  }

  // Secondary cross-category carry-over (e.g., Sweet Spot builds a bit of Endurance/Tempo)
  levels[cat] = next;
  const delta = Number((next - prev).toFixed(1));
  if (delta > 0) {
    if (cat === 'Sweet Spot' && levels.Endurance < next - 1.0) {
      levels.Endurance = clampLevel(levels.Endurance + 0.1);
    } else if (cat === 'Threshold' && levels['Sweet Spot'] < next - 0.8) {
      levels['Sweet Spot'] = clampLevel(levels['Sweet Spot'] + 0.1);
    }
  }

  return {
    levels,
    changed: delta !== 0,
    category: cat,
    previousLevel: prev,
    newLevel: next,
    delta,
    reason,
  };
}

/**
 * Compute workout duration (seconds) & TSS safely for matching.
 */
export function getWorkoutSummaryFast(workout, ftp = 250) {
  if (!workout || !Array.isArray(workout.blocks)) {
    return { duration: 0, tss: 0, ifactor: 0, np: 0, kj: 0 };
  }
  return summarizeWorkoutSegments(expandWorkoutBlocks(workout.blocks), ftp || 250);
}

/**
 * Rank and select the best-fit workout from the library for a given
 * (category, targetLevel, targetDurationSec), avoiding recently repeated IDs.
 */
export function findBestWorkout({
  workouts = [],
  category = 'Endurance',
  targetLevel = 3.0,
  targetDurationSec = 3600,
  maxDurationSec = null,
  ftp = 250,
  excludeIds = new Set(),
} = {}) {
  const excludeSet = excludeIds instanceof Set ? excludeIds : new Set(excludeIds || []);
  const wantDur = Math.max(900, Number(targetDurationSec || 3600));
  const capDur = maxDurationSec ? Math.max(900, Number(maxDurationSec)) : null;

  // Filter candidate workouts by category (exclude quick 5-min test spin unless specifically tiny)
  let candidates = (workouts || []).filter((w) => {
    if (!w || !Array.isArray(w.blocks) || w.blocks.length === 0) return false;
    if (w.id === 'builtin-quick-demo') return false;
    return w.category === category;
  });

  // Fallback to Endurance if requested category has no workouts
  if (candidates.length === 0) {
    candidates = (workouts || []).filter((w) => w && w.category === 'Endurance' && w.id !== 'builtin-quick-demo');
  }

  const scored = candidates.map((w) => {
    const stats = getWorkoutSummaryFast(w, ftp);
    const level = resolveWorkoutLevel(w, ftp);
    const dur = stats.duration || 1800;

    // Penalize workouts exceeding an explicit time cap strongly
    const overCapPenalty = capDur && dur > capDur + 180 ? 12 + ((dur - capDur) / 300) : 0;
    const levelDiff = Math.abs(level - targetLevel);
    // Slightly prefer level <= targetLevel + 0.5 over way harder jumps
    const tooHardPenalty = level > targetLevel + 0.8 ? (level - targetLevel) * 1.4 : 0;
    const durDiffMin = Math.abs(dur - wantDur) / 60;
    const repeatPenalty = excludeSet.has(w.id) ? 1.8 : 0;

    const score = (levelDiff * 2.2) + tooHardPenalty + (durDiffMin * 0.08) + overCapPenalty + repeatPenalty;
    return { workout: w, stats, level, score };
  });

  scored.sort((a, b) => a.score - b.score);

  const best = scored[0] || null;
  const alternates = scored.slice(1, 5).map((s) => ({
    workout: s.workout,
    stats: s.stats,
    level: s.level,
  }));

  return {
    match: best ? { workout: best.workout, stats: best.stats, level: best.level } : null,
    alternates,
  };
}
