// ============================================================================
// Web Bluetooth Zwift Click (v1 & v2) / Zwift Ride Controller Driver
// Supports both modern 16-bit service (0xFC82) and legacy 128-bit service
// (00000001-19ca-4651-86e5-fa29dcdd09d1), decodes both 0x23 (Click v2 / Ride)
// and 0x37 (Click v1) protobuf button packets, and logs raw hex frames to the
// BLE Diagnostics Log for effortless hardware verification.
// ============================================================================

import { BLE_UUIDS } from '../config.js';
import { BleAutoReconnector } from './reconnect.js';

const RIDE_ON_BYTES = new Uint8Array([0x52, 0x69, 0x64, 0x65, 0x4f, 0x6e]); // "RideOn"

// Standard Zwift Ride / Click v2 active-low button bitmap (opcode 0x23, field 1)
// Note: bits are 0 when pressed and 1 when released.
const V2_BUTTON_BITS = [
  { mask: 0x00001, name: 'LEFT',       action: 'frontRing' },
  { mask: 0x00002, name: 'UP',         action: 'shiftUp' },
  { mask: 0x00004, name: 'RIGHT',      action: 'frontRing' },
  { mask: 0x00008, name: 'DOWN',       action: 'shiftDown' },
  { mask: 0x00010, name: 'A',          action: 'frontRing' },
  { mask: 0x00020, name: 'B',          action: 'shiftDown' },
  { mask: 0x00040, name: 'Y',          action: 'shiftUp' },
  { mask: 0x00080, name: 'Z',          action: 'pause' },
  { mask: 0x00100, name: 'SHFT_UP_L',  action: 'shiftDown' },
  { mask: 0x00200, name: 'SHFT_DN_L',  action: 'shiftDown' },
  { mask: 0x00400, name: 'POWERUP_L',  action: 'frontRing' },
  { mask: 0x00800, name: 'ONOFF_L',    action: 'pause' },
  { mask: 0x01000, name: 'SHFT_UP_R',  action: 'shiftUp' },
  { mask: 0x02000, name: 'SHFT_DN_R',  action: 'shiftDown' },
  { mask: 0x04000, name: 'POWERUP_R',  action: 'frontRing' },
  { mask: 0x08000, name: 'ONOFF_R',    action: 'pause' },
];

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
}

/**
 * Decode a minimal Protobuf wire buffer into { fieldNumber: value } for varints.
 * Avoids any external protobuf dependency.
 */
function parseProtobufVarints(bytes, startOffset = 0) {
  const fields = {};
  let i = startOffset;
  while (i < bytes.length) {
    // Read tag varint
    let tag = 0;
    let shift = 0;
    while (i < bytes.length) {
      const b = bytes[i++];
      tag |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    const fieldNum = tag >>> 3;
    const wireType = tag & 0x07;

    if (wireType === 0) {
      // Varint (unsigned 32-bit safe using BigInt for high-bit active-low masks)
      let val = 0n;
      let vShift = 0n;
      while (i < bytes.length) {
        const b = bytes[i++];
        val |= BigInt(b & 0x7f) << vShift;
        if ((b & 0x80) === 0) break;
        vShift += 7n;
      }
      fields[fieldNum] = Number(val & 0xffffffffn) >>> 0;
    } else if (wireType === 2) {
      // Length-delimited — skip cleanly
      let len = 0;
      let lShift = 0;
      while (i < bytes.length) {
        const b = bytes[i++];
        len |= (b & 0x7f) << lShift;
        if ((b & 0x80) === 0) break;
        lShift += 7;
      }
      i += len;
    } else if (wireType === 5) {
      i += 4;
    } else if (wireType === 1) {
      i += 8;
    } else {
      break;
    }
  }
  return fields;
}

export class ZwiftControllerDriver {
  constructor({ label = 'Click', onButton, onDisconnect, onReconnecting, onReconnect, onLog } = {}) {
    this.label = label;
    this.onButton = onButton || (() => {});
    this.onDisconnect = onDisconnect || (() => {});
    this.onReconnecting = onReconnecting || (() => {});
    this.onReconnect = onReconnect || (() => {});
    this.onLog = onLog || (() => {});

    this.device = null;
    this.server = null;
    this.service = null;
    this.asyncChar = null;
    this.syncRxChar = null;
    this.syncTxChar = null;

    this.connected = false;
    this.reconnecting = false;
    this._manualDisconnect = false;
    this.batteryPct = null;
    this.lastButton = null;
    this.lastActionAt = 0;
    this.packetCount = 0;

    // Edge-detection state so holding a button triggers only once
    this._v2IdleMask = null;
    this._v2PrevMask = null;
    this._v1PrevUp = false;
    this._v1PrevDown = false;

    this._onDisconnectedBound = () => this._handleDisconnect();
    this._onAsyncBound = (e) => this._handleAsyncPacket(e.target.value);
    this._onSyncTxBound = (e) => this._handleSyncTx(e.target.value);

    this._reconnector = new BleAutoReconnector({
      label: this.label,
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
    return this.device?.name || 'Zwift Click';
  }

  async connect() {
    if (!navigator.bluetooth) {
      throw new Error('Web Bluetooth is not supported in this browser. Use Chrome, Edge, or Brave.');
    }

    if (this.device) this.disconnect();
    this._manualDisconnect = false;
    this._reconnector.cancel();

    this.onLog(`[${this.label}] Opening Bluetooth picker (0xFC82 / Zwift Click)...`);

    const device = await navigator.bluetooth.requestDevice({
      filters: [
        { services: [BLE_UUIDS.ZWIFT_SERVICE_V2] },
        { services: [BLE_UUIDS.ZWIFT_SERVICE_V1] },
        { namePrefix: 'Zwift' },
      ],
      optionalServices: [
        BLE_UUIDS.ZWIFT_SERVICE_V2,
        BLE_UUIDS.ZWIFT_SERVICE_V1,
        BLE_UUIDS.BATTERY_SERVICE,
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
    this.onLog(`[${this.label}] GATT connected to "${device.name || 'Zwift Controller'}"`);

    // Try modern 16-bit service (0xFC82) first, then fall back to legacy 128-bit service
    let service = null;
    try {
      service = await this.server.getPrimaryService(BLE_UUIDS.ZWIFT_SERVICE_V2);
      this.onLog(`[${this.label}] Found Zwift service 0xFC82`);
    } catch {
      service = await this.server.getPrimaryService(BLE_UUIDS.ZWIFT_SERVICE_V1);
      this.onLog(`[${this.label}] Found legacy Zwift service (00000001-...)`);
    }
    this.service = service;

    // Reset state
    this.packetCount = 0;
    this._v2IdleMask = null;
    this._v2PrevMask = null;
    this._v1PrevUp = false;
    this._v1PrevDown = false;

    // Subscribe to Sync TX (0004 - Indicate) for handshake responses
    try {
      this.syncTxChar = await service.getCharacteristic(BLE_UUIDS.ZWIFT_SYNC_TX_CHAR);
      this.syncTxChar.removeEventListener('characteristicvaluechanged', this._onSyncTxBound);
      this.syncTxChar.addEventListener('characteristicvaluechanged', this._onSyncTxBound);
      await this.syncTxChar.startNotifications();
      this.onLog(`[${this.label}] Subscribed to Sync TX (0004)`);
    } catch (err) {
      this.onLog(`[${this.label}] Sync TX (0004) skipped: ${err.message}`);
    }

    // Subscribe to Async notifications (0002 - Notify) for button presses
    this.asyncChar = await service.getCharacteristic(BLE_UUIDS.ZWIFT_ASYNC_CHAR);
    this.asyncChar.removeEventListener('characteristicvaluechanged', this._onAsyncBound);
    this.asyncChar.addEventListener('characteristicvaluechanged', this._onAsyncBound);
    await this.asyncChar.startNotifications();
    this.onLog(`[${this.label}] Subscribed to button stream (0002)`);

    // Send "RideOn" handshake to Sync RX (0003)
    try {
      this.syncRxChar = await service.getCharacteristic(BLE_UUIDS.ZWIFT_SYNC_RX_CHAR);
      if (this.syncRxChar.properties?.writeWithoutResponse) {
        await this.syncRxChar.writeValueWithoutResponse(RIDE_ON_BYTES);
      } else {
        await this.syncRxChar.writeValueWithResponse(RIDE_ON_BYTES);
      }
      this.onLog(`[${this.label}] Sent "RideOn" handshake to 0003`);
    } catch (err) {
      this.onLog(`[${this.label}] Handshake write warning: ${err.message}`);
    }

    // Optional battery readout
    this.batteryPct = null;
    try {
      const batSvc = await this.server.getPrimaryService(BLE_UUIDS.BATTERY_SERVICE);
      const batChar = await batSvc.getCharacteristic(BLE_UUIDS.BATTERY_LEVEL);
      const dv = await batChar.readValue();
      if (dv.byteLength >= 1) {
        this.batteryPct = dv.getUint8(0);
        this.onLog(`[${this.label}] Battery: ${this.batteryPct}%`);
      }
    } catch {
      // Optional service
    }

    this.connected = true;
    this.reconnecting = false;
  }

  disconnect() {
    this._manualDisconnect = true;
    this._reconnector.cancel();
    this.connected = false;
    this.reconnecting = false;
    this.batteryPct = null;
    this._v2IdleMask = null;
    this._v2PrevMask = null;
    this._v1PrevUp = false;
    this._v1PrevDown = false;
    if (this.asyncChar) {
      try { this.asyncChar.removeEventListener('characteristicvaluechanged', this._onAsyncBound); } catch {}
    }
    if (this.syncTxChar) {
      try { this.syncTxChar.removeEventListener('characteristicvaluechanged', this._onSyncTxBound); } catch {}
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
    this.asyncChar = null;
    this.syncRxChar = null;
    this.syncTxChar = null;
  }

  _handleDisconnect() {
    this.connected = false;
    if (!this._manualDisconnect && this.device) {
      this._reconnector.start();
      return;
    }
    this.reconnecting = false;
    this.onDisconnect();
  }

  _handleSyncTx(dv) {
    const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
    const ascii = new TextDecoder().decode(bytes.slice(0, 6));
    this.onLog(`[${this.label}] Handshake RX (${bytes.length}B): ${ascii === 'RideOn' ? '"RideOn" ACK' : bytesToHex(bytes)}`);
  }

  _handleAsyncPacket(dv) {
    const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
    if (bytes.length === 0) return;

    this.packetCount += 1;
    const opcode = bytes[0];

    // Ignore quiet keepalive heartbeats (0x15 / 0x19) so the BLE log stays clean
    if (opcode === 0x15 || opcode === 0x19) {
      return;
    }

    // ---- Opcode 0x23: Zwift Click v2 / Zwift Ride Keypad Status ----
    if (opcode === 0x23) {
      const fields = parseProtobufVarints(bytes, 1);
      if (fields[1] === undefined) {
        this.onLog(`[${this.label}] RX 0x23 (no field 1): ${bytesToHex(bytes)}`);
        return;
      }

      const mask = fields[1] >>> 0;

      // On first 0x23 packet, assume all 16 standard button bits started released (1)
      // so the very first button press fires immediately without getting swallowed,
      // while upper unused bits (16..31) use the packet's own baseline.
      if (this._v2PrevMask === null) {
        this._v2PrevMask = (mask | 0xffff) >>> 0;
        this.onLog(`[${this.label}] First 0x23 frame mask=0x${mask.toString(16)} raw=${bytesToHex(bytes)}`);
      }

      // Active-low rising edge: bits that just transitioned 1 -> 0 (newly pressed)
      const newlyPressed = ((this._v2PrevMask & ~mask) >>> 0);
      this._v2PrevMask = mask;

      if (newlyPressed === 0) return;

      const matched = [];
      for (const def of V2_BUTTON_BITS) {
        if ((newlyPressed & def.mask) !== 0) {
          matched.push(def);
        }
      }

      if (matched.length > 0) {
        const names = matched.map((m) => m.name).join('+');
        this.onLog(`[${this.label}] Button ${names} (bits=0x${newlyPressed.toString(16)} raw=${bytesToHex(bytes)})`);
        for (const m of matched) {
          this._emitButton(m.action, m.name, newlyPressed);
        }
      } else {
        // Unmapped bit — log exact hex & bitmask so it's trivial to add!
        this.onLog(`[${this.label}] Unmapped bit 0x${newlyPressed.toString(16)} (mask=0x${mask.toString(16)} raw=${bytesToHex(bytes)})`);
      }
      return;
    }

    // ---- Opcode 0x37: Zwift Click v1 Keypad Status ----
    if (opcode === 0x37) {
      const fields = parseProtobufVarints(bytes, 1);
      // In Click v1 protobuf: field 1 = plus button (0 = pressed, 1 = released), field 2 = minus button
      const upPressed = fields[1] === 0;
      const downPressed = fields[2] === 0;

      if (upPressed && !this._v1PrevUp) {
        this.onLog(`[${this.label}] Click v1 PLUS (+) raw=${bytesToHex(bytes)}`);
        this._emitButton('shiftUp', 'PLUS', 0x01);
      }
      if (downPressed && !this._v1PrevDown) {
        this.onLog(`[${this.label}] Click v1 MINUS (-) raw=${bytesToHex(bytes)}`);
        this._emitButton('shiftDown', 'MINUS', 0x02);
      }
      this._v1PrevUp = upPressed;
      this._v1PrevDown = downPressed;
      return;
    }

    // Log any other unexpected opcode so hardware testing has full visibility
    this.onLog(`[${this.label}] RX op=0x${opcode.toString(16)} (${bytes.length}B): ${bytesToHex(bytes)}`);
  }

  _emitButton(action, buttonName, rawMask) {
    this.lastButton = buttonName;
    this.lastActionAt = Date.now();
    this.onButton({
      action,
      buttonName,
      rawMask,
      deviceName: this.name,
      label: this.label,
    });
  }
}
