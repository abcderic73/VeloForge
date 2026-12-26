// ============================================================================
// GPX Route Simulation Engine
// Advances rider along a GPX course from live power + physics speed,
// computes true road gradient & elevation, combines with Trainer Difficulty
// and Virtual Gearbox offset, and dispatches FTMS Sim Grade (0x11) to trainer.
// Also supports Velodrome track mode (sub-second lap splits, altitude/wood
// physics, corner G-load, track events & bell lap cue).
// ============================================================================

import { stepCyclingSpeedMps } from '../utils/metrics.js';
import { VirtualGearbox } from './gearbox.js';
import { audioCues } from '../utils/audio.js';
import {
  TRACK_AERO_PRESETS,
  TRACK_EVENTS,
  sampleVelodromeAt,
  computeCornerGLoad,
} from './velodrome.js';

export class RouteEngine {
  constructor({ getSettings, onGradeChange, onComplete, onLapComplete } = {}) {
    this.getSettings = getSettings || (() => ({ weightKg: 75 }));
    this.onGradeChange = onGradeChange || (() => {});
    this.onComplete = onComplete || (() => {});
    this.onLapComplete = onLapComplete || (() => {});

    this.gearbox = new VirtualGearbox('zwift-24');
    this.route = null;
    this.distanceM = 0;
    this.elevationGainM = 0;
    this.currentSpeedMps = 0;
    this.lastWatts = 0;
    this.trainerDifficultyPct = 50; // 0..100% (50% matches Zwift's default feel)
    this.loopRoute = false;

    // Velodrome-only session state (unused on standard road routes)
    this.trackEventId = 'free';
    this.trackAeroId = 'pursuit';
    this.trackElapsedSec = 0;
    this.totalTrackDistanceM = 0;
    this.lapNumber = 1;
    this.lapElapsedSec = 0;
    this.lapHistory = [];
    this.bestLap = null;
    this.lastLap = null;
    this._lapWattsSum = 0;
    this._lapWattsTicks = 0;
    this._bellRung = false;

    this._lastElevationM = null;
    this._lastSentGrade = null;
    this._completed = false;
  }

  get hasRoute() {
    return Boolean(this.route && this.route.points && this.route.points.length >= 2);
  }

  get isVelodrome() {
    return Boolean(this.hasRoute && this.route.velodrome);
  }

  load(route, { gearboxPreset, trainerDifficultyPct, trackEventId, trackAeroId } = {}) {
    this.route = route || null;
    this.distanceM = 0;
    this.elevationGainM = 0;
    this.currentSpeedMps = 0;
    this.lastWatts = 0;
    this._lastElevationM = this.route?.points?.[0]?.ele ?? null;
    this._lastSentGrade = null;
    this._completed = false;

    // Reset velodrome session state
    const isVelo = Boolean(this.route?.velodrome);
    this.loopRoute = isVelo;
    this.trackEventId = (trackEventId && TRACK_EVENTS[trackEventId]) ? trackEventId : 'free';
    const defaultAero = this.route?.physics?.defaultAeroId || 'pursuit';
    this.trackAeroId = (trackAeroId && TRACK_AERO_PRESETS[trackAeroId]) ? trackAeroId : defaultAero;
    this.trackElapsedSec = 0;
    this.totalTrackDistanceM = 0;
    this.lapNumber = 1;
    this.lapElapsedSec = 0;
    this.lapHistory = [];
    this.bestLap = null;
    this.lastLap = null;
    this._lapWattsSum = 0;
    this._lapWattsTicks = 0;
    this._bellRung = false;

    if (gearboxPreset) this.gearbox.setPreset(gearboxPreset);
    if (typeof trainerDifficultyPct === 'number') {
      this.trainerDifficultyPct = Math.max(0, Math.min(100, Math.round(trainerDifficultyPct)));
    }
  }

  clear() {
    this.load(null);
  }

  setTrackEvent(eventId) {
    if (!TRACK_EVENTS[eventId]) return;
    this.trackEventId = eventId;
    this._bellRung = false;
    this._completed = false;
  }

  setTrackAero(aeroId) {
    if (!TRACK_AERO_PRESETS[aeroId]) return;
    this.trackAeroId = aeroId;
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

    let remainingM = Math.max(0, this.route.totalDistanceM - this.distanceM);
    let progressPct = (this.distanceM / Math.max(1, this.route.totalDistanceM)) * 100;
    let velodrome = null;

    if (this.route.velodrome) {
      const def = this.route.velodrome;
      const lapLen = def.lapLengthM || this.route.totalDistanceM;
      const vSample = sampleVelodromeAt(def, this.distanceM);
      const gLoad = computeCornerGLoad(this.currentSpeedMps, vSample.curvatureInvM);
      const event = TRACK_EVENTS[this.trackEventId] || TRACK_EVENTS.free;
      const aero = TRACK_AERO_PRESETS[this.trackAeroId] || TRACK_AERO_PRESETS.pursuit;

      if (event.targetLaps) {
        const targetDistM = event.targetLaps * lapLen;
        remainingM = Math.max(0, targetDistM - this.totalTrackDistanceM);
        progressPct = Math.min(100, (this.totalTrackDistanceM / Math.max(1, targetDistM)) * 100);
      } else if (event.targetDurationSec) {
        remainingM = Math.max(0, lapLen - this.distanceM);
        progressPct = Math.min(100, (this.trackElapsedSec / event.targetDurationSec) * 100);
      } else {
        remainingM = Math.max(0, lapLen - this.distanceM);
        progressPct = (this.distanceM / Math.max(1, lapLen)) * 100;
      }

      velodrome = {
        lapLengthM: lapLen,
        lapNumber: this.lapNumber,
        lapElapsedSec: Number(this.lapElapsedSec.toFixed(1)),
        lapDistanceM: Number(this.distanceM.toFixed(1)),
        totalDistanceM: Number(this.totalTrackDistanceM.toFixed(1)),
        trackElapsedSec: this.trackElapsedSec,
        section: vSample.section,
        bankAngleDeg: vSample.bankAngleDeg,
        gLoad: Number(gLoad.toFixed(2)),
        eventId: event.id,
        eventName: event.name,
        eventShortName: event.shortName,
        targetLaps: event.targetLaps,
        targetDurationSec: event.targetDurationSec,
        remainingSec: event.targetDurationSec
          ? Math.max(0, event.targetDurationSec - this.trackElapsedSec)
          : null,
        aeroId: aero.id,
        aeroName: aero.name,
        aeroShortName: aero.shortName,
        aeroCda: aero.cda,
        rho: this.route.physics?.rho ?? 0.985,
        crr: this.route.physics?.crr ?? 0.0018,
        lapHistory: this.lapHistory,
        lastLap: this.lastLap,
        bestLap: this.bestLap,
        bellLap: Boolean(
          !this._completed && (
            (event.targetLaps && this.lapNumber === event.targetLaps) ||
            (event.targetDurationSec && this.trackElapsedSec >= event.targetDurationSec - 60)
          )
        ),
      };
    }

    return {
      route: this.route,
      distanceM: this.distanceM,
      remainingM,
      progressPct,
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
      velodrome,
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

    let physics = null;
    if (this.route.velodrome || this.route.physics) {
      const aero = TRACK_AERO_PRESETS[this.trackAeroId] || TRACK_AERO_PRESETS.pursuit;
      const vSample = this.route.velodrome
        ? sampleVelodromeAt(this.route.velodrome, this.distanceM)
        : null;
      const gLoad = vSample
        ? computeCornerGLoad(this.currentSpeedMps, vSample.curvatureInvM)
        : 1.0;
      physics = {
        ...this.route.physics,
        cda: this.route.velodrome ? aero.cda : this.route.physics?.cda,
        normalLoadFactor: gLoad,
      };
    }

    this.currentSpeedMps = stepCyclingSpeedMps(
      this.currentSpeedMps,
      this.lastWatts,
      settings.weightKg || 75,
      current.roadGradePct,
      1.0,
      physics
    );
    const speedKmh = this.currentSpeedMps * 3.6;
    const stepM = this.currentSpeedMps;

    if (!this._completed) {
      if (this.route.velodrome) {
        this._advanceVelodromeSecond(stepM);
      } else {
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
    }

    const next = this.getCurrentState();
    if (this._lastElevationM != null && next.elevationM > this._lastElevationM) {
      this.elevationGainM += next.elevationM - this._lastElevationM;
    }
    this._lastElevationM = next.elevationM;

    this.dispatchEffectiveGrade(false);
    return { speedKmh, state: next };
  }

  _advanceVelodromeSecond(stepM) {
    const lapLen = this.route.velodrome.lapLengthM || this.route.totalDistanceM;
    const event = TRACK_EVENTS[this.trackEventId] || TRACK_EVENTS.free;

    this.trackElapsedSec += 1;
    this.totalTrackDistanceM += stepM;
    this._lapWattsSum += this.lastWatts;
    this._lapWattsTicks += 1;

    let prevDist = this.distanceM;
    let remainingStep = stepM;
    let remainingDt = 1.0;

    while (remainingStep > 0 && prevDist + remainingStep >= lapLen) {
      const distToLine = lapLen - prevDist;
      const frac = remainingStep > 0 ? Math.min(1, distToLine / remainingStep) : 1;
      const dtToLine = remainingDt * frac;
      const lapTimeSec = Number(Math.max(0.1, this.lapElapsedSec + dtToLine).toFixed(2));
      const avgWatts = this._lapWattsTicks > 0 ? Math.round(this._lapWattsSum / this._lapWattsTicks) : 0;
      const avgSpeedKmh = Number(((lapLen / lapTimeSec) * 3.6).toFixed(1));

      const completedLap = {
        lap: this.lapNumber,
        timeSec: lapTimeSec,
        avgWatts,
        avgSpeedKmh,
        completedAtDistM: Math.round(this.totalTrackDistanceM - (remainingStep - distToLine)),
      };
      this.lapHistory.push(completedLap);
      this.lastLap = completedLap;
      if (!this.bestLap || completedLap.timeSec < this.bestLap.timeSec) {
        this.bestLap = completedLap;
      }
      this._lapWattsSum = 0;
      this._lapWattsTicks = 0;
      this.onLapComplete(completedLap);

      if (event.targetLaps && this.lapNumber >= event.targetLaps) {
        this.distanceM = 0;
        this.lapElapsedSec = 0;
        this._completed = true;
        audioCues.workoutComplete();
        this.onComplete();
        return;
      }

      this.lapNumber += 1;
      this.lapElapsedSec = 0;
      prevDist = 0;
      remainingStep = Math.max(0, remainingStep - distToLine);
      remainingDt = Math.max(0, remainingDt - dtToLine);

      if (event.targetLaps && this.lapNumber === event.targetLaps && !this._bellRung) {
        this._bellRung = true;
        audioCues.trackBell();
      } else {
        audioCues.lapTick();
      }
    }

    this.distanceM = prevDist + remainingStep;
    this.lapElapsedSec += remainingDt;

    if (event.targetDurationSec) {
      const remSec = event.targetDurationSec - this.trackElapsedSec;
      if (remSec <= 60 && remSec > 0 && !this._bellRung) {
        this._bellRung = true;
        audioCues.trackBell();
      }
      if (this.trackElapsedSec >= event.targetDurationSec) {
        this._completed = true;
        audioCues.workoutComplete();
        this.onComplete();
      }
    }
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
