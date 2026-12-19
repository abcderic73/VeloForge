// ============================================================================
// GPX Route Simulation Engine
// Advances rider along a GPX course from live power + physics speed,
// computes true road gradient & elevation, combines with Trainer Difficulty
// and Virtual Gearbox offset, and dispatches FTMS Sim Grade (0x11) to trainer.
// ============================================================================

import { stepCyclingSpeedMps } from '../utils/metrics.js';
import { VirtualGearbox } from './gearbox.js';
import { audioCues } from '../utils/audio.js';

export class RouteEngine {
  constructor({ getSettings, onGradeChange, onComplete } = {}) {
    this.getSettings = getSettings || (() => ({ weightKg: 75 }));
    this.onGradeChange = onGradeChange || (() => {});
    this.onComplete = onComplete || (() => {});

    this.gearbox = new VirtualGearbox('zwift-24');
    this.route = null;
    this.distanceM = 0;
    this.elevationGainM = 0;
    this.currentSpeedMps = 0;
    this.lastWatts = 0;
    this.trainerDifficultyPct = 50; // 0..100% (50% matches Zwift's default feel)
    this.loopRoute = false;

    this._lastElevationM = null;
    this._lastSentGrade = null;
    this._completed = false;
  }

  get hasRoute() {
    return Boolean(this.route && this.route.points && this.route.points.length >= 2);
  }

  load(route, { gearboxPreset, trainerDifficultyPct } = {}) {
    this.route = route || null;
    this.distanceM = 0;
    this.elevationGainM = 0;
    this.currentSpeedMps = 0;
    this.lastWatts = 0;
    this._lastElevationM = this.route?.points?.[0]?.ele ?? null;
    this._lastSentGrade = null;
    this._completed = false;

    if (gearboxPreset) this.gearbox.setPreset(gearboxPreset);
    if (typeof trainerDifficultyPct === 'number') {
      this.trainerDifficultyPct = Math.max(0, Math.min(100, Math.round(trainerDifficultyPct)));
    }
  }

  clear() {
    this.load(null);
  }

  setTrainerDifficulty(pct) {
    this.trainerDifficultyPct = Math.max(0, Math.min(100, Math.round(pct)));
    this.dispatchEffectiveGrade(true);
  }

  setGearboxPreset(presetId) {
    this.gearbox.setPreset(presetId);
    this.dispatchEffectiveGrade(true);
  }

  shiftUp() {
    const changed = this.gearbox.shiftUp();
    if (changed) {
      audioCues.shiftClick(true);
      this.dispatchEffectiveGrade(true);
    }
    return changed;
  }

  shiftDown() {
    const changed = this.gearbox.shiftDown();
    if (changed) {
      audioCues.shiftClick(false);
      this.dispatchEffectiveGrade(true);
    }
    return changed;
  }

  toggleFrontRing() {
    const changed = this.gearbox.toggleFrontRing();
    if (changed) {
      audioCues.shiftClick(true);
      this.dispatchEffectiveGrade(true);
    }
    return changed;
  }

  /**
   * Sample interpolated route point at arbitrary distance d (meters).
   */
  sampleAt(distanceM) {
    if (!this.hasRoute) return null;
    const pts = this.route.points;
    const total = this.route.totalDistanceM;
    const d = Math.max(0, Math.min(total, distanceM));

    // Binary search for fast lookup even on 200km GPX routes
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].d <= d) lo = mid;
      else hi = mid;
    }

    const a = pts[lo];
    const b = pts[hi] || a;
    const span = Math.max(0.001, b.d - a.d);
    const t = Math.max(0, Math.min(1, (d - a.d) / span));

    return {
      d,
      lat: a.lat + (b.lat - a.lat) * t,
      lon: a.lon + (b.lon - a.lon) * t,
      ele: a.ele + (b.ele - a.ele) * t,
      grade: a.grade + (b.grade - a.grade) * t,
    };
  }

  getCurrentState() {
    if (!this.hasRoute) return null;
    const pt = this.sampleAt(this.distanceM);
    const aheadPt = this.sampleAt(Math.min(this.route.totalDistanceM, this.distanceM + 200));
    const dxAhead = Math.max(1, aheadPt.d - pt.d);
    const upcomingGradePct = Number((((aheadPt.ele - pt.ele) / dxAhead) * 100).toFixed(1));

    const gearState = this.gearbox.getState();
    const scaledRoadGrade = pt.grade * (this.trainerDifficultyPct / 100);
    // Descents scaled slightly gentler (50% of uphill difficulty, just like Zwift!)
    const effectiveRoadGrade = scaledRoadGrade < 0 ? scaledRoadGrade * 0.5 : scaledRoadGrade;
    // Pure road grade for physical risers (clamped to -10%..+20% KICKR CLIMB / Elite Rizer range)
    const riserGradePct = Math.max(
      -10,
      Math.min(20, Number(effectiveRoadGrade.toFixed(1)))
    );
    const trainerGradePct = gearState.style === 'physical'
      ? riserGradePct
      : Math.max(
          -15,
          Math.min(20, Number((effectiveRoadGrade + gearState.gradeOffsetPct).toFixed(1)))
        );

    const speedKmh = this.currentSpeedMps * 3.6;
    const isCoasting = this.lastWatts <= 2 && speedKmh > 0.8;
    const isSupertuck = isCoasting && pt.grade <= -3.0 && speedKmh >= 48;

    return {
      route: this.route,
      distanceM: this.distanceM,
      remainingM: Math.max(0, this.route.totalDistanceM - this.distanceM),
      progressPct: (this.distanceM / Math.max(1, this.route.totalDistanceM)) * 100,
      lat: pt.lat,
      lon: pt.lon,
      elevationM: Number(pt.ele.toFixed(1)),
      elevationGainM: Math.round(this.elevationGainM),
      roadGradePct: Number(pt.grade.toFixed(1)),
      upcomingGradePct,
      riserGradePct,
      trainerGradePct,
      trainerDifficultyPct: this.trainerDifficultyPct,
      speedKmh,
      isCoasting,
      isSupertuck,
      gear: gearState,
      completed: this._completed,
    };
  }

  /**
   * Advance route position by 1 second using momentum & downhill coasting physics.
   * Returns { speedKmh, state } so app uses realistic momentum speed on climbs, flats & descents.
   */
  tickSecond(watts) {
    if (!this.hasRoute) return null;

    const current = this.getCurrentState();
    const settings = this.getSettings();
    this.lastWatts = watts || 0;
    this.currentSpeedMps = stepCyclingSpeedMps(
      this.currentSpeedMps,
      this.lastWatts,
      settings.weightKg || 75,
      current.roadGradePct,
      1.0
    );
    const speedKmh = this.currentSpeedMps * 3.6;
    const stepM = this.currentSpeedMps;

    if (!this._completed) {
      this.distanceM += stepM;
      if (this.distanceM >= this.route.totalDistanceM) {
        if (this.loopRoute) {
          this.distanceM = this.distanceM % this.route.totalDistanceM;
          this._lastElevationM = this.sampleAt(this.distanceM).ele;
        } else {
          this.distanceM = this.route.totalDistanceM;
          this._completed = true;
          audioCues.workoutComplete();
          this.onComplete();
        }
      }
    }

    const next = this.getCurrentState();
    if (this._lastElevationM != null && next.elevationM > this._lastElevationM) {
      this.elevationGainM += next.elevationM - this._lastElevationM;
    }
    this._lastElevationM = next.elevationM;

    this.dispatchEffectiveGrade(false);
    return { speedKmh, state: next };
  }

  dispatchEffectiveGrade(force = false) {
    if (!this.hasRoute) return;
    const state = this.getCurrentState();
    if (!state) return;

    // Only write FTMS Sim command when grade changes by >= 0.2% (or forced on shift)
    if (force || this._lastSentGrade === null || Math.abs(state.trainerGradePct - this._lastSentGrade) >= 0.2) {
      this._lastSentGrade = state.trainerGradePct;
      this.onGradeChange(state.trainerGradePct, state);
    }
  }
}
