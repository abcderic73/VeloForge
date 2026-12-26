// ============================================================================
// Web Audio API Cue Synthesizer (Countdown Beeps & Interval Chimes)
// ============================================================================

class AudioCueEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  ensureContext() {
    if (!this.enabled || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  tone(freq, durationSec, type = 'sine', gainLevel = 0.14, delaySec = 0) {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainLevel, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  countdownTick() {
    this.tone(660, 0.11, 'sine', 0.12);
  }

  shiftClick(isHarder = true) {
    this.tone(isHarder ? 520 : 390, 0.045, 'triangle', 0.08);
  }

  intervalChange(isHarder = true) {
    if (isHarder) {
      this.tone(880, 0.14, 'triangle', 0.16, 0);
      this.tone(1174.66, 0.22, 'triangle', 0.18, 0.13);
    } else {
      this.tone(783.99, 0.14, 'sine', 0.14, 0);
      this.tone(587.33, 0.22, 'sine', 0.14, 0.13);
    }
  }

  workoutComplete() {
    this.tone(523.25, 0.14, 'triangle', 0.15, 0);
    this.tone(659.25, 0.14, 'triangle', 0.15, 0.14);
    this.tone(783.99, 0.14, 'triangle', 0.15, 0.28);
    this.tone(1046.5, 0.35, 'triangle', 0.18, 0.42);
  }

  lapTick() {
    this.tone(880, 0.06, 'sine', 0.09, 0);
  }

  /**
   * Classic metallic velodrome bell (final lap / bell lap cue)
   */
  trackBell() {
    // Two rapid strikes with bright inharmonic partials
    for (const strike of [0, 0.22]) {
      this.tone(1318.5, 0.42, 'sine', 0.16, strike);
      this.tone(2637.0, 0.32, 'triangle', 0.11, strike);
      this.tone(3520.0, 0.22, 'sine', 0.07, strike);
    }
  }
}

export const audioCues = new AudioCueEngine();
