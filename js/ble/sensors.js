// ============================================================================
// Web Bluetooth Sensor Drivers:
//  - Heart Rate Monitor (0x180D / 0x2A37)
//  - Cycling Power Meter (0x1818 / 0x2A63)
//  - Cycling Speed & Cadence Sensor (0x1816 / 0x2A5B)
// ============================================================================

import { BLE_UUIDS } from '../config.js';
import { BleAutoReconnector } from './reconnect.js';

function toHex(dv) {
  const arr = [];
  for (let i = 0; i < dv.byteLength; i++) {
    arr.push(dv.getUint8(i).toString(16).padStart(2, '0'));
  }
  return arr.join(' ');
}

// ---- Heart Rate Monitor ----
export class HeartRateDriver {
  constructor({ onData, onDisconnect, onReconnecting, onReconnect, onLog } = {}) {
    this.device = null;
    this.server = null;
    this.service = null;
    this.characteristic = null; // MUST retain strong ref so Chrome GC never stops notifications
    this.connected = false;
    this.reconnecting = false;
    this._manualDisconnect = false;
    this.packetCount = 0;
    this.onData = onData || (() => {});
    this.onDisconnect = onDisconnect || (() => {});
    this.onReconnecting = onReconnecting || (() => {});
    this.onReconnect = onReconnect || (() => {});
    this.onLog = onLog || (() => {});
    this._onDisconnectedBound = () => this._handleDisconnect();
    this._onCharBound = (e) => this._parse(e.target.value);
    this._reconnector = new BleAutoReconnector({
      label: 'HR',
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
    return this.device?.name || 'Heart Rate Monitor';
  }

  async connect() {
    if (!navigator.bluetooth) {
      throw new Error('Web Bluetooth is not supported in this browser.');
    }

    // Clean up any previous handle
    if (this.device) this.disconnect();
    this._manualDisconnect = false;
    this._reconnector.cancel();

    this.onLog('[HR] Opening Bluetooth device picker (service 0x180D)...');
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_UUIDS.HR_SERVICE] }],
      optionalServices: [BLE_UUIDS.HR_SERVICE, 0x180f], // Heart Rate + Battery
    });

    this.device = device;
    this.packetCount = 0;
    this.device.addEventListener('gattserverdisconnected', this._onDisconnectedBound);
    await this._setupGatt(device);
    return this.name;
  }

  async _setupGatt(device) {
    if (!device) throw new Error('No Bluetooth device handle.');
    this.onLog(`[HR] Selected "${device.name || device.id}". Connecting GATT...`);
    this.server = await device.gatt.connect();
    this.onLog('[HR] GATT connected. Discovering Heart Rate service (0x180D)...');

    this.service = await this.server.getPrimaryService(BLE_UUIDS.HR_SERVICE);
    this.characteristic = await this.service.getCharacteristic(BLE_UUIDS.HR_MEASUREMENT);

    // Register listener BEFORE starting notifications AND retain reference on `this`
    this.characteristic.removeEventListener('characteristicvaluechanged', this._onCharBound);
    this.characteristic.addEventListener('characteristicvaluechanged', this._onCharBound);

    this.onLog('[HR] Subscribing to HR Measurement notifications (0x2A37)...');
    await this.characteristic.startNotifications();
    this.connected = true;
    this.reconnecting = false;
    this.onLog('[HR] Subscribed! Waiting for heartbeat packets from strap...');
  }

  disconnect() {
    this._manualDisconnect = true;
    this._reconnector.cancel();
    this.connected = false;
    this.reconnecting = false;
    if (this.characteristic) {
      try {
        this.characteristic.removeEventListener('characteristicvaluechanged', this._onCharBound);
        this.characteristic.stopNotifications().catch(() => {});
      } catch {
        // ignore
      }
    }
    if (this.device) {
      this.device.removeEventListener('gattserverdisconnected', this._onDisconnectedBound);
      if (this.device.gatt?.connected) this.device.gatt.disconnect();
    }
    this.characteristic = null;
    this.service = null;
    this.server = null;
    this.device = null;
  }

  _handleDisconnect() {
    this.connected = false;
    this.onLog('[HR] GATT disconnected');
    if (!this._manualDisconnect && this.device) {
      this._reconnector.start();
      return;
    }
    this.reconnecting = false;
    this.onDisconnect();
  }

  _parse(dv) {
    if (!dv || dv.byteLength < 2) return;
    const flags = dv.getUint8(0);
    const is16Bit = (flags & 0x01) !== 0;
    const contactSupported = (flags & 0x04) !== 0;
    const contactDetected = !contactSupported || (flags & 0x02) !== 0;

    const hr = is16Bit && dv.byteLength >= 3 ? dv.getUint16(1, true) : dv.getUint8(1);
    this.packetCount += 1;

    if (this.packetCount <= 3 || this.packetCount % 30 === 0) {
      this.onLog(
        `[HR] Packet #${this.packetCount}: ${hr} bpm | contact=${contactSupported ? (contactDetected ? 'YES' : 'NO') : 'n/a'} | raw=[${toHex(dv)}]`
      );
    }

    if (hr >= 0 && hr < 245) {
      this.onData({
        hr,
        contactSupported,
        contactDetected,
        packetCount: this.packetCount,
      });
    }
  }
}

// ---- Standalone Cycling Power Meter ----
export class CyclingPowerDriver {
  constructor({ onData, onDisconnect, onReconnecting, onReconnect, onLog } = {}) {
    this.device = null;
    this.server = null;
    this.service = null;
    this.characteristic = null; // Retain strong reference
    this.connected = false;
    this.reconnecting = false;
    this._manualDisconnect = false;
    this.packetCount = 0;
    this.onData = onData || (() => {});
    this.onDisconnect = onDisconnect || (() => {});
    this.onReconnecting = onReconnecting || (() => {});
    this.onReconnect = onReconnect || (() => {});
    this.onLog = onLog || (() => {});
    this._lastCrankRevs = null;
    this._lastCrankTime = null;
    this._staleCrankCount = 0;

    this._onDisconnectedBound = () => this._handleDisconnect();
    this._onCharBound = (e) => this._parse(e.target.value);
    this._reconnector = new BleAutoReconnector({
      label: 'PWR',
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
    return this.device?.name || 'Power Meter';
  }

  async connect() {
    if (!navigator.bluetooth) {
      throw new Error('Web Bluetooth is not supported in this browser.');
    }
    if (this.device) this.disconnect();
    this._manualDisconnect = false;
    this._reconnector.cancel();

    this.onLog('[PWR] Opening Bluetooth picker (service 0x1818)...');
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_UUIDS.CPS_SERVICE] }],
    });
    this.device = device;
    this.packetCount = 0;
    this.device.addEventListener('gattserverdisconnected', this._onDisconnectedBound);
    await this._setupGatt(device);
    return this.name;
  }

  async _setupGatt(device) {
    if (!device) throw new Error('No Bluetooth device handle.');
    this.server = await device.gatt.connect();
    this.service = await this.server.getPrimaryService(BLE_UUIDS.CPS_SERVICE);
    this.characteristic = await this.service.getCharacteristic(BLE_UUIDS.CPS_MEASUREMENT);
    this.characteristic.removeEventListener('characteristicvaluechanged', this._onCharBound);
    this.characteristic.addEventListener('characteristicvaluechanged', this._onCharBound);
    await this.characteristic.startNotifications();
    this.connected = true;
    this.reconnecting = false;
    this._lastCrankRevs = null;
    this._lastCrankTime = null;
    this.onLog(`[PWR] Subscribed to "${device.name || 'Power Meter'}" (0x2A63).`);
  }

  disconnect() {
    this._manualDisconnect = true;
    this._reconnector.cancel();
    this.connected = false;
    this.reconnecting = false;
    if (this.characteristic) {
      try {
        this.characteristic.removeEventListener('characteristicvaluechanged', this._onCharBound);
      } catch {}
    }
    if (this.device) {
      this.device.removeEventListener('gattserverdisconnected', this._onDisconnectedBound);
      if (this.device.gatt?.connected) this.device.gatt.disconnect();
    }
    this.characteristic = null;
    this.service = null;
    this.server = null;
    this.device = null;
  }

  _handleDisconnect() {
    this.connected = false;
    this.onLog('[PWR] GATT disconnected');
    if (!this._manualDisconnect && this.device) {
      this._reconnector.start();
      return;
    }
    this.reconnecting = false;
    this.onDisconnect();
  }

  _parse(dv) {
    if (!dv || dv.byteLength < 4) return;
    const flags = dv.getUint16(0, true);
    const power = Math.max(0, dv.getInt16(2, true));
    let offset = 4;
    this.packetCount += 1;
    const out = { power, packetCount: this.packetCount };

    // Bit 0: Pedal Power Balance Present (uint8, 0.5%)
    if ((flags & 0x0001) !== 0 && offset + 1 <= dv.byteLength) {
      const balancePct = dv.getUint8(offset) * 0.5;
      const isRightRef = (flags & 0x0002) !== 0;
      out.balanceRight = isRightRef ? balancePct : 100 - balancePct;
      offset += 1;
    }
    // Bit 2: Accumulated Torque Present (uint16)
    if ((flags & 0x0004) !== 0 && offset + 2 <= dv.byteLength) {
      offset += 2;
    }
    // Bit 4: Wheel Revolution Data Present (uint32 + uint16)
    if ((flags & 0x0010) !== 0 && offset + 6 <= dv.byteLength) {
      offset += 6;
    }
    // Bit 5: Crank Revolution Data Present (uint16 revs + uint16 1/1024s)
    if ((flags & 0x0020) !== 0 && offset + 4 <= dv.byteLength) {
      const revs = dv.getUint16(offset, true);
      const time = dv.getUint16(offset + 2, true);
      if (this._lastCrankRevs !== null) {
        const dRevs = (revs - this._lastCrankRevs + 65536) % 65536;
        const dTime = (time - this._lastCrankTime + 65536) % 65536;
        if (dRevs > 0 && dTime > 0) {
          const rpm = (dRevs / (dTime / 1024)) * 60;
          if (rpm >= 0 && rpm <= 220) {
            out.cadence = Math.round(rpm);
          }
          this._staleCrankCount = 0;
        } else {
          this._staleCrankCount++;
          if (this._staleCrankCount >= 3) out.cadence = 0;
        }
      }
      this._lastCrankRevs = revs;
      this._lastCrankTime = time;
    }

    this.onData(out);
  }
}

// ---- Speed & Cadence Sensor (CSC) ----
export class CSCDriver {
  constructor({ onData, onDisconnect, onReconnecting, onReconnect, onLog, getWheelCircumferenceMm } = {}) {
    this.device = null;
    this.server = null;
    this.service = null;
    this.characteristic = null; // Retain strong reference
    this.connected = false;
    this.reconnecting = false;
    this._manualDisconnect = false;
    this.packetCount = 0;
    this.onData = onData || (() => {});
    this.onDisconnect = onDisconnect || (() => {});
    this.onReconnecting = onReconnecting || (() => {});
    this.onReconnect = onReconnect || (() => {});
    this.onLog = onLog || (() => {});
    this.getWheelCircumferenceMm = getWheelCircumferenceMm || (() => 2105);

    this._lastWheelRevs = null;
    this._lastWheelTime = null;
    this._lastCrankRevs = null;
    this._lastCrankTime = null;
    this._staleWheel = 0;
    this._staleCrank = 0;

    this._onDisconnectedBound = () => this._handleDisconnect();
    this._onCharBound = (e) => this._parse(e.target.value);
    this._reconnector = new BleAutoReconnector({
      label: 'CSC',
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
    return this.device?.name || 'Speed / Cadence';
  }

  async connect() {
    if (!navigator.bluetooth) {
      throw new Error('Web Bluetooth is not supported in this browser.');
    }
    if (this.device) this.disconnect();
    this._manualDisconnect = false;
    this._reconnector.cancel();

    this.onLog('[CSC] Opening Bluetooth picker (service 0x1816)...');
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_UUIDS.CSC_SERVICE] }],
    });
    this.device = device;
    this.packetCount = 0;
    this.device.addEventListener('gattserverdisconnected', this._onDisconnectedBound);
    await this._setupGatt(device);
    return this.name;
  }

  async _setupGatt(device) {
    if (!device) throw new Error('No Bluetooth device handle.');
    this.server = await device.gatt.connect();
    this.service = await this.server.getPrimaryService(BLE_UUIDS.CSC_SERVICE);
    this.characteristic = await this.service.getCharacteristic(BLE_UUIDS.CSC_MEASUREMENT);
    this.characteristic.removeEventListener('characteristicvaluechanged', this._onCharBound);
    this.characteristic.addEventListener('characteristicvaluechanged', this._onCharBound);
    await this.characteristic.startNotifications();
    this.connected = true;
    this.reconnecting = false;
    this._lastWheelRevs = null;
    this._lastCrankRevs = null;
    this.onLog(`[CSC] Subscribed to "${device.name || 'CSC Sensor'}" (0x2A5B).`);
  }

  disconnect() {
    this._manualDisconnect = true;
    this._reconnector.cancel();
    this.connected = false;
    this.reconnecting = false;
    if (this.characteristic) {
      try {
        this.characteristic.removeEventListener('characteristicvaluechanged', this._onCharBound);
      } catch {}
    }
    if (this.device) {
      this.device.removeEventListener('gattserverdisconnected', this._onDisconnectedBound);
      if (this.device.gatt?.connected) this.device.gatt.disconnect();
    }
    this.characteristic = null;
    this.service = null;
    this.server = null;
    this.device = null;
  }

  _handleDisconnect() {
    this.connected = false;
    this.onLog('[CSC] GATT disconnected');
    if (!this._manualDisconnect && this.device) {
      this._reconnector.start();
      return;
    }
    this.reconnecting = false;
    this.onDisconnect();
  }

  _parse(dv) {
    if (!dv || dv.byteLength < 1) return;
    const flags = dv.getUint8(0);
    let offset = 1;
    this.packetCount += 1;
    const out = { packetCount: this.packetCount };

    // Bit 0: Wheel Revolution Data (uint32 revs, uint16 time in 1/1024s)
    if ((flags & 0x01) !== 0 && offset + 6 <= dv.byteLength) {
      const revs = dv.getUint32(offset, true);
      const time = dv.getUint16(offset + 4, true);
      offset += 6;
      if (this._lastWheelRevs !== null) {
        const dRevs = revs >= this._lastWheelRevs ? revs - this._lastWheelRevs : 0;
        const dTime = (time - this._lastWheelTime + 65536) % 65536;
        if (dRevs > 0 && dTime > 0) {
          const distMeters = dRevs * (this.getWheelCircumferenceMm() / 1000);
          const speedMps = distMeters / (dTime / 1024);
          out.speedKmh = Math.min(110, speedMps * 3.6);
          this._staleWheel = 0;
        } else {
          this._staleWheel++;
          if (this._staleWheel >= 3) out.speedKmh = 0;
        }
      }
      this._lastWheelRevs = revs;
      this._lastWheelTime = time;
    }

    // Bit 1: Crank Revolution Data (uint16 revs, uint16 time in 1/1024s)
    if ((flags & 0x02) !== 0 && offset + 4 <= dv.byteLength) {
      const revs = dv.getUint16(offset, true);
      const time = dv.getUint16(offset + 2, true);
      if (this._lastCrankRevs !== null) {
        const dRevs = (revs - this._lastCrankRevs + 65536) % 65536;
        const dTime = (time - this._lastCrankTime + 65536) % 65536;
        if (dRevs > 0 && dTime > 0) {
          const rpm = (dRevs / (dTime / 1024)) * 60;
          if (rpm >= 0 && rpm <= 220) out.cadence = Math.round(rpm);
          this._staleCrank = 0;
        } else {
          this._staleCrank++;
          if (this._staleCrank >= 3) out.cadence = 0;
        }
      }
      this._lastCrankRevs = revs;
      this._lastCrankTime = time;
    }

    if (Object.keys(out).length > 1) {
      this.onData(out);
    }
  }
}
