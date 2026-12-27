// ============================================================================
// Cycling Performance Math, Zones, Physics Speed Estimator & Formatting
// ============================================================================

import { POWER_ZONES, HR_ZONES } from '../config.js';

export function getPowerZone(watts, ftp) {
  if (!ftp || ftp <= 0) return POWER_ZONES[0];
  const pct = (watts / ftp) * 100;
  for (const z of POWER_ZONES) {
    if (pct <= z.maxPct) return z;
  }
  return POWER_ZONES[POWER_ZONES.length - 1];
}

export function getPowerZoneByFraction(frac) {
  const pct = frac * 100;
  for (const z of POWER_ZONES) {
    if (pct <= z.maxPct) return z;
  }
  return POWER_ZONES[POWER_ZONES.length - 1];
}

export function getHrZone(hr, maxHr) {
  if (!maxHr || maxHr <= 0 || !hr) return HR_ZONES[0];
  const pct = (hr / maxHr) * 100;
  for (const z of HR_ZONES) {
    if (pct <= z.maxPct) return z;
  }
  return HR_ZONES[HR_ZONES.length - 1];
}

/**
 * Compute Normalized Power (Coggan 30-second rolling average raised to 4th power)
 */
export function computeNormalizedPower(powerSamples) {
  if (!powerSamples || powerSamples.length === 0) return 0;
  if (powerSamples.length < 30) {
    const avg = powerSamples.reduce((a, b) => a + b, 0) / powerSamples.length;
    return Math.round(avg);
  }
  let rollingSum = 0;
  let fourthSum = 0;
  let count = 0;
  for (let i = 0; i < powerSamples.length; i++) {
    rollingSum += powerSamples[i];
    if (i >= 30) {
      rollingSum -= powerSamples[i - 30];
    }
    if (i >= 29) {
      const avg30 = rollingSum / 30;
      fourthSum += Math.pow(avg30, 4);
      count++;
    }
  }
  if (count === 0) return 0;
  return Math.round(Math.pow(fourthSum / count, 0.25));
}

export function computeIF(np, ftp) {
  if (!ftp || ftp <= 0 || !np) return 0;
  return np / ftp;
}

export function computeTSS(durationSec, np, ftp) {
  if (!ftp || ftp <= 0 || !np || !durationSec) return 0;
  const intensityFactor = np / ftp;
  return Math.round(((durationSec * np * intensityFactor) / (ftp * 3600)) * 100);
}

/**
 * Estimate flat/grade cycling speed (km/h) from watts, rider+bike weight, and grade %.
 * Solves P = v * (m*g*(sin(theta) + Crr*cos(theta)) + 0.5*rho*CdA*v^2) via Newton-Raphson.
 */
export function estimateSpeedKmh(watts, riderWeightKg = 75, gradePct = 0) {
  if (!watts || watts <= 2) return 0;
  const bikeKg = 8.5;
  const mass = riderWeightKg + bikeKg;
  const g = 9.80665;
  const crr = 0.004;
  const cda = 0.32;
  const rho = 1.225;
  const theta = Math.atan(gradePct / 100);
  const fGravityRoll = mass * g * (Math.sin(theta) + crr * Math.cos(theta));
  const kAero = 0.5 * rho * cda;
  const effPower = watts * 0.975; // drivetrain efficiency

  let v = 8.0; // m/s initial guess
  for (let i = 0; i < 12; i++) {
    const f = kAero * v * v * v + fGravityRoll * v - effPower;
    const df = 3 * kAero * v * v + fGravityRoll;
    if (Math.abs(df) < 1e-6) break;
    const next = v - f / df;
    v = Math.max(0.5, next);
  }
  return v * 3.6;
}

/**
 * Advance cycling speed (m/s) over dtSec using real F = m*a momentum physics.
 * - While pedaling (>2W): accelerates/decelerates smoothly toward power-balance speed.
 * - When coasting (<=2W) while moving: coasts smoothly down on flats/climbs, and
 *   keeps rolling/accelerating via gravity on downhills (steeper than rolling resistance).
 * - If parked at 0 m/s with <=2W: stays parked at 0 until the rider starts pedaling.
 */
export function stepCyclingSpeedMps(currentSpeedMps, watts, riderWeightKg = 75, gradePct = 0, dtSec = 1.0, physics = null) {
  let v = Math.max(0, currentSpeedMps || 0);
  const p = watts > 2 ? watts : 0;

  // Stay parked at the start line / after stopping until the rider pedals
  if (v <= 0.05 && p === 0) {
    return 0;
  }

  const bikeKg = Number.isFinite(physics?.bikeKg) ? physics.bikeKg : 8.5;
  const mass = riderWeightKg + bikeKg;
  const g = 9.80665;
  const crr = Number.isFinite(physics?.crr) ? physics.crr : 0.004;
  const rho = Number.isFinite(physics?.rho) ? physics.rho : 1.225;
  const baseCda = Number.isFinite(physics?.cda) ? physics.cda : 0.32;
  const normalLoadFactor = Number.isFinite(physics?.normalLoadFactor) ? Math.max(1, physics.normalLoadFactor) : 1.0;
  const theta = Math.atan(gradePct / 100);
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  const effPower = p * 0.975;

  // Sub-step integration (4 steps per second) for smooth, stable acceleration
  const steps = 4;
  const subDt = dtSec / steps;

  for (let i = 0; i < steps; i++) {
    // Aero tuck on fast descents when coasting (like Zwift supertuck)
    const cda = p === 0 && gradePct <= -3.0 && v >= 13.3 ? Math.min(baseCda, 0.25) : baseCda;
    const fGravity = mass * g * sinT; // negative on downhill (assists motion)
    const fRoll = v > 0.01 ? mass * g * crr * cosT * normalLoadFactor : 0;
    const fAero = 0.5 * rho * cda * v * v;
    const fDrive = effPower > 0 ? effPower / Math.max(v, 1.8) : 0;

    const fNet = fDrive - fGravity - fRoll - fAero;
    const accel = fNet / mass;
    v = Math.max(0, Math.min(33.3, v + accel * subDt));

    // Snap tiny residual creep to 0 on flats/climbs when coasting
    if (p === 0 && v < 0.25 && gradePct >= -0.45) {
      return 0;
    }
  }

  return v;
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatDurationLong(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  return `${secs}s`;
}

export function formatSpeed(kmh, units = 'metric') {
  if (!kmh || kmh < 0) return '0.0';
  return (units === 'imperial' ? kmh * 0.621371 : kmh).toFixed(1);
}

export function formatDistance(meters, units = 'metric') {
  if (!meters || meters < 0) return '0.00';
  const km = meters / 1000;
  return (units === 'imperial' ? km * 0.621371 : km).toFixed(2);
}

export function speedUnit(units = 'metric') {
  return units === 'imperial' ? 'mph' : 'km/h';
}

export function distUnit(units = 'metric') {
  return units === 'imperial' ? 'mi' : 'km';
}

export function formatElevation(meters, units = 'metric') {
  const m = Number(meters) || 0;
  if (units === 'imperial') {
    return `${Math.round(m * 3.28084)} ft`;
  }
  return `${Math.round(m)} m`;
}

/**
 * Compute workout summary metrics (total duration, TSS, IF, kJ) from expanded segments.
 */
export function summarizeWorkoutSegments(segments, ftp = 250) {
  let totalSec = 0;
  let fourthWeighted = 0;
  let totalJoules = 0;

  for (const seg of segments) {
    const dur = Math.max(1, seg.duration);
    totalSec += dur;
    // Approximate ramp power by midpoint / Simpson integration
    const pStart = (seg.powerStart ?? seg.power ?? 0.5) * ftp;
    const pEnd = (seg.powerEnd ?? seg.power ?? 0.5) * ftp;
    const pMid = (pStart + pEnd) / 2;
    const fourthAvg = (Math.pow(pStart, 4) + 4 * Math.pow(pMid, 4) + Math.pow(pEnd, 4)) / 6;
    fourthWeighted += fourthAvg * dur;
    totalJoules += pMid * dur;
  }

  if (totalSec === 0) {
    return { duration: 0, np: 0, ifactor: 0, tss: 0, kj: 0 };
  }
  const np = Math.round(Math.pow(fourthWeighted / totalSec, 0.25));
  const ifactor = computeIF(np, ftp);
  const tss = computeTSS(totalSec, np, ftp);
  const kj = Math.round(totalJoules / 1000);
  return { duration: totalSec, np, ifactor, tss, kj };
}

/**
 * Compute best average power (watts) across standard peak durations (default: 5s, 1m, 5m, 20m)
 * from 1Hz ride samples (array of { p } objects or raw numbers).
 */
export function computePeakPowers(samples, durations = [5, 60, 300, 1200]) {
  const out = {};
  const arr = Array.isArray(samples) ? samples : [];
  const n = arr.length;
  const powers = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = typeof arr[i] === 'number' ? arr[i] : Number(arr[i]?.p);
    powers[i] = Number.isFinite(v) && v > 0 ? v : 0;
  }

  for (const dur of durations) {
    if (n < dur || dur <= 0) {
      out[dur] = null;
      continue;
    }
    let rolling = 0;
    let best = 0;
    for (let i = 0; i < n; i++) {
      rolling += powers[i];
      if (i >= dur) rolling -= powers[i - dur];
      if (i >= dur - 1 && rolling > best) best = rolling;
    }
    out[dur] = Math.round(best / dur);
  }
  return out;
}

/**
 * Estimate a new FTP from a finished ride (20-min FTP test = 95% of peak 20m,
 * Ramp test = 75% of peak 1m, or unsolicited 20m PR breakthrough on any ride).
 */
export function estimateFtpFromRide(ride, { workout = null, currentFtp = 250 } = {}) {
  const samples = Array.isArray(ride?.samples) ? ride.samples : [];
  if (samples.length < 60) return null;

  const title = `${workout?.name || ''} ${ride?.title || ''}`;
  const isRampTest = /\bramp\s*test\b/i.test(title);
  const is8MinTest = /\b8[- ]?min(ute)?\s*ftp\s*test\b/i.test(title);
  const isFtpTest = workout?.category === 'Test' || /\bftp\s*test\b/i.test(title) || isRampTest || is8MinTest;

  const peaks = computePeakPowers(samples, [60, 480, 1200]);

  if (isRampTest && peaks[60] >= 100) {
    const est = Math.round(peaks[60] * 0.75);
    return {
      estimatedFtp: est,
      basis: `75% of peak 1-min power (${peaks[60]} W)`,
      peakWatts: peaks[60],
      isExplicitTest: true,
      isBreakthrough: est > currentFtp,
    };
  }

  if (is8MinTest && peaks[480] != null && peaks[480] >= 80) {
    const est = Math.round(peaks[480] * 0.90);
    return {
      estimatedFtp: est,
      basis: `90% of peak 8-min power (${peaks[480]} W)`,
      peakWatts: peaks[480],
      isExplicitTest: true,
      isBreakthrough: est > currentFtp,
    };
  }

  if (peaks[1200] != null && peaks[1200] >= 80) {
    const est = Math.round(peaks[1200] * 0.95);
    if (isFtpTest || est >= currentFtp + 2) {
      return {
        estimatedFtp: est,
        basis: `95% of peak 20-min power (${peaks[1200]} W)`,
        peakWatts: peaks[1200],
        isExplicitTest: isFtpTest,
        isBreakthrough: est > currentFtp,
      };
    }
  }

  return null;
}

/**
 * Compute smoothed PowerMatch ERG offset (watts to add to FTMS trainer target
 * so the standalone power meter matches the desired target power).
 * Example: target 200W, trainer reports 200W, power meter reports 185W
 *   -> error = trainer - pm = +15W -> send 215W to trainer.
 */
export function computePowerMatchOffset({
  pmPower,
  trainerPower,
  currentOffset = 0,
  maxOffset = 50,
  alpha = 0.25,
} = {}) {
  if (!Number.isFinite(pmPower) || !Number.isFinite(trainerPower)) return currentOffset;
  if (pmPower < 30 || trainerPower < 30) return currentOffset;
  const rawDiff = trainerPower - pmPower;
  const blended = currentOffset * (1 - alpha) + rawDiff * alpha;
  return Math.max(-maxOffset, Math.min(maxOffset, Math.round(blended)));
}

/**
 * Aggregate a rolling N-day cycling training summary across local VeloForge rides
 * and optional external completed cycling activities (Intervals.icu & Strava),
 * automatically deduplicating overlapping activities.
 */
export function computeWeeklySummary({
  localRides = [],
  externalActivities = [],
  ftp = 250,
  days = 7,
  nowMs = Date.now(),
} = {}) {
  const cutoffMs = nowMs - Math.max(1, days) * 24 * 60 * 60 * 1000;
  const entries = [];
  const seenStravaIds = new Set();
  const seenIntervalsIds = new Set();
  const seenLocalIds = new Set();

  // 1. Real (non-simulated) VeloForge rides take priority
  for (const r of localRides || []) {
    if (!r || r.simulated) continue;
    const startedAt = Number(r.startedAt || 0);
    if (!startedAt || startedAt < cutoffMs) continue;
    if (r.id) seenLocalIds.add(String(r.id));
    if (r.stravaActivityId) seenStravaIds.add(String(r.stravaActivityId));
    if (r.intervalsActivityId) seenIntervalsIds.add(String(r.intervalsActivityId));
    entries.push({
      source: 'veloforge',
      startedAt,
      durationSec: Number(r.durationSec || 0),
      distanceMeters: Number(r.distanceMeters || 0),
      tss: Number(r.tss || 0),
      isIndoor: true,
    });
  }

  // 2. Merge external completed cycling rides (Intervals.icu + Strava) with deduplication
  for (const ext of externalActivities || []) {
    if (!ext) continue;
    const startedAt = Number(ext.startedAt || 0);
    if (!startedAt || startedAt < cutoffMs) continue;

    if (ext.stravaActivityId && seenStravaIds.has(String(ext.stravaActivityId))) continue;
    if (ext.intervalsActivityId && seenIntervalsIds.has(String(ext.intervalsActivityId))) continue;
    if (ext.externalRef) {
      const m = String(ext.externalRef).match(/veloforge_([^.]+)/i);
      if (m && seenLocalIds.has(m[1])) continue;
    }

    // Deduplicate rides starting within ±3 minutes of an already-counted ride
    const overlapsExisting = entries.some((e) => Math.abs(e.startedAt - startedAt) <= 180 * 1000);
    if (overlapsExisting) {
      if (ext.stravaActivityId) seenStravaIds.add(String(ext.stravaActivityId));
      if (ext.intervalsActivityId) seenIntervalsIds.add(String(ext.intervalsActivityId));
      continue;
    }

    if (ext.stravaActivityId) seenStravaIds.add(String(ext.stravaActivityId));
    if (ext.intervalsActivityId) seenIntervalsIds.add(String(ext.intervalsActivityId));

    let tss = Number(ext.tss || 0);
    if (!tss && ext.npWatts > 0 && ext.durationSec > 0 && ftp > 0) {
      tss = computeTSS(ext.durationSec, ext.npWatts, ftp);
    }

    entries.push({
      source: ext.source || 'external',
      startedAt,
      durationSec: Number(ext.durationSec || 0),
      distanceMeters: Number(ext.distanceMeters || 0),
      tss,
      isIndoor: Boolean(ext.isIndoor),
    });
  }

  let durationSec = 0;
  let distanceMeters = 0;
  let tss = 0;
  let indoorCount = 0;
  let outdoorCount = 0;
  const sourceSet = new Set();

  for (const e of entries) {
    durationSec += e.durationSec;
    distanceMeters += e.distanceMeters;
    tss += e.tss;
    if (e.isIndoor) indoorCount += 1;
    else outdoorCount += 1;
    sourceSet.add(e.source);
  }

  return {
    rideCount: entries.length,
    durationSec: Math.round(durationSec),
    distanceMeters: Math.round(distanceMeters),
    tss: Math.round(tss),
    indoorCount,
    outdoorCount,
    sources: Array.from(sourceSet),
  };
}
