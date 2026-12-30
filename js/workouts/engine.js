// ============================================================================
// Structured Workout Player Engine
// Tracks timeline, computes target watts (with ramps & intensity bias),
// triggers countdown beeps, detects FTP ramp-test exhaustion to transition
// seamlessly into recovery cooldown, and dispatches target watts in ERG mode
// ============================================================================

import { expandWorkoutBlocks } from './parser.js';
import { audioCues } from '../utils/audio.js';

export const RAMP_FAILURE_CONFIG = {
  collapseSec: 5,           // Seconds of pedaling stop / ERG spiral (<35 rpm or <50% target)
  lowPowerSec: 9,           // Seconds of sustained power below 85% target
  lowPowerRatio: 0.85,      // Threshold for failing to hold step target
  recoverPowerRatio: 0.90,  // Threshold to cleanly clear low-power warning
  collapsePowerRatio: 0.50, // Severe power drop threshold
  minCadenceRpm: 35,        // Cadence collapse threshold (when cadence sensor/trainer reports RPM)
  stepGraceSec: 5,          // Grace window at start of a fresh step for ERG flywheel ramp-up
  warningLeadSec: 5,        // Show visual warning when <= N seconds remain before auto-cooldown
  defaultCooldownSec: 300,  // Fallback 5-min cooldown if an imported ramp test omits one
  defaultCooldownStart: 0.45,
  defaultCooldownEnd: 0.35,
};

export function isRampTestWorkout(workout) {
  if (!workout) return false;
  if (workout.id === 'builtin-ramp-test') return true;
  return /\bramp\s*test\b/i.test(String(workout.name || ''));
}

export class WorkoutEngine {
  constructor({ getFtp, onTargetChange, onSegmentChange, onComplete, onRampEnd } = {}) {
    this.getFtp = getFtp || (() => 250);
    this.onTargetChange = onTargetChange || (() => {});
    this.onSegmentChange = onSegmentChange || (() => {});
    this.onComplete = onComplete || (() => {});
    this.onRampEnd = onRampEnd || (() => {});

    this.workout = null;
    this.segments = [];
    this.totalDuration = 0;

    this.elapsedSec = 0;
    this.biasPct = 100; // 70%..130% workout intensity scaling
    this.ergEnabled = true;

    this.isRampTest = false;
    this.rampTestEnded = false;
    this.rampEndReason = null;
    this.rampEstimatedFtp = null;
    this.rampPeak1mWatts = null;

    this._rampStartIndex = 0;
    this._rampCooldownIndex = -1;
    this._rampCollapseSec = 0;
    this._rampLowPowerSec = 0;
    this._seenCadence = false;

    this._lastSegIndex = -1;
    this._lastDispatchedWatts = null;
    this._completed = false;
  }

  load(workout) {
    this.workout = workout;
    this.segments = workout ? expandWorkoutBlocks(workout.blocks) : [];
    this.totalDuration = this.segments.reduce((s, seg) => s + seg.duration, 0);
    this.elapsedSec = 0;
    this.biasPct = 100;
    this._lastSegIndex = -1;
    this._lastDispatchedWatts = null;
    this._completed = false;

    this.isRampTest = isRampTestWorkout(workout);
    this.rampTestEnded = false;
    this.rampEndReason = null;
    this.rampEstimatedFtp = null;
    this.rampPeak1mWatts = null;
    this._rampCollapseSec = 0;
    this._rampLowPowerSec = 0;
    this._seenCadence = false;
    this._detectRampStructure();
  }

  _detectRampStructure() {
    this._rampStartIndex = 0;
    this._rampCooldownIndex = -1;
    if (!this.isRampTest || this.segments.length === 0) return;

    // Leading warmup segment(s)
    let startIdx = 0;
    while (
      startIdx < this.segments.length - 1 &&
      (this.segments[startIdx].type === 'warmup' || /\bwarm\s*up\b/i.test(this.segments[startIdx].label || ''))
    ) {
      startIdx += 1;
    }

    // Trailing cooldown segment(s)
    let cooldownIdx = -1;
    for (let i = this.segments.length - 1; i > startIdx; i--) {
      const seg = this.segments[i];
      if (seg.type === 'cooldown' || /\bcool\s*down\b/i.test(seg.label || '')) {
        cooldownIdx = i;
      } else {
        break;
      }
    }

    this._rampStartIndex = startIdx;
    this._rampCooldownIndex = cooldownIdx;
  }

  /**
   * Restore engine state from a persisted active-ride draft (including
   * truncated ramp-test cooldown segments after auto-end).
   */
  restoreDraftState(draftState = {}) {
    if (Array.isArray(draftState.segments) && draftState.segments.length > 0) {
      this.segments = draftState.segments.map((seg) => ({ ...seg }));
      this.totalDuration = this.segments.reduce((s, seg) => s + seg.duration, 0);
      this._detectRampStructure();
    }
    this.elapsedSec = Math.max(
      0,
      Math.min(Number(draftState.elapsedSec) || 0, this.totalDuration)
    );
    this.biasPct = draftState.biasPct || 100;
    this.ergEnabled = draftState.ergEnabled !== false;
    if (draftState.rampTestEnded) {
      this.rampTestEnded = true;
      this.rampEndReason = draftState.rampEndReason || 'collapse';
      this.rampEstimatedFtp = draftState.rampEstimatedFtp ?? null;
      this.rampPeak1mWatts = draftState.rampPeak1mWatts ?? null;
    }
    const st = this.getCurrentState();
    this._lastSegIndex = st ? st.segIndex : -1;
    this._lastDispatchedWatts = null;
  }

  clear() {
    this.load(null);
  }

  get hasWorkout() {
    return Boolean(this.workout && this.segments.length > 0);
  }

  get isInRampTestPhase() {
    if (!this.hasWorkout || !this.isRampTest || this.rampTestEnded || this._completed) {
      return false;
    }
    const t = Math.min(this.elapsedSec, Math.max(0, this.totalDuration - 0.001));
    let segIndex = this.segments.findIndex((s) => t >= s.startSec && t < s.endSec);
    if (segIndex === -1) segIndex = this.segments.length - 1;
    if (segIndex < this._rampStartIndex) return false;
    if (this._rampCooldownIndex !== -1 && segIndex >= this._rampCooldownIndex) return false;
    return !this.segments[segIndex]?.freeRide;
  }

  setBiasPct(pct) {
    this.biasPct = Math.max(70, Math.min(130, Math.round(pct)));
    this._lastDispatchedWatts = null;
    this.dispatchCurrentTarget(true);
  }

  adjustBias(delta) {
    this.setBiasPct(this.biasPct + delta);
  }

  _buildRampStatus(segIndex, seg) {
    if (!this.isRampTest) return null;
    const activeStep = Boolean(
      !this.rampTestEnded &&
      !this._completed &&
      segIndex >= this._rampStartIndex &&
      (this._rampCooldownIndex === -1 || segIndex < this._rampCooldownIndex) &&
      !seg?.freeRide
    );

    let warningCountdownSec = null;
    let warningReason = null;
    if (activeStep && (this._rampCollapseSec > 0 || this._rampLowPowerSec > 0)) {
      const remCollapse = this._rampCollapseSec > 0
        ? Math.max(0, RAMP_FAILURE_CONFIG.collapseSec - this._rampCollapseSec)
        : Infinity;
      const remLowPower = this._rampLowPowerSec > 0
        ? Math.max(0, RAMP_FAILURE_CONFIG.lowPowerSec - this._rampLowPowerSec)
        : Infinity;
      const rem = Math.min(remCollapse, remLowPower);
      if (rem >= 1 && rem <= RAMP_FAILURE_CONFIG.warningLeadSec) {
        warningCountdownSec = rem;
        warningReason = remCollapse <= remLowPower ? 'collapse' : 'low-power';
      }
    }

    return {
      activeStep,
      ended: this.rampTestEnded,
      endReason: this.rampEndReason,
      estimatedFtp: this.rampEstimatedFtp,
      peak1mWatts: this.rampPeak1mWatts,
      collapseSec: this._rampCollapseSec,
      lowPowerSec: this._rampLowPowerSec,
      warningCountdownSec,
      warningReason,
    };
  }

  getCurrentState() {
    if (!this.hasWorkout) {
      return null;
    }

    const t = Math.min(this.elapsedSec, Math.max(0, this.totalDuration - 0.001));
    let segIndex = this.segments.findIndex((s) => t >= s.startSec && t < s.endSec);
    if (segIndex === -1) segIndex = this.segments.length - 1;

    const seg = this.segments[segIndex];
    const nextSeg = this.segments[segIndex + 1] || null;
    const segElapsed = Math.max(0, this.elapsedSec - seg.startSec);
    const segRemaining = Math.max(0, seg.endSec - this.elapsedSec);
    const progressInSeg = Math.min(1, Math.max(0, segElapsed / Math.max(1, seg.duration)));

    const frac = seg.powerStart + (seg.powerEnd - seg.powerStart) * progressInSeg;
    const ftp = this.getFtp();
    const targetWatts = seg.freeRide
      ? null
      : Math.round(frac * ftp * (this.biasPct / 100));

    const nextTargetWatts = nextSeg && !nextSeg.freeRide
      ? Math.round(nextSeg.powerStart * ftp * (this.biasPct / 100))
      : null;

    return {
      segIndex,
      segment: seg,
      nextSegment: nextSeg,
      segElapsed,
      segRemaining,
      totalElapsed: this.elapsedSec,
      totalRemaining: Math.max(0, this.totalDuration - this.elapsedSec),
      targetFraction: frac * (this.biasPct / 100),
      targetWatts,
      nextTargetWatts,
      completed: this._completed,
      rampTest: this._buildRampStatus(segIndex, seg),
    };
  }

  /**
   * End an active FTP Ramp Test right at the current elapsed second,
   * truncating remaining unstarted ramp steps and splicing the recovery
   * cooldown immediately so ERG drops to easy watts and the live chart
   * stays 1:1 aligned with recorded ride samples.
   */
  endRampTestToCooldown(reason = 'manual') {
    if (!this.isInRampTestPhase) return false;

    const state = this.getCurrentState();
    if (!state) return false;

    const curIdx = state.segIndex;
    const curSeg = state.segment;
    const splitSec = Math.max(0, Math.min(this.elapsedSec, this.totalDuration));

    // Keep all completed segments prior to current step
    const kept = this.segments.slice(0, curIdx).map((s) => ({ ...s }));

    // Truncate the current step right at splitSec (skip if 0s elapsed in this step)
    const segElapsed = Math.max(0, splitSec - curSeg.startSec);
    if (segElapsed > 0) {
      const progress = Math.min(1, segElapsed / Math.max(1, curSeg.duration));
      const powerEnd = Number((curSeg.powerStart + (curSeg.powerEnd - curSeg.powerStart) * progress).toFixed(3));
      kept.push({
        ...curSeg,
        endSec: splitSec,
        duration: segElapsed,
        powerEnd,
      });
    }

    // Grab existing trailing cooldown segment(s), or synthesize a 5-min recovery cooldown
    const rawCooldown = this._rampCooldownIndex !== -1
      ? this.segments.slice(this._rampCooldownIndex)
      : [{
          duration: RAMP_FAILURE_CONFIG.defaultCooldownSec,
          powerStart: RAMP_FAILURE_CONFIG.defaultCooldownStart,
          powerEnd: RAMP_FAILURE_CONFIG.defaultCooldownEnd,
          type: 'cooldown',
          label: 'Cooldown',
          message: 'Spin easy and let your heart rate come down.',
          cadenceTarget: null,
          freeRide: false,
        }];

    let cursor = splitSec;
    const rebasedCooldown = rawCooldown.map((seg, idx) => {
      const dur = Math.max(5, Math.round(seg.duration || RAMP_FAILURE_CONFIG.defaultCooldownSec));
      const out = {
        ...seg,
        startSec: cursor,
        endSec: cursor + dur,
        duration: dur,
        label: seg.label || 'Cooldown',
        message: idx === 0
          ? (seg.message || 'Ramp test complete! Spin easy to recover.')
          : (seg.message || ''),
      };
      cursor += dur;
      return out;
    });

    const cooldownTotalDur = rebasedCooldown.reduce((sum, seg) => sum + seg.duration, 0);
    const newCooldownIndex = kept.length;

    this.segments = [...kept, ...rebasedCooldown];
    this.totalDuration = cursor;
    this._rampCooldownIndex = newCooldownIndex;
    this._lastSegIndex = newCooldownIndex;
    this.rampTestEnded = true;
    this.rampEndReason = reason;
    this._rampCollapseSec = 0;
    this._rampLowPowerSec = 0;

    audioCues.intervalChange(false);
    this.onSegmentChange({
      prevSegment: curSeg,
      nextSegment: rebasedCooldown[0],
      segIndex: newCooldownIndex,
    });
    this.dispatchCurrentTarget(true);
    this.onRampEnd({
      reason,
      elapsedSec: splitSec,
      cooldownDuration: cooldownTotalDur,
      completedSegment: curSeg,
    });

    return true;
  }

  /**
   * Evaluate live power & cadence during an active ramp step and transition
   * automatically into cooldown once exhaustion is detected.
   * Returns true if the test just transitioned into cooldown.
   */
  _evaluateRampFailure(state, telemetry) {
    if (!telemetry?.hasPowerSource) return false;
    if (!state?.rampTest?.activeStep) return false;

    const targetWatts = state.targetWatts || 0;
    if (targetWatts < 40) return false;

    const power = Math.max(0, Number(telemetry.power) || 0);
    const cadence = Math.max(0, Number(telemetry.cadence) || 0);
    if (cadence >= 20) {
      this._seenCadence = true;
    }

    const isPowerCollapse = power < targetWatts * RAMP_FAILURE_CONFIG.collapsePowerRatio;
    const isCadenceCollapse = this._seenCadence && cadence < RAMP_FAILURE_CONFIG.minCadenceRpm;
    const isLowPower = power < targetWatts * RAMP_FAILURE_CONFIG.lowPowerRatio;
    const isRecovered =
      power >= targetWatts * RAMP_FAILURE_CONFIG.recoverPowerRatio &&
      (!this._seenCadence || cadence >= RAMP_FAILURE_CONFIG.minCadenceRpm);

    if (isPowerCollapse || isCadenceCollapse) {
      this._rampCollapseSec += 1;
      this._rampLowPowerSec += 1;
    } else if (isLowPower) {
      this._rampCollapseSec = 0;
      // Grant a brief flywheel ramp-up grace period at the start of a fresh step
      // unless the rider was already failing to meet power on the previous step.
      if (state.segElapsed >= RAMP_FAILURE_CONFIG.stepGraceSec || this._rampLowPowerSec > 0) {
        this._rampLowPowerSec += 1;
      }
    } else if (isRecovered) {
      this._rampCollapseSec = 0;
      this._rampLowPowerSec = 0;
    } else {
      // Borderline (85%..90% target): clear collapse immediately and gently ease low-power timer
      this._rampCollapseSec = 0;
      this._rampLowPowerSec = Math.max(0, this._rampLowPowerSec - 1);
    }

    if (
      this._rampCollapseSec >= RAMP_FAILURE_CONFIG.collapseSec ||
      this._rampLowPowerSec >= RAMP_FAILURE_CONFIG.lowPowerSec
    ) {
      const reason = this._rampCollapseSec >= RAMP_FAILURE_CONFIG.collapseSec
        ? (isCadenceCollapse && !isPowerCollapse ? 'cadence' : 'collapse')
        : 'low-power';
      this.endRampTestToCooldown(reason);
      return true;
    }

    return false;
  }

  /**
   * Advance workout clock by 1 second (called by active ride loop).
   * Optional telemetry: { power, cadence, hasPowerSource }.
   */
  tickSecond(telemetry = null) {
    if (!this.hasWorkout || this._completed) return null;

    // Observe cadence even during warmup so we know whether a cadence sensor/trainer reports RPM
    if (telemetry && Number(telemetry.cadence) >= 20) {
      this._seenCadence = true;
    }

    this.elapsedSec += 1;

    if (this.elapsedSec >= this.totalDuration) {
      this.elapsedSec = this.totalDuration;
      this._completed = true;
      this._rampCollapseSec = 0;
      this._rampLowPowerSec = 0;
      audioCues.workoutComplete();
      this.onComplete();
      return this.getCurrentState();
    }

    let state = this.getCurrentState();

    // Evaluate ramp-test exhaustion during active ramp steps
    if (this.isRampTest && state.rampTest?.activeStep && telemetry) {
      const didEndRamp = this._evaluateRampFailure(state, telemetry);
      if (didEndRamp) {
        return this.getCurrentState();
      }
      // Recompute state so rampTest warning countdown reflects this tick's counters
      state = this.getCurrentState();
    } else if (this.isRampTest && !this.rampTestEnded && this._rampCooldownIndex !== -1 && state.segIndex >= this._rampCooldownIndex) {
      // Rider completed every single ramp step and entered cooldown naturally
      this.rampTestEnded = true;
      this.rampEndReason = 'completed-steps';
      this._rampCollapseSec = 0;
      this._rampLowPowerSec = 0;
      const prevSeg = this._lastSegIndex >= 0 ? this.segments[this._lastSegIndex] : null;
      this.onRampEnd({
        reason: 'completed-steps',
        elapsedSec: this.elapsedSec,
        cooldownDuration: state.totalRemaining,
        completedSegment: prevSeg,
      });
      state = this.getCurrentState();
    }

    // Countdown audio cues at 3, 2, 1 seconds left in segment (or ramp-failure warning)
    const segCountdown = state.segRemaining <= 3 && state.segRemaining >= 1 && Boolean(state.nextSegment);
    const rampWarningTick = state.rampTest?.warningCountdownSec != null && state.rampTest.warningCountdownSec <= 3;
    if (segCountdown || rampWarningTick) {
      audioCues.countdownTick();
    }

    // Segment transition chime + lap callback
    if (state.segIndex !== this._lastSegIndex) {
      if (this._lastSegIndex !== -1) {
        const prev = this.segments[this._lastSegIndex];
        const isHarder = state.segment.powerStart >= prev.powerEnd;
        audioCues.intervalChange(isHarder);
        this.onSegmentChange({ prevSegment: prev, nextSegment: state.segment, segIndex: state.segIndex });
      }
      this._lastSegIndex = state.segIndex;
    }

    this.dispatchCurrentTarget(false);
    return state;
  }

  dispatchCurrentTarget(force = false) {
    if (!this.hasWorkout || !this.ergEnabled) return;
    const state = this.getCurrentState();
    if (!state) return;

    if (state.segment.freeRide) {
      if (this._lastDispatchedWatts !== 'freeride' || force) {
        this._lastDispatchedWatts = 'freeride';
        this.onTargetChange({ freeRide: true, targetWatts: null });
      }
      return;
    }

    if (force || this._lastDispatchedWatts !== state.targetWatts) {
      this._lastDispatchedWatts = state.targetWatts;
      this.onTargetChange({ freeRide: false, targetWatts: state.targetWatts });
    }
  }

  skipInterval(direction = 1) {
    if (!this.hasWorkout) return;
    const state = this.getCurrentState();
    if (!state) return;

    this._rampCollapseSec = 0;
    this._rampLowPowerSec = 0;

    if (direction > 0) {
      const next = this.segments[state.segIndex + 1];
      if (next) {
        const prev = state.segment;
        this.elapsedSec = next.startSec;
        this._lastSegIndex = state.segIndex + 1;
        this.onSegmentChange({ prevSegment: prev, nextSegment: next, segIndex: state.segIndex + 1 });
        this.dispatchCurrentTarget(true);
      }
    } else {
      // If ramp test already transitioned into cooldown, restart cooldown rather than backing into truncated steps
      if (this.rampTestEnded && this._rampCooldownIndex !== -1 && state.segIndex === this._rampCooldownIndex) {
        this.elapsedSec = state.segment.startSec;
      } else if (state.segElapsed > 3) {
        this.elapsedSec = state.segment.startSec;
      } else if (state.segIndex > 0) {
        const prev = state.segment;
        const target = this.segments[state.segIndex - 1];
        this.elapsedSec = target.startSec;
        this._lastSegIndex = state.segIndex - 1;
        this.onSegmentChange({ prevSegment: prev, nextSegment: target, segIndex: state.segIndex - 1 });
      } else {
        this.elapsedSec = 0;
      }
      this.dispatchCurrentTarget(true);
    }
  }
}
