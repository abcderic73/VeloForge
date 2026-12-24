// ============================================================================
// Unified Device Manager (Real BLE Sensors + Virtual Trainer Simulator)
// Handles priority routing (e.g., standalone PM > trainer power, HRM > trainer HR)
// ============================================================================

import { DEFAULT_CONTROLLER_BUTTON_MAP } from '../config.js';
import { FTMSDriver } from './ftms.js';
import { HeartRateDriver, CyclingPowerDriver, CSCDriver } from './sensors.js';
import { ZwiftControllerDriver } from './zwiftController.js';
import { GradeRiserDriver } from './riser.js';
import { VirtualTrainerSimulator } from './simulator.js';
import { estimateSpeedKmh, computePowerMatchOffset } from '../utils/metrics.js';

export class DeviceManager {
  constructor({ getSettings, onTelemetry, onStatusChange, onButtonAction, onToast } = {}) {
    this.getSettings = getSettings || (() => ({}));
    this.onTelemetry = onTelemetry || (() => {});
    this.onStatusChange = onStatusChange || (() => {});
    this.onButtonAction = onButtonAction || (() => {});
    this.onToast = onToast || (() => {});

    this.mode = 'erg'; // 'erg' | 'resistance' | 'sim'
    this.targetPower = 150;
    this.resistancePct = 25;
    this.gradePct = 0;
    this.passiveMode = false;
    this.powerMatchOffset = 0;
    this.bleLogs = [];
    this._lastControllerEvents = new Map();
    this._controllerDedupeMs = 150;

    // Latest raw readings by source
    this.sources = {
      trainer: { power: null, cadence: null, speedKmh: null, hr: null, updatedAt: 0 },
      hr:      { hr: null, updatedAt: 0 },
      power:   { power: null, cadence: null, balanceRight: null, updatedAt: 0 },
      csc:     { speedKmh: null, cadence: null, updatedAt: 0 },
      sim:     { power: null, cadence: null, hr: null, speedKmh: null, balanceRight: null, updatedAt: 0 },
    };

    // Unified merged telemetry
    this.telemetry = {
      power: 0,
      hr: 0,
      cadence: 0,
      speedKmh: 0,
      balanceRight: null,
      powerSource: null,
      hrSource: null,
      cadenceSource: null,
    };

    // Drivers
    const log = (msg) => this.addLog(msg);

    this.trainer = new FTMSDriver({
      onData: (d) => this._ingest('trainer', d),
      onReconnecting: ({ attempt }) => {
        if (attempt === 1) this.onToast('Smart Trainer signal lost — reconnecting…', 'info');
        this._emitStatus();
      },
      onReconnect: () => {
        this.onToast(`Smart Trainer (${this.trainer.name}) reconnected!`, 'success');
        this._reapplyTrainerTarget();
        this._emitStatus();
      },
      onDisconnect: () => {
        this.onToast('Smart Trainer disconnected.', 'error');
        this._emitStatus();
      },
      onStatus: (msg) => this.onToast(msg, 'info'),
      onLog: log,
    });

    this.hrMonitor = new HeartRateDriver({
      onData: (d) => this._ingest('hr', d),
      onReconnecting: ({ attempt }) => {
        if (attempt === 1) this.onToast('Heart Rate Monitor signal lost — reconnecting…', 'info');
        this._emitStatus();
      },
      onReconnect: () => {
        this.onToast(`Heart Rate Monitor (${this.hrMonitor.name}) reconnected!`, 'success');
        this._emitStatus();
      },
      onDisconnect: () => {
        this.onToast('Heart Rate Monitor disconnected.', 'error');
        this._emitStatus();
      },
      onLog: log,
    });

    this.powerMeter = new CyclingPowerDriver({
      onData: (d) => this._ingest('power', d),
      onReconnecting: ({ attempt }) => {
        if (attempt === 1) this.onToast('Power Meter signal lost — reconnecting…', 'info');
        this._emitStatus();
      },
      onReconnect: () => {
        this.onToast(`Power Meter (${this.powerMeter.name}) reconnected!`, 'success');
        this._emitStatus();
      },
      onDisconnect: () => {
        this.onToast('Power Meter disconnected.', 'error');
        this._emitStatus();
      },
      onLog: log,
    });

    this.cscSensor = new CSCDriver({
      onData: (d) => this._ingest('csc', d),
      onReconnecting: ({ attempt }) => {
        if (attempt === 1) this.onToast('Speed/Cadence sensor signal lost — reconnecting…', 'info');
        this._emitStatus();
      },
      onReconnect: () => {
        this.onToast(`Speed/Cadence sensor (${this.cscSensor.name}) reconnected!`, 'success');
        this._emitStatus();
      },
      onDisconnect: () => {
        this.onToast('Speed/Cadence sensor disconnected.', 'error');
        this._emitStatus();
      },
      onLog: log,
      getWheelCircumferenceMm: () => this.getSettings().wheelCircumferenceMm || 2105,
    });

    this.shifter = new ZwiftControllerDriver({
      label: 'CLICK-1',
      onButton: (ev) => this._handleControllerButton(ev),
      onReconnecting: ({ attempt }) => {
        if (attempt === 1) this.onToast('Zwift Click signal lost — reconnecting…', 'info');
        this._emitStatus();
      },
      onReconnect: () => {
        this.onToast('Zwift Click reconnected!', 'success');
        this._emitStatus();
      },
      onDisconnect: () => {
        this.onToast('Zwift Click disconnected.', 'error');
        this._emitStatus();
      },
      onLog: log,
    });

    this.shifter2 = new ZwiftControllerDriver({
      label: 'CLICK-2',
      onButton: (ev) => this._handleControllerButton(ev),
      onReconnecting: ({ attempt }) => {
        if (attempt === 1) this.onToast('2nd Zwift Click pod signal lost — reconnecting…', 'info');
        this._emitStatus();
      },
      onReconnect: () => {
        this.onToast('2nd Zwift Click pod reconnected!', 'success');
        this._emitStatus();
      },
      onDisconnect: () => {
        this.onToast('2nd Zwift Click pod disconnected.', 'error');
        this._emitStatus();
      },
      onLog: log,
    });

    this.riser = new GradeRiserDriver({
      onReconnecting: ({ attempt }) => {
        if (attempt === 1) this.onToast('Grade Riser signal lost — reconnecting…', 'info');
        this._emitStatus();
      },
      onReconnect: () => {
        this.onToast('Grade Riser reconnected!', 'success');
        if (this.mode === 'sim') {
          this.riser.setGrade(this.gradePct).catch(() => {});
        }
        this._emitStatus();
      },
      onDisconnect: () => {
        this.onToast('Grade Riser disconnected.', 'error');
        this._emitStatus();
      },
      onLog: log,
    });

    // Cleanly release GATT connections on tab close/reload so Windows doesn't leave stale locks
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', () => {
        try {
          this.trainer.disconnect();
          this.hrMonitor.disconnect();
          this.powerMeter.disconnect();
          this.cscSensor.disconnect();
          this.shifter.disconnect();
          this.shifter2.disconnect();
          this.riser.disconnect();
        } catch {}
      });
    }

    this.simulator = new VirtualTrainerSimulator({
      getSettings: () => this.getSettings(),
      onData: (d) => this._ingest('sim', d),
    });
  }

  addLog(msg) {
    const ts = new Date().toLocaleTimeString();
    this.bleLogs.push(`${ts} ${msg}`);
    if (this.bleLogs.length > 60) this.bleLogs.shift();
    console.log('[VeloForge BLE]', msg);
  }

  get isWebBluetoothSupported() {
    return Boolean(navigator.bluetooth);
  }

  async setPassiveMode(enabled) {
    this.passiveMode = Boolean(enabled);
    await this.trainer.setPassiveMode(this.passiveMode);
    this._emitStatus();
  }

  /**
   * Deduplicate bridged dual-pod Zwift Click v2 packets (where the left pod relays
   * right-pod buttons at the same instant) and resolve user-customized button mappings.
   */
  _handleControllerButton(ev, now = Date.now()) {
    const key = ev?.buttonName || String(ev?.rawMask ?? '');
    const prev = this._lastControllerEvents.get(key) || 0;
    if (now - prev < this._controllerDedupeMs) {
      this.addLog(`[CLICK] Ignored bridged duplicate ${key} from ${ev.label || 'pod'} (${now - prev}ms)`);
      return false;
    }
    this._lastControllerEvents.set(key, now);

    const customMap = this.getSettings?.()?.controllerButtonMap;
    let resolvedAction = ev.action;
    if (customMap && Object.prototype.hasOwnProperty.call(customMap, key)) {
      resolvedAction = customMap[key];
    } else if (Object.prototype.hasOwnProperty.call(DEFAULT_CONTROLLER_BUTTON_MAP, key)) {
      resolvedAction = DEFAULT_CONTROLLER_BUTTON_MAP[key];
    }

    this.onButtonAction({
      ...ev,
      action: resolvedAction,
      defaultAction: ev.action,
    });
    return true;
  }

  isPowerMatchActive() {
    const enabled = Boolean(this.getSettings?.()?.powerMatch);
    return enabled
      && this.mode === 'erg'
      && !this.passiveMode
      && this.trainer.connected
      && this.powerMeter.connected;
  }

  /**
   * Called at 1Hz during ERG rides to smoothly offset the FTMS trainer target
   * so the standalone Power Meter matches the desired target wattage.
   */
  updatePowerMatch() {
    if (!this.isPowerMatchActive()) {
      if (this.powerMatchOffset !== 0) {
        this.powerMatchOffset = 0;
      }
      return;
    }
    if (!this._isFresh('trainer') || !this._isFresh('power')) return;
    const pmPower = this.sources.power.power;
    const trainerPower = this.sources.trainer.power;
    if (pmPower == null || trainerPower == null || pmPower < 30 || trainerPower < 30) return;

    const next = computePowerMatchOffset({
      pmPower,
      trainerPower,
      currentOffset: this.powerMatchOffset,
      maxOffset: 50,
      alpha: 0.25,
    });
    if (Math.abs(next - this.powerMatchOffset) >= 2) {
      this.powerMatchOffset = next;
      const effectiveWatts = Math.max(40, Math.round(this.targetPower + this.powerMatchOffset));
      this.trainer.setTargetPower(effectiveWatts).catch(() => {});
    }
  }

  _reapplyTrainerTarget() {
    if (!this.trainer.connected || this.passiveMode) return;
    if (this.mode === 'erg') {
      const offset = this.isPowerMatchActive() ? this.powerMatchOffset : 0;
      this.trainer.setTargetPower(Math.max(40, Math.round(this.targetPower + offset))).catch(() => {});
    } else if (this.mode === 'resistance') {
      this.trainer.setResistancePct(this.resistancePct).catch(() => {});
    } else if (this.mode === 'sim') {
      this.trainer.setSimGrade(this.gradePct).catch(() => {});
    }
  }

  getStatus() {
    return {
      trainer: {
        connected: this.trainer.connected,
        reconnecting: this.trainer.reconnecting,
        name: this.trainer.name,
        hasControl: this.trainer.hasControl,
        passive: this.passiveMode,
        simulated: !this.trainer.connected && this.simulator.running,
      },
      hr:      { connected: this.hrMonitor.connected, reconnecting: this.hrMonitor.reconnecting, name: this.hrMonitor.name, simulated: !this.hrMonitor.connected && this.simulator.running },
      power:   { connected: this.powerMeter.connected, reconnecting: this.powerMeter.reconnecting, name: this.powerMeter.name, simulated: false },
      csc:     { connected: this.cscSensor.connected, reconnecting: this.cscSensor.reconnecting, name: this.cscSensor.name, simulated: false },
      shifter: {
        connected: this.shifter.connected || this.shifter2.connected,
        reconnecting: this.shifter.reconnecting || this.shifter2.reconnecting,
        primaryConnected: this.shifter.connected,
        secondConnected: this.shifter2.connected,
        name: this.shifter.connected ? this.shifter.name : this.shifter2.name,
        secondName: this.shifter2.name,
        batteryPct: this.shifter.batteryPct ?? this.shifter2.batteryPct,
        lastButton: this.shifter.lastActionAt >= this.shifter2.lastActionAt ? this.shifter.lastButton : this.shifter2.lastButton,
        lastActionAt: Math.max(this.shifter.lastActionAt, this.shifter2.lastActionAt),
      },
      riser: {
        connected: this.riser.connected,
        reconnecting: this.riser.reconnecting,
        name: this.riser.name,
        gradePct: this.riser.currentGradePct,
      },
      passiveMode: this.passiveMode,
      powerMatchActive: this.isPowerMatchActive(),
      powerMatchOffset: this.powerMatchOffset,
      simulatorRunning: this.simulator.running,
      connectedCount: [this.trainer, this.hrMonitor, this.powerMeter, this.cscSensor, this.shifter, this.shifter2, this.riser].filter((d) => d.connected).length,
      hasAnySource:
        this.trainer.connected ||
        this.hrMonitor.connected ||
        this.powerMeter.connected ||
        this.cscSensor.connected ||
        this.simulator.running,
    };
  }

  async connect(type) {
    const map = {
      trainer: this.trainer,
      hr: this.hrMonitor,
      power: this.powerMeter,
      csc: this.cscSensor,
      shifter: this.shifter,
      shifter2: this.shifter2,
      riser: this.riser,
    };
    const driver = map[type];
    if (!driver) return;
    const name = type === 'trainer'
      ? await driver.connect({ passiveMode: this.passiveMode })
      : await driver.connect();
    // If real trainer connects, automatically stop simulator if running
    if (type === 'trainer' && this.simulator.running) {
      this.simulator.stop();
    }
    this.onToast(`Connected to ${name}`, 'success');
    this._emitStatus();
    return name;
  }

  disconnect(type) {
    if (type === 'shifter') {
      this.shifter.disconnect();
      this.shifter2.disconnect();
      this._emitStatus();
      return;
    }
    const map = {
      trainer: this.trainer,
      hr: this.hrMonitor,
      power: this.powerMeter,
      csc: this.cscSensor,
      shifter2: this.shifter2,
      riser: this.riser,
    };
    const driver = map[type];
    if (!driver) return;
    driver.disconnect();
    if (this.sources[type]) {
      this.sources[type] = { updatedAt: 0 };
      this._recomputeTelemetry();
    }
    this._emitStatus();
  }

  toggleSimulator(forceState) {
    const next = typeof forceState === 'boolean' ? forceState : !this.simulator.running;
    if (next) {
      this.simulator.start();
      // Sync current trainer control target into simulator
      if (this.mode === 'erg') this.simulator.setTargetPower(this.targetPower);
      else if (this.mode === 'resistance') this.simulator.setResistancePct(this.resistancePct);
      else this.simulator.setSimGrade(this.gradePct);
      this.onToast('Virtual Trainer Simulator started — ready to ride!', 'info');
    } else {
      this.simulator.stop();
      this.sources.sim = { updatedAt: 0 };
      this._recomputeTelemetry();
      this.onToast('Virtual Trainer Simulator stopped.', 'info');
    }
    this._emitStatus();
    return this.simulator.running;
  }

  // ---- Trainer Control Commands (dispatches to real FTMS trainer and/or simulator) ----
  async setTargetPower(watts) {
    this.mode = 'erg';
    this.targetPower = Math.max(0, Math.round(watts));
    if (this.trainer.connected && !this.passiveMode) {
      const offset = this.isPowerMatchActive() ? this.powerMatchOffset : 0;
      await this.trainer.setTargetPower(Math.max(0, Math.round(this.targetPower + offset)));
    }
    if (this.riser.connected && this.riser.currentGradePct !== 0) {
      await this.riser.level();
    }
    if (this.simulator.running) {
      this.simulator.setTargetPower(this.targetPower);
    }
  }

  async setResistancePct(pct) {
    this.mode = 'resistance';
    this.resistancePct = Math.max(0, Math.min(100, Math.round(pct)));
    if (this.trainer.connected && !this.passiveMode) {
      await this.trainer.setResistancePct(this.resistancePct);
    }
    if (this.riser.connected && this.riser.currentGradePct !== 0) {
      await this.riser.level();
    }
    if (this.simulator.running) {
      this.simulator.setResistancePct(this.resistancePct);
    }
  }

  async setSimGrade(gradePct, { riserGradePct } = {}) {
    this.mode = 'sim';
    this.gradePct = Math.max(-15, Math.min(20, Number(gradePct.toFixed(1))));
    if (this.trainer.connected && !this.passiveMode) {
      await this.trainer.setSimGrade(this.gradePct);
    }
    if (this.riser.connected) {
      const targetRiser = typeof riserGradePct === 'number' ? riserGradePct : this.gradePct;
      await this.riser.setGrade(targetRiser);
    }
    if (this.simulator.running) {
      this.simulator.setSimGrade(this.gradePct);
    }
  }

  async levelRiser() {
    if (this.mode === 'sim' && this.trainer.connected && !this.passiveMode) {
      this.gradePct = 0;
      await this.trainer.setSimGrade(0);
    }
    if (this.riser.connected) {
      await this.riser.level();
    }
    if (this.mode === 'sim' && this.simulator.running) {
      this.simulator.setSimGrade(0);
    }
  }

  _ingest(sourceKey, data) {
    this.sources[sourceKey] = {
      ...this.sources[sourceKey],
      ...data,
      updatedAt: Date.now(),
    };
    this._recomputeTelemetry();
  }

  _isFresh(sourceKey) {
    const ts = this.sources[sourceKey]?.updatedAt || 0;
    return Date.now() - ts < 5000;
  }

  _recomputeTelemetry() {
    const s = this.sources;
    const settings = this.getSettings();

    // Priority for Power: Standalone Power Meter > FTMS Trainer > Simulator
    let power = 0;
    let powerSource = null;
    if (this.powerMeter.connected && this._isFresh('power') && s.power.power != null) {
      power = s.power.power;
      powerSource = 'Power Meter';
    } else if (this.trainer.connected && this._isFresh('trainer') && s.trainer.power != null) {
      power = s.trainer.power;
      powerSource = 'Smart Trainer';
    } else if (this.simulator.running && this._isFresh('sim') && s.sim.power != null) {
      power = s.sim.power;
      powerSource = 'Simulator';
    }

    // Priority for HR: Dedicated HRM > FTMS Trainer HR > Simulator
    let hr = 0;
    let hrSource = null;
    if (this.hrMonitor.connected && this._isFresh('hr') && s.hr.hr != null) {
      hr = s.hr.hr;
      hrSource = 'HR Monitor';
    } else if (this.trainer.connected && this._isFresh('trainer') && s.trainer.hr != null) {
      hr = s.trainer.hr;
      hrSource = 'Smart Trainer';
    } else if (this.simulator.running && this._isFresh('sim') && s.sim.hr != null) {
      hr = s.sim.hr;
      hrSource = 'Simulator';
    }

    // Priority for Cadence: CSC > Power Meter > FTMS Trainer > Simulator
    let cadence = 0;
    let cadenceSource = null;
    if (this.cscSensor.connected && this._isFresh('csc') && s.csc.cadence != null) {
      cadence = s.csc.cadence;
      cadenceSource = 'CSC Sensor';
    } else if (this.powerMeter.connected && this._isFresh('power') && s.power.cadence != null) {
      cadence = s.power.cadence;
      cadenceSource = 'Power Meter';
    } else if (this.trainer.connected && this._isFresh('trainer') && s.trainer.cadence != null) {
      cadence = s.trainer.cadence;
      cadenceSource = 'Smart Trainer';
    } else if (this.simulator.running && this._isFresh('sim') && s.sim.cadence != null) {
      cadence = s.sim.cadence;
      cadenceSource = 'Simulator';
    }

    // Speed calculation:
    // - 'virtual' (default): gear-independent physics from watts + rider weight + grade
    //   (ideal for Zwift Cog / ERG workouts; falls back to wheel/trainer speed if no power source).
    // - 'sensor': raw CSC wheel speed > FTMS trainer flywheel speed > Simulator > physics fallback.
    const speedSource = settings.speedSource || 'virtual';
    let speedKmh = 0;
    if (speedSource === 'virtual' && powerSource !== null) {
      const grade = this.mode === 'sim' ? this.gradePct : 0;
      speedKmh = power > 0 ? estimateSpeedKmh(power, settings.weightKg || 75, grade) : 0;
    } else if (this.cscSensor.connected && this._isFresh('csc') && s.csc.speedKmh != null) {
      speedKmh = s.csc.speedKmh;
    } else if (this.trainer.connected && this._isFresh('trainer') && s.trainer.speedKmh != null && s.trainer.speedKmh > 0) {
      speedKmh = s.trainer.speedKmh;
    } else if (this.simulator.running && this._isFresh('sim') && s.sim.speedKmh != null) {
      speedKmh = s.sim.speedKmh;
    } else if (power > 0) {
      const grade = this.mode === 'sim' ? this.gradePct : 0;
      speedKmh = estimateSpeedKmh(power, settings.weightKg || 75, grade);
    }

    // Pedal balance if available
    let balanceRight = null;
    if (this.powerMeter.connected && s.power.balanceRight != null) {
      balanceRight = s.power.balanceRight;
    } else if (this.simulator.running && s.sim.balanceRight != null) {
      balanceRight = s.sim.balanceRight;
    }

    this.telemetry = {
      power,
      hr,
      cadence,
      speedKmh,
      balanceRight,
      powerSource,
      hrSource,
      cadenceSource,
    };

    this.onTelemetry(this.telemetry);
  }

  _emitStatus() {
    this.onStatusChange(this.getStatus());
  }
}
