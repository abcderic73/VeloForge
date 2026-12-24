// ============================================================================
// Structured Workout Player Engine
// Tracks timeline, computes target watts (with ramps & intensity bias),
// triggers countdown beeps, and dispatches target watts to trainer in ERG mode
// ============================================================================

import { expandWorkoutBlocks } from './parser.js';
import { audioCues } from '../utils/audio.js';

export class WorkoutEngine {
  constructor({ getFtp, onTargetChange, onSegmentChange, onComplete } = {}) {
    this.getFtp = getFtp || (() => 250);
    this.onTargetChange = onTargetChange || (() => {});
    this.onSegmentChange = onSegmentChange || (() => {});
    this.onComplete = onComplete || (() => {});

    this.workout = null;
    this.segments = [];
    this.totalDuration = 0;

    this.elapsedSec = 0;
    this.biasPct = 100; // 75%..125% workout intensity scaling
    this.ergEnabled = true;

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
  }

  clear() {
    this.load(null);
  }

  get hasWorkout() {
    return Boolean(this.workout && this.segments.length > 0);
  }

  setBiasPct(pct) {
    this.biasPct = Math.max(70, Math.min(130, Math.round(pct)));
    this._lastDispatchedWatts = null;
    this.dispatchCurrentTarget(true);
  }

  adjustBias(delta) {
    this.setBiasPct(this.biasPct + delta);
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
    };
  }

  /**
   * Advance workout clock by 1 second (called by active ride loop).
   */
  tickSecond() {
    if (!this.hasWorkout || this._completed) return null;

    this.elapsedSec += 1;

    if (this.elapsedSec >= this.totalDuration) {
      this.elapsedSec = this.totalDuration;
      this._completed = true;
      audioCues.workoutComplete();
      this.onComplete();
      return this.getCurrentState();
    }

    const state = this.getCurrentState();

    // Countdown audio cues at 3, 2, 1 seconds left in segment
    if (state.segRemaining <= 3 && state.segRemaining >= 1 && state.nextSegment) {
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
      // If more than 3s into current segment, restart it; otherwise go to previous segment
      if (state.segElapsed > 3) {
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
