// ============================================================================
// Performance Management Chart (PMC: CTL / ATL / TSB) & Ride Physiology Math
// Pure, offline-first sports-science calculations (zero external dependencies)
// ============================================================================

import { computeTSS, summarizeWorkoutSegments } from '../utils/metrics.js';
import { expandWorkoutBlocks } from '../workouts/parser.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Format a Date as local YYYY-MM-DD (never UTC-shifted).
 */
export function formatLocalYmd(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Parse YYYY-MM-DD into a local noon Date (avoids DST midnight edge cases).
 */
export function parseLocalYmd(ymd) {
  if (!ymd || typeof ymd !== 'string') return new Date();
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return new Date(ymd);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
}

/**
 * Add signed days to a YYYY-MM-DD string and return YYYY-MM-DD.
 */
export function addDaysYmd(ymd, offsetDays) {
  const d = parseLocalYmd(ymd);
  d.setDate(d.getDate() + Math.trunc(offsetDays || 0));
  return formatLocalYmd(d);
}

/**
 * Difference in whole calendar days: toYmd - fromYmd.
 */
export function diffDaysYmd(fromYmd, toYmd) {
  const a = parseLocalYmd(fromYmd);
  const b = parseLocalYmd(toYmd);
  return Math.round((b.getTime() - a.getTime()) / DAY_MS);
}

/**
 * Merge real (non-simulated) VeloForge rides with external Strava / Intervals.icu
 * activities while deduplicating overlapping uploads.
 */
export function collectUnifiedRideHistory({
  localRides = [],
  externalActivities = [],
  ftp = 250,
} = {}) {
  const entries = [];
  const seenStravaIds = new Set();
  const seenIntervalsIds = new Set();
  const seenLocalIds = new Set();

  for (const r of localRides || []) {
    if (!r || r.simulated) continue;
    const startedAt = Number(r.startedAt || 0);
    if (!startedAt) continue;
    if (r.id) seenLocalIds.add(String(r.id));
    if (r.stravaActivityId) seenStravaIds.add(String(r.stravaActivityId));
    if (r.intervalsActivityId) seenIntervalsIds.add(String(r.intervalsActivityId));

    const tss = Math.max(0, Number(r.tss || 0));
    entries.push({
      id: r.id || `local-${startedAt}`,
      source: 'veloforge',
      startedAt,
      dateYmd: formatLocalYmd(new Date(startedAt)),
      durationSec: Math.max(0, Number(r.durationSec || 0)),
      distanceMeters: Math.max(0, Number(r.distanceMeters || 0)),
      tss,
      np: Number(r.np || 0),
      avgPower: Number(r.avgPower || 0),
      rpe: r.rpe ?? null,
      workoutId: r.workoutId || null,
      isIndoor: true,
    });
  }

  for (const ext of externalActivities || []) {
    if (!ext) continue;
    const startedAt = Number(ext.startedAt || 0);
    if (!startedAt) continue;

    if (ext.stravaActivityId && seenStravaIds.has(String(ext.stravaActivityId))) continue;
    if (ext.intervalsActivityId && seenIntervalsIds.has(String(ext.intervalsActivityId))) continue;
    if (ext.externalRef) {
      const m = String(ext.externalRef).match(/veloforge_([^.]+)/i);
      if (m && seenLocalIds.has(m[1])) continue;
    }

    const overlapsExisting = entries.some((e) => Math.abs(e.startedAt - startedAt) <= 180 * 1000);
    if (overlapsExisting) {
      if (ext.stravaActivityId) seenStravaIds.add(String(ext.stravaActivityId));
      if (ext.intervalsActivityId) seenIntervalsIds.add(String(ext.intervalsActivityId));
      continue;
    }

    if (ext.stravaActivityId) seenStravaIds.add(String(ext.stravaActivityId));
    if (ext.intervalsActivityId) seenIntervalsIds.add(String(ext.intervalsActivityId));

    let tss = Math.max(0, Number(ext.tss || 0));
    if (!tss && ext.npWatts > 0 && ext.durationSec > 0 && ftp > 0) {
      tss = computeTSS(ext.durationSec, ext.npWatts, ftp);
    }

    entries.push({
      id: ext.id || `ext-${startedAt}`,
      source: ext.source || 'external',
      startedAt,
      dateYmd: formatLocalYmd(new Date(startedAt)),
      durationSec: Math.max(0, Number(ext.durationSec || 0)),
      distanceMeters: Math.max(0, Number(ext.distanceMeters || 0)),
      tss,
      np: Number(ext.npWatts || 0),
      avgPower: Number(ext.avgPower || 0),
      rpe: null,
      workoutId: null,
      isIndoor: Boolean(ext.isIndoor),
    });
  }

  entries.sort((a, b) => a.startedAt - b.startedAt);
  return entries;
}

/**
 * Classify rider freshness / form from TSB (Form) & CTL (Fitness).
 */
export function classifyFormStatus(tsb, ctl, rampRate = 0) {
  if (ctl < 8) {
    return {
      key: 'building-base',
      label: 'Getting Started',
      color: '#38bdf8',
      advice: 'Build consistent aerobic volume first — aim for 3–4 steady sessions per week.',
    };
  }
  if (tsb <= -25) {
    return {
      key: 'overreaching',
      label: 'High Fatigue',
      color: '#ef4444',
      advice: 'Fatigue is deep (TSB ≤ −25). Prioritize an easy recovery spin or rest day before more intensity.',
    };
  }
  if (tsb <= -10) {
    if (rampRate > 7) {
      return {
        key: 'heavy-ramp',
        label: 'Heavy Load',
        color: '#f97316',
        advice: 'Training load is ramping quickly. Keep recovery days truly easy and monitor leg feel.',
      };
    }
    return {
      key: 'productive',
      label: 'Productive Build',
      color: '#22c55e',
      advice: 'Sweet spot for building fitness. Stick to planned key sessions and fuel well.',
    };
  }
  if (tsb <= 5) {
    return {
      key: 'optimal',
      label: 'Balanced',
      color: '#38bdf8',
      advice: 'Good balance of fitness and freshness — ready for quality threshold or VO2 work.',
    };
  }
  if (tsb <= 20) {
    return {
      key: 'fresh',
      label: 'Fresh / Race Ready',
      color: '#10b981',
      advice: 'Legs are fresh! Ideal window for an event, FTP test, or breakthrough effort.',
    };
  }
  return {
    key: 'detraining',
    label: 'Very Fresh',
    color: '#a855f7',
    advice: 'Very low recent fatigue. Ease back into structured rides to rebuild momentum.',
  };
}

/**
 * Compute daily Banister Performance Management Chart (CTL 42d, ATL 7d, TSB = CTL - ATL).
 * Processes history prior to the display window so CTL/ATL warm up accurately.
 */
export function computePmcSeries({
  localRides = [],
  externalActivities = [],
  ftp = 250,
  days = 90,
  endDate = new Date(),
  ctlDays = 42,
  atlDays = 7,
} = {}) {
  const unified = collectUnifiedRideHistory({ localRides, externalActivities, ftp });
  const endYmd = formatLocalYmd(endDate);
  const windowDays = Math.max(7, Math.trunc(days || 90));
  const displayStartYmd = addDaysYmd(endYmd, -(windowDays - 1));

  // Map daily TSS totals
  const dailyTss = new Map();
  let earliestRideYmd = displayStartYmd;
  for (const r of unified) {
    if (r.dateYmd > endYmd) continue;
    dailyTss.set(r.dateYmd, (dailyTss.get(r.dateYmd) || 0) + r.tss);
    if (r.dateYmd < earliestRideYmd) earliestRideYmd = r.dateYmd;
  }

  // Warm up up to 120 days before display window if older rides exist
  const maxWarmupStart = addDaysYmd(displayStartYmd, -120);
  const simStartYmd = earliestRideYmd < maxWarmupStart ? maxWarmupStart : earliestRideYmd;
  const totalDays = Math.max(windowDays, diffDaysYmd(simStartYmd, endYmd) + 1);

  const ctlDecay = 1 / ctlDays;
  const atlDecay = 1 / atlDays;

  let ctl = 0;
  let atl = 0;
  const fullSeries = [];

  for (let i = 0; i < totalDays; i++) {
    const date = addDaysYmd(simStartYmd, i);
    const tss = Math.round(dailyTss.get(date) || 0);
    // TSB entering today is yesterday's CTL - yesterday's ATL
    const tsb = ctl - atl;
    ctl = ctl + (tss - ctl) * ctlDecay;
    atl = atl + (tss - atl) * atlDecay;

    fullSeries.push({
      date,
      tss,
      ctl: Number(ctl.toFixed(1)),
      atl: Number(atl.toFixed(1)),
      tsb: Number(tsb.toFixed(1)),
    });
  }

  const series = fullSeries.slice(-windowDays);
  const latest = series[series.length - 1] || { date: endYmd, tss: 0, ctl: 0, atl: 0, tsb: 0 };
  const weekAgo = series.length >= 8 ? series[series.length - 8] : series[0];
  const rampRate = Number((latest.ctl - (weekAgo?.ctl || 0)).toFixed(1));

  const last7Start = addDaysYmd(endYmd, -6);
  const last28Start = addDaysYmd(endYmd, -27);
  let weeklyTss = 0;
  let weeklyDurationSec = 0;
  let ridesLast7d = 0;
  let ridesLast28d = 0;

  for (const r of unified) {
    if (r.dateYmd > endYmd) continue;
    if (r.dateYmd >= last7Start) {
      weeklyTss += r.tss;
      weeklyDurationSec += r.durationSec;
      ridesLast7d += 1;
    }
    if (r.dateYmd >= last28Start) {
      ridesLast28d += 1;
    }
  }

  const formStatus = classifyFormStatus(latest.tsb, latest.ctl, rampRate);

  return {
    current: {
      date: endYmd,
      ctl: latest.ctl,
      atl: latest.atl,
      tsb: latest.tsb,
      rampRate,
      weeklyTss: Math.round(weeklyTss),
      weeklyDurationSec: Math.round(weeklyDurationSec),
      ridesLast7d,
      ridesLast28d,
      status: formStatus.key,
      statusLabel: formStatus.label,
      statusColor: formStatus.color,
      advice: formStatus.advice,
    },
    series,
    unifiedRides: unified,
  };
}

/**
 * Compute Aerobic Decoupling (Pw:Hr drift %) comparing first half vs second half
 * Efficiency Factor (Power / HR) on rides >= 20 minutes with HR + power telemetry.
 * Positive % means HR rose relative to power in the 2nd half (fatigue / drift).
 * Values <= 5% generally indicate strong aerobic durability.
 */
export function computeAerobicDecoupling(samples) {
  if (!Array.isArray(samples) || samples.length < 1200) return null;

  // Trim 5-min warmup & 3-min cooldown when ride is long enough
  const trimStart = samples.length >= 2400 ? 300 : 120;
  const trimEnd = samples.length >= 2400 ? samples.length - 180 : samples.length - 60;
  const valid = [];

  for (let i = trimStart; i < trimEnd; i++) {
    const s = samples[i];
    const p = Number(s?.p);
    const hr = Number(s?.hr);
    if (Number.isFinite(p) && p >= 40 && Number.isFinite(hr) && hr >= 80 && hr <= 230) {
      valid.push({ p, hr });
    }
  }

  if (valid.length < 900) return null; // Need at least 15 min of valid paired power+HR
  const mid = Math.floor(valid.length / 2);

  let p1 = 0, hr1 = 0;
  for (let i = 0; i < mid; i++) {
    p1 += valid[i].p;
    hr1 += valid[i].hr;
  }
  let p2 = 0, hr2 = 0;
  for (let i = mid; i < valid.length; i++) {
    p2 += valid[i].p;
    hr2 += valid[i].hr;
  }

  const ef1 = (p1 / mid) / (hr1 / mid);
  const ef2 = (p2 / (valid.length - mid)) / (hr2 / (valid.length - mid));
  if (!Number.isFinite(ef1) || ef1 <= 0 || !Number.isFinite(ef2)) return null;

  const decouplingPct = ((ef1 - ef2) / ef1) * 100;
  return Number(Math.max(-30, Math.min(40, decouplingPct)).toFixed(1));
}

/**
 * Evaluate how closely a completed ride matched its planned structured workout.
 */
export function computeRideCompliance(ride, workout = null, ftp = 250) {
  const aerobicDecouplingPct = computeAerobicDecoupling(ride?.samples || []);
  const actualDuration = Math.max(1, Number(ride?.durationSec || 0));
  const actualNp = Number(ride?.np || ride?.avgPower || 0);
  const actualTss = Number(ride?.tss || 0);

  if (!workout || !Array.isArray(workout.blocks) || workout.blocks.length === 0) {
    return {
      scorePct: null,
      durationRatio: null,
      powerRatio: null,
      aerobicDecouplingPct,
      status: 'unstructured',
    };
  }

  const planned = summarizeWorkoutSegments(expandWorkoutBlocks(workout.blocks), ftp || 250);
  const plannedDur = Math.max(60, planned.duration || 0);
  const plannedNp = Math.max(1, planned.np || 0);

  const durationRatio = actualDuration / plannedDur;
  const powerRatio = actualNp > 0 ? actualNp / plannedNp : 0;

  // Check per-second target adherence when target watts were recorded in samples
  const samples = Array.isArray(ride?.samples) ? ride.samples : [];
  let targetSamples = 0;
  let onTargetSum = 0;
  for (const s of samples) {
    const tgt = Number(s?.tgt || 0);
    const p = Number(s?.p || 0);
    if (tgt >= 40) {
      targetSamples++;
      const errRatio = Math.abs(p - tgt) / tgt;
      // Full credit within 8% of target; linear falloff out to 35%
      const sampleScore = errRatio <= 0.08 ? 1 : Math.max(0, 1 - (errRatio - 0.08) / 0.27);
      onTargetSum += sampleScore;
    }
  }

  const durScore = Math.min(1, durationRatio / 0.92); // >=92% duration gets full duration credit
  const pwrScore = powerRatio >= 0.92 && powerRatio <= 1.12
    ? 1
    : powerRatio < 0.92
      ? Math.max(0, powerRatio / 0.92)
      : Math.max(0.75, 1 - (powerRatio - 1.12) * 0.8);

  let rawScore;
  if (targetSamples >= 120) {
    const adherence = (onTargetSum / targetSamples) * durScore;
    rawScore = durScore * 0.45 + adherence * 0.35 + pwrScore * 0.20;
  } else {
    rawScore = durScore * 0.55 + pwrScore * 0.45;
  }

  const scorePct = Math.max(0, Math.min(100, Math.round(rawScore * 100)));

  let status = 'completed';
  if (durationRatio < 0.72 || scorePct < 68) {
    status = 'struggled';
  } else if (scorePct < 82) {
    status = 'partial';
  } else if (powerRatio > 1.06 && durationRatio >= 0.95) {
    status = 'overachieved';
  }

  return {
    scorePct,
    durationRatio: Number(durationRatio.toFixed(2)),
    powerRatio: Number(powerRatio.toFixed(2)),
    tssRatio: planned.tss > 0 ? Number((actualTss / planned.tss).toFixed(2)) : null,
    aerobicDecouplingPct,
    status,
  };
}
