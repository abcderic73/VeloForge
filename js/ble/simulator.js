// ============================================================================
// Virtual Smart Trainer & Sensor Simulator
// Realistic ERG flywheel ramp, Resistance/Sim grade physics, and HR drift model
// ============================================================================

import { estimateSpeedKmh } from '../utils/metrics.js';

export class VirtualTrainerSimulator {
  constructor({ onData, getSettings } = {}) {
    this.onData = onData || (() => {});
    this.getSettings = getSettings || (() => ({ ftp: 250, weightKg: 75, maxHr: 190, restingHr: 55 }));

    this.running = false;
    this._timer = null;

    // Trainer control mode state
    this.mode = 'erg'; // 'erg' | 'resistance' | 'sim'
    this.targetPower = 150;
    this.resistancePct = 25;
    this.gradePct = 0;

    // Rider simulation inputs (adjustable from UI)
    this.baseCadence = 88;    // rpm
    this.riderEffort = 1.0;   // multiplier (0.0 to 1.5) for resistance/sim modes or coasting

    // Internal smoothed physiological/mechanical states
    this._currentPower = 0;
    this._currentHr = 68;
    this._currentCadence = 0;
    this._phase = 0;
  }

  start() {
    if (this.running) return;
    this.running = true;
    const settings = this.getSettings();
    this._currentHr = Math.max(settings.restingHr + 15, 72);
    this._currentPower = Math.max(90, Math.round(settings.ftp * 0.5));
    this._currentCadence = this.baseCadence;

    this._timer = setInterval(() => this._tick(), 500);
    this._tick();
  }

  stop() {
    this.running = false;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  setTargetPower(watts) {
    this.mode = 'erg';
    this.targetPower = Math.max(0, watts);
  }

  setResistancePct(pct) {
    this.mode = 'resistance';
    this.resistancePct = Math.max(0, Math.min(100, pct));
  }

  setSimGrade(gradePct) {
    this.mode = 'sim';
    this.gradePct = Math.max(-15, Math.min(20, gradePct));
  }

  setRiderControls({ cadence, effort } = {}) {
    if (typeof cadence === 'number') this.baseCadence = Math.max(0, Math.min(130, cadence));
    if (typeof effort === 'number') this.riderEffort = Math.max(0, Math.min(1.6, effort));
  }

  _tick() {
    const settings = this.getSettings();
    const ftp = settings.ftp || 250;
    const weightKg = settings.weightKg || 75;
    const maxHr = settings.maxHr || 190;
    const restingHr = settings.restingHr || 55;

    this._phase += 0.35;
    const noise = (Math.random() - 0.5) * 2; // -1..1

    // Cadence with small natural cadence micro-variation (scaled down gently at low RPM)
    const jitterScale = Math.min(1, this.baseCadence / 40);
    const desiredCadence = this.baseCadence <= 0
      ? 0
      : Math.max(1, this.baseCadence + (Math.sin(this._phase * 0.7) * 1.8 + noise * 1.2) * jitterScale);
    this._currentCadence += (desiredCadence - this._currentCadence) * 0.35;
    if (desiredCadence === 0 && this._currentCadence < 0.6) {
      this._currentCadence = 0;
    }

    // Target instantaneous mechanical watts depending on trainer mode
    let desiredPower = 0;
    if (this.baseCadence <= 0 || this._currentCadence < 5) {
      desiredPower = 0;
    } else if (this.mode === 'erg') {
      // ERG mode holds targetPower (scaled only if user drops cadence to 0)
      desiredPower = this.targetPower + noise * Math.max(2, this.targetPower * 0.015);
    } else if (this.mode === 'resistance') {
      // Resistance mode: power scales with resistance% and cadence^1.5
      const cadFactor = Math.pow(this._currentCadence / 85, 1.45);
      desiredPower = (45 + this.resistancePct * 3.8) * cadFactor * this.riderEffort + noise * 4;
    } else {
      // Sim / Grade mode: steeper climbs increase torque/power naturally
      const gradeFactor = 1 + Math.max(-0.4, this.gradePct * 0.075);
      const cadFactor = Math.pow(this._currentCadence / 85, 1.3);
      desiredPower = ftp * 0.68 * gradeFactor * cadFactor * this.riderEffort + noise * 5;
    }

    desiredPower = Math.max(0, desiredPower);
    // Realistic flywheel inertia (~1.5-2s response)
    this._currentPower += (desiredPower - this._currentPower) * 0.42;

    // Physiological heart rate model (lags behind power changes realistically)
    const intensity = Math.min(1.35, this._currentPower / Math.max(100, ftp));
    const hrReserve = maxHr - restingHr;
    const targetHr = restingHr + hrReserve * Math.min(0.98, 0.22 + intensity * 0.68);
    // HR climbs faster than it recovers, with ~20s time constant
    const hrAlpha = targetHr > this._currentHr ? 0.032 : 0.022;
    this._currentHr += (targetHr - this._currentHr) * hrAlpha + noise * 0.35;

    const power = Math.round(Math.max(0, this._currentPower));
    const cadence = Math.round(Math.max(0, this._currentCadence));
    const hr = Math.round(Math.max(restingHr, Math.min(maxHr, this._currentHr)));
    const gradeForSpeed = this.mode === 'sim' ? this.gradePct : 0;
    const speedKmh = estimateSpeedKmh(power, weightKg, gradeForSpeed);

    this.onData({
      power,
      cadence,
      hr,
      speedKmh,
      balanceRight: Number((50 + Math.sin(this._phase * 0.3) * 1.4).toFixed(1)),
    });
  }
}
