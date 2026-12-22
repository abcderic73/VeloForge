// ============================================================================
// Web Bluetooth Standalone Grade Riser / Incline Simulator Driver (FTMS 0x1826)
// For direct-BLE grade simulators (DIY Simcline, standalone FTMS risers, etc.).
// Receives pure road gradient (-10% to +20%) independent of virtual shifting.
// Note: Wahoo KICKR CLIMB and Elite Rizer normally pair directly to the smart
// trainer and receive FTMS Sim Grade (0x11) automatically via FTMSDriver.
// ============================================================================

import { BLE_UUIDS } from '../config.js';
import { BleAutoReconnector } from './reconnect.js';

export class GradeRiserDriver {
  constructor({ onDisconnect, onReconnecting, onReconnect, onLog } = {}) {
    this.onDisconnect = onDisconnect || (() => {});
    this.onReconnecting = onReconnecting || (() => {});
    this.onReconnect = onReconnect || (() => {});
    this.onLog = onLog || (() => {});

    this.device = null;
    this.server = null;
    this.service = null;
    this.controlPoint = null;

    this.connected = false;
    this.reconnecting = false;
    this._manualDisconnect = false;
    this.currentGradePct = 0;

    this._writeQueue = Promise.resolve();
    this._onDisconnectedBound = () => this._handleDisconnect();
    this._onControlResponseBound = (e) => this._parseControlResponse(e.target.value);
    this._reconnector = new BleAutoReconnector({
      label: 'RISER',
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
    return this.device?.name || 'Grade Riser';
  }

  async connect() {
    if (!navigator.bluetooth) {
      throw new Error('Web Bluetooth is not supported in this browser. Use Chrome, Edge, or Brave.');
    }

    if (this.device) this.disconnect();
    this._manualDisconnect = false;
    this._reconnector.cancel();

    this.onLog('[RISER] Opening Bluetooth picker (FTMS 0x1826 Grade Riser)...');

    const device = await navigator.bluetooth.requestDevice({
      filters: [
        { services: [BLE_UUIDS.FTMS_SERVICE] },
        { namePrefix: 'Rizer' },
        { namePrefix: 'Simcline' },
        { namePrefix: 'SIMCLINE' },
        { namePrefix: 'Riser' },
      ],
      optionalServices: [BLE_UUIDS.FTMS_SERVICE],
    });

    this.device = device;
    this.device.addEventListener('gattserverdisconnected', this._onDisconnectedBound);
    this.currentGradePct = 0;
    await this._setupGatt(device);
    return this.name;
  }

  async _setupGatt(device) {
    if (!device) throw new Error('No Bluetooth device handle.');
    this.server = await device.gatt.connect();
    this.service = await this.server.getPrimaryService(BLE_UUIDS.FTMS_SERVICE);
    this.controlPoint = await this.service.getCharacteristic(BLE_UUIDS.FTMS_CONTROL_POINT);

    try {
      this.controlPoint.removeEventListener('characteristicvaluechanged', this._onControlResponseBound);
      this.controlPoint.addEventListener('characteristicvaluechanged', this._onControlResponseBound);
      await this.controlPoint.startNotifications();
    } catch {
      // Some standalone risers accept control writes without indications enabled
    }

    // Request Control (0x00) + Start/Resume (0x07)
    await this._sendCommand(new Uint8Array([0x00]));
    await this._sendCommand(new Uint8Array([0x07]));

    this.connected = true;
    this.reconnecting = false;
    this.onLog(`[RISER] Connected to "${this.name}" — ready for pure road gradient (-10% to +20%).`);
  }

  async setGrade(gradePct) {
    if (!this.connected || !this.controlPoint) return;
    const clamped = Math.max(-10, Math.min(20, Number(Number(gradePct || 0).toFixed(1))));
    this.currentGradePct = clamped;

    // FTMS OpCode 0x11: Set Indoor Bike Simulation Parameters
    const buf = new ArrayBuffer(7);
    const view = new DataView(buf);
    view.setUint8(0, 0x11);
    view.setInt16(1, 0, true);                          // wind speed 0 m/s
    view.setInt16(3, Math.round(clamped * 100), true);  // grade in 0.01% units
    view.setUint8(5, 40);                               // crr 0.0040
    view.setUint8(6, 51);                               // cw 0.51 kg/m
    return this._sendCommand(new Uint8Array(buf));
  }

  async level() {
    if (!this.connected) return;
    this.onLog('[RISER] Leveling riser to 0.0%');
    return this.setGrade(0);
  }

  disconnect() {
    this._manualDisconnect = true;
    this._reconnector.cancel();
    const wasConnected = this.connected && this.controlPoint && this.device?.gatt?.connected;
    if (wasConnected) {
      // Best-effort level back to 0% before releasing GATT
      this.setGrade(0).catch(() => {});
    }
    this.connected = false;
    this.reconnecting = false;
    this.currentGradePct = 0;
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
  }

  _handleDisconnect() {
    this.connected = false;
    if (!this._manualDisconnect && this.device) {
      this._reconnector.start();
      return;
    }
    this.reconnecting = false;
    this.currentGradePct = 0;
    this.onDisconnect();
  }

  _sendCommand(bytes) {
    if (!this.controlPoint || !this.device?.gatt?.connected) {
      return Promise.resolve();
    }
    this._writeQueue = this._writeQueue
      .then(async () => {
        if (!this.controlPoint || !this.device?.gatt?.connected) return;
        await this.controlPoint.writeValueWithResponse(bytes);
      })
      .catch((err) => {
        console.warn('[RISER] Grade write failed:', err);
      });
    return this._writeQueue;
  }

  _parseControlResponse(dv) {
    if (dv.byteLength >= 3 && dv.getUint8(0) === 0x80) {
      const reqOp = dv.getUint8(1);
      const resCode = dv.getUint8(2);
      if (resCode !== 0x01) {
        this.onLog(`[RISER] Control op 0x${reqOp.toString(16)} returned 0x${resCode.toString(16)}`);
      }
    }
  }
}
