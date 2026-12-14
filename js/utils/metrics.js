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
export function stepCyclingSpeedMps(currentSpeedMps, watts, riderWeightKg = 75, gradePct = 0, dtSec = 1.0) {
  let v = Math.max(0, currentSpeedMps || 0);
  const p = watts > 2 ? watts : 0;

  // Stay parked at the start line / after stopping until the rider pedals
  if (v <= 0.05 && p === 0) {
    return 0;
  }

  const bikeKg = 8.5;
  const mass = riderWeightKg + bikeKg;
  const g = 9.80665;
  const crr = 0.004;
  const rho = 1.225;
  const theta = Math.atan(gradePct / 100);
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  const effPower = p * 0.975;

  // Sub-step integration (4 steps per second) for smooth, stable acceleration
  const steps = 4;
  const subDt = dtSec / steps;

  for (let i = 0; i < steps; i++) {
    // Aero tuck on fast descents when coasting (like Zwift supertuck)
    const cda = p === 0 && gradePct <= -3.0 && v >= 13.3 ? 0.25 : 0.32;
    const fGravity = mass * g * sinT; // negative on downhill (assists motion)
    const fRoll = v > 0.01 ? mass * g * crr * cosT : 0;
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
