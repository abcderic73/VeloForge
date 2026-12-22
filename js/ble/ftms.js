// ============================================================================
// Web Bluetooth FTMS (Fitness Machine Service 0x1826) Smart Trainer Driver
// Supports Wahoo, Tacx, Elite, Saris, JetBlack, Stages, and standard FTMS units
// ============================================================================

import { BLE_UUIDS } from '../config.js';
import { BleAutoReconnector } from './reconnect.js';

export class FTMSDriver {
  constructor({ onData, onDisconnect, onReconnecting, onReconnect, onStatus, onLog } = {}) {
    this.device = null;
    this.server = null;
    this.service = null;
    this.controlPoint = null;
    this.indoorBikeData = null;
    this.onData = onData || (() => {});
    this.onDisconnect = onDisconnect || (() => {});
    this.onReconnecting = onReconnecting || (() => {});
    this.onReconnect = onReconnect || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onLog = onLog || (() => {});

    this.connected = false;
    this.reconnecting = false;
    this._manualDisconnect = false;
    this.hasControl = false;
    this.passiveMode = false;
    this.resistanceRange = { min: 0, max: 100, step: 1 };
    this.powerRange = { min: 0, max: 2000, step: 1 };

    this._writeQueue = Promise.resolve();
    this._onDisconnectedBound = () => this._handleDisconnect();
    this._onBikeDataBound = (e) => this._parseIndoorBikeData(e.target.value);
    this._onControlResponseBound = (e) => this._parseControlResponse(e.target.value);

    this._reconnector = new BleAutoReconnector({
      label: 'FTMS',
      attemptConnect: () => this._setupGatt(this.device),
      onAttempt: (info) => {
        this.reconnecting = true;
        this.onReconnecting(info);
      },
      onSuccess: () => {
        this.reconnecting = false;
        this.onReconnect();
      },
      onGiveUp: () => {
        this.reconnecting = false;
        this.onDisconnect();
      },
      onLog: (msg) => this.onLog(msg),
    });
  }

  get name() {
    return this.device?.name || 'Smart Trainer';
  }

  async connect({ passiveMode = false } = {}) {
    if (!navigator.bluetooth) {
      throw new Error('Web Bluetooth is not supported in this browser. Use Chrome, Edge, or Brave.');
    }

    if (this.device) this.disconnect();
    this._manualDisconnect = false;
    this._reconnector.cancel();

    this.passiveMode = Boolean(passiveMode);
    this.onLog(`[FTMS] Opening Bluetooth picker (service 0x1826, mode=${this.passiveMode ? 'READ-ONLY' : 'CONTROL'})...`);

    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_UUIDS.FTMS_SERVICE] }],
      optionalServices: [
        BLE_UUIDS.FTMS_SERVICE,
        BLE_UUIDS.CPS_SERVICE,
        BLE_UUIDS.HR_SERVICE,
      ],
    });

    this.device = device;
    this.device.addEventListener('gattserverdisconnected', this._onDisconnectedBound);
    await this._setupGatt(device);
    return this.name;
  }

  async _setupGatt(device) {
    if (!device) throw new Error('No Bluetooth device handle.');
    this.server = await device.gatt.connect();
    this.service = await this.server.getPrimaryService(BLE_UUIDS.FTMS_SERVICE);
    const service = this.service;
    this.onLog(`[FTMS] Connected to "${device.name || 'Smart Trainer'}"`);

    // Optional supported ranges
    try {
      const resChar = await service.getCharacteristic(BLE_UUIDS.SUPPORTED_RESISTANCE_RANGE);
      const dv = await resChar.readValue();
      if (dv.byteLength >= 6) {
        this.resistanceRange = {
          min: dv.getInt16(0, true) * 0.1,
          max: dv.getInt16(2, true) * 0.1,
          step: Math.max(0.1, dv.getUint16(4, true) * 0.1),
        };
      }
    } catch {
      // Optional characteristic
    }

    try {
      const pwrChar = await service.getCharacteristic(BLE_UUIDS.SUPPORTED_POWER_RANGE);
      const dv = await pwrChar.readValue();
      if (dv.byteLength >= 6) {
        this.powerRange = {
          min: dv.getInt16(0, true),
          max: dv.getInt16(2, true),
          step: Math.max(1, dv.getUint16(4, true)),
        };
      }
    } catch {
      // Optional characteristic
    }

    // Subscribe to Indoor Bike Data (0x2AD2)
    this.indoorBikeData = await service.getCharacteristic(BLE_UUIDS.INDOOR_BIKE_DATA);
    this.indoorBikeData.removeEventListener('characteristicvaluechanged', this._onBikeDataBound);
    this.indoorBikeData.addEventListener('characteristicvaluechanged', this._onBikeDataBound);
    await this.indoorBikeData.startNotifications();

    // Subscribe to Fitness Machine Control Point (0x2AD9) ONLY when not in Passive Dual-Record Mode
    if (this.passiveMode) {
      this.hasControl = false;
      this.controlPoint = null;
      this.onLog('[FTMS] Passive Dual-Record Mode ON — read-only telemetry (skipping Request Control so Zwift keeps control).');
    } else {
      await this._acquireControl();
    }

    this.connected = true;
    this.reconnecting = false;
  }

  async _acquireControl() {
    if (!this.service || this.passiveMode) return;
    try {
      this.controlPoint = await this.service.getCharacteristic(BLE_UUIDS.FTMS_CONTROL_POINT);
      this.controlPoint.removeEventListener('characteristicvaluechanged', this._onControlResponseBound);
      this.controlPoint.addEventListener('characteristicvaluechanged', this._onControlResponseBound);
      await this.controlPoint.startNotifications();

      // Request Control (0x00) then Start/Resume (0x07)
      await this._sendCommand(new Uint8Array([0x00]));
      await this._sendCommand(new Uint8Array([0x07]));
      this.hasControl = true;
      this.onLog('[FTMS] Acquired FTMS trainer control (ERG / Resistance / Sim ready).');
    } catch (err) {
      this.hasControl = false;
      this.onLog(`[FTMS] Read-only fallback (control unavailable: ${err.message})`);
      this.onStatus(`Connected (read-only FTMS control unavailable: ${err.message})`);
    }
  }

  async setPassiveMode(enabled) {
    this.passiveMode = Boolean(enabled);
    if (this.passiveMode) {
      this.hasControl = false;
      if (this.connected) {
        this.onLog('[FTMS] Switched to Passive Dual-Record Mode — no control commands will be sent.');
      }
    } else if (this.connected && !this.hasControl && this.service) {
      await this._acquireControl();
    }
  }

  disconnect() {
    this._manualDisconnect = true;
    this._reconnector.cancel();
    this.connected = false;
    this.reconnecting = false;
    this.hasControl = false;
    if (this.indoorBikeData) {
      try { this.indoorBikeData.removeEventListener('characteristicvaluechanged', this._onBikeDataBound); } catch {}
    }
    if (this.controlPoint) {
      try { this.controlPoint.removeEventListener('characteristicvaluechanged', this._onControlResponseBound); } catch {}
    }
    if (this.device) {
      this.device.removeEventListener('gattserverdisconnected', this._onDisconnectedBound);
      if (this.device.gatt?.connected) {
        this.device.gatt.disconnect();
      }
    }
    this.device = null;
    this.server = null;
    this.service = null;
    this.controlPoint = null;
    this.indoorBikeData = null;
  }

  _handleDisconnect() {
    this.connected = false;
    this.hasControl = false;
    if (!this._manualDisconnect && this.device) {
      this._reconnector.start();
      return;
    }
    this.reconnecting = false;
    this.onDisconnect();
  }

  _sendCommand(bytes) {
    if (this.passiveMode || !this.controlPoint || !this.device?.gatt?.connected) {
      return Promise.resolve();
    }
    this._writeQueue = this._writeQueue
      .then(async () => {
        if (!this.controlPoint || !this.device?.gatt?.connected) return;
        await this.controlPoint.writeValueWithResponse(bytes);
      })
      .catch((err) => {
        console.warn('[FTMS] Control write failed:', err);
      });
    return this._writeQueue;
  }

  /**
   * ERG Mode: Set Target Power in Watts (OpCode 0x05, sint16 LE)
   */
  async setTargetPower(watts) {
    const clamped = Math.max(
      this.powerRange.min,
      Math.min(this.powerRange.max, Math.round(watts))
    );
    const buf = new ArrayBuffer(3);
    const view = new DataView(buf);
    view.setUint8(0, 0x05);
    view.setInt16(1, clamped, true);
    return this._sendCommand(new Uint8Array(buf));
  }

  /**
   * Resistance Mode: Set Target Resistance 0..100% mapped to trainer range (OpCode 0x04)
   */
  async setResistancePct(pct) {
    const clampedPct = Math.max(0, Math.min(100, pct));
    const mapped =
      this.resistanceRange.min +
      (clampedPct / 100) * (this.resistanceRange.max - this.resistanceRange.min);
    const raw = Math.max(0, Math.min(255, Math.round(mapped * 10)));
    return this._sendCommand(new Uint8Array([0x04, raw]));
  }

  /**
   * Sim / Slope Mode: Set Indoor Bike Simulation Parameters (OpCode 0x11)
   * gradePct: -20.0 to +25.0 %
   */
  async setSimGrade(gradePct, crr = 0.004, cw = 0.51, windSpeedMps = 0) {
    const clampedGrade = Math.max(-20, Math.min(25, gradePct));
    const buf = new ArrayBuffer(7);
    const view = new DataView(buf);
    view.setUint8(0, 0x11);
    view.setInt16(1, Math.round(windSpeedMps * 1000), true); // 0.001 m/s
    view.setInt16(3, Math.round(clampedGrade * 100), true);  // 0.01 %
    view.setUint8(5, Math.round(crr * 10000));               // 0.0001
    view.setUint8(6, Math.round(cw * 100));                  // 0.01 kg/m
    return this._sendCommand(new Uint8Array(buf));
  }

  _parseControlResponse(dv) {
    if (dv.byteLength >= 3 && dv.getUint8(0) === 0x80) {
      const reqOp = dv.getUint8(1);
      const resCode = dv.getUint8(2);
      if (resCode !== 0x01) {
        console.warn(`[FTMS] Control op 0x${reqOp.toString(16)} returned code 0x${resCode.toString(16)}`);
      }
    }
  }

  /**
   * Parse FTMS Indoor Bike Data (0x2AD2) per Bluetooth SIG FTMS 1.0 specification.
   */
  _parseIndoorBikeData(dv) {
    if (dv.byteLength < 2) return;
    const flags = dv.getUint16(0, true);
    let offset = 2;
    const out = {};

    // Bit 0 = More Data (0 means Instantaneous Speed IS present)
    if ((flags & 0x0001) === 0 && offset + 2 <= dv.byteLength) {
      out.speedKmh = dv.getUint16(offset, true) * 0.01;
      offset += 2;
    }
    // Bit 1 = Average Speed Present
    if ((flags & 0x0002) !== 0 && offset + 2 <= dv.byteLength) {
      offset += 2;
    }
    // Bit 2 = Instantaneous Cadence Present (0.5 rpm resolution)
    if ((flags & 0x0004) !== 0 && offset + 2 <= dv.byteLength) {
      out.cadence = Math.round(dv.getUint16(offset, true) * 0.5);
      offset += 2;
    }
    // Bit 3 = Average Cadence Present
    if ((flags & 0x0008) !== 0 && offset + 2 <= dv.byteLength) {
      offset += 2;
    }
    // Bit 4 = Total Distance Present (uint24 meters)
    if ((flags & 0x0010) !== 0 && offset + 3 <= dv.byteLength) {
      offset += 3;
    }
    // Bit 5 = Resistance Level Present (sint16)
    if ((flags & 0x0020) !== 0 && offset + 2 <= dv.byteLength) {
      out.resistance = dv.getInt16(offset, true);
      offset += 2;
    }
    // Bit 6 = Instantaneous Power Present (sint16 watts)
    if ((flags & 0x0040) !== 0 && offset + 2 <= dv.byteLength) {
      out.power = Math.max(0, dv.getInt16(offset, true));
      offset += 2;
    }
    // Bit 7 = Average Power Present
    if ((flags & 0x0080) !== 0 && offset + 2 <= dv.byteLength) {
      offset += 2;
    }
    // Bit 8 = Expended Energy Present (2+2+1 bytes)
    if ((flags & 0x0100) !== 0 && offset + 5 <= dv.byteLength) {
      offset += 5;
    }
    // Bit 9 = Heart Rate Present (uint8 bpm)
    if ((flags & 0x0200) !== 0 && offset + 1 <= dv.byteLength) {
      const hr = dv.getUint8(offset);
      if (hr > 0) out.hr = hr;
      offset += 1;
    }

    this.onData(out);
  }
}
