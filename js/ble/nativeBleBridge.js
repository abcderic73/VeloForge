// ============================================================================
// Native BLE Bridge for Capacitor (Android & iOS)
// Implements the Web Bluetooth (navigator.bluetooth) surface used by VeloForge
// on top of @capacitor-community/bluetooth-le (BleClient) so all existing BLE
// drivers (FTMS, Zwift Click, HR, Power Meter, Speed/Cadence, Riser, Reconnect)
// run natively without Chrome or WebView Web Bluetooth support.
// ============================================================================

const BASE_BLE_UUID_SUFFIX = '-0000-1000-8000-00805f9b34fb';

/**
 * Normalize a 16-bit / 32-bit numeric UUID, short hex string, or 128-bit UUID
 * string into lowercase canonical 128-bit Bluetooth UUID format.
 */
export function normalizeBleUuid(uuid) {
  if (typeof uuid === 'number' && Number.isFinite(uuid)) {
    return `${(uuid >>> 0).toString(16).padStart(8, '0')}${BASE_BLE_UUID_SUFFIX}`;
  }
  const str = String(uuid || '').trim().toLowerCase();
  if (/^0x[0-9a-f]{1,8}$/.test(str)) {
    return `${str.slice(2).padStart(8, '0')}${BASE_BLE_UUID_SUFFIX}`;
  }
  if (/^[0-9a-f]{4}$/.test(str) || /^[0-9a-f]{8}$/.test(str)) {
    return `${str.padStart(8, '0')}${BASE_BLE_UUID_SUFFIX}`;
  }
  return str;
}

/**
 * Convert ArrayBuffer, TypedArray, DataView, or byte array into a tight DataView
 * matching @capacitor-community/bluetooth-le's BleClient.write() contract.
 */
export function toDataView(input) {
  if (input instanceof DataView) {
    return new DataView(input.buffer, input.byteOffset, input.byteLength);
  }
  if (ArrayBuffer.isView(input)) {
    return new DataView(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) {
    return new DataView(input);
  }
  const bytes = new Uint8Array(input || []);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Check whether a scanned BLE advertisement matches Web Bluetooth requestDevice()
 * filters (OR across filter objects, AND within each filter object).
 */
export function matchesBleFilters(scanResult, options = {}) {
  if (!scanResult?.device?.deviceId) return false;
  if (options.acceptAllDevices) return true;

  const filters = Array.isArray(options.filters) ? options.filters : [];
  if (filters.length === 0) return true;

  const advName = String(scanResult.localName || scanResult.device.name || '');
  const advUuids = new Set(
    (Array.isArray(scanResult.uuids) ? scanResult.uuids : []).map((u) => normalizeBleUuid(u))
  );

  return filters.some((filter) => {
    if (!filter || typeof filter !== 'object') return false;
    if (filter.name && advName !== filter.name) return false;
    if (filter.namePrefix && !advName.startsWith(filter.namePrefix)) return false;
    if (Array.isArray(filter.services) && filter.services.length > 0) {
      const reqServices = filter.services.map((s) => normalizeBleUuid(s));
      if (!reqServices.every((u) => advUuids.has(u))) return false;
    }
    return true;
  });
}

function escHtml(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function makeNotFoundError(msg) {
  if (typeof DOMException === 'function') {
    return new DOMException(msg, 'NotFoundError');
  }
  const err = new Error(msg);
  err.name = 'NotFoundError';
  return err;
}

class NativeBleCharacteristic {
  constructor(bleClient, deviceId, serviceUuid, charUuid) {
    this._ble = bleClient;
    this._deviceId = deviceId;
    this._serviceUuid = serviceUuid;
    this.uuid = charUuid;
    this.value = null;
    this._listeners = new Set();
    this._notifying = false;
  }

  addEventListener(type, listener) {
    if (type === 'characteristicvaluechanged' && typeof listener === 'function') {
      this._listeners.add(listener);
    }
  }

  removeEventListener(type, listener) {
    if (type === 'characteristicvaluechanged') {
      this._listeners.delete(listener);
    }
  }

  async readValue() {
    const dv = await this._ble.read(this._deviceId, this._serviceUuid, this.uuid);
    this.value = toDataView(dv);
    return this.value;
  }

  async writeValueWithResponse(value) {
    await this._ble.write(this._deviceId, this._serviceUuid, this.uuid, toDataView(value));
  }

  async writeValueWithoutResponse(value) {
    await this._ble.writeWithoutResponse(this._deviceId, this._serviceUuid, this.uuid, toDataView(value));
  }

  async writeValue(value) {
    return this.writeValueWithResponse(value);
  }

  async startNotifications() {
    if (this._notifying) return this;
    this._notifying = true;
    try {
      await this._ble.startNotifications(
        this._deviceId,
        this._serviceUuid,
        this.uuid,
        (rawDv) => {
          const dv = toDataView(rawDv);
          this.value = dv;
          const ev = { target: this, currentTarget: this };
          for (const fn of [...this._listeners]) {
            try {
              fn(ev);
            } catch (err) {
              console.warn('[NativeBLE] Notification listener error:', err);
            }
          }
        }
      );
      return this;
    } catch (err) {
      this._notifying = false;
      throw err;
    }
  }

  async stopNotifications() {
    if (!this._notifying) return this;
    this._notifying = false;
    try {
      await this._ble.stopNotifications(this._deviceId, this._serviceUuid, this.uuid);
    } catch {}
    return this;
  }
}

class NativeBleService {
  constructor(bleClient, deviceId, serviceInfo) {
    this._ble = bleClient;
    this._deviceId = deviceId;
    this.uuid = normalizeBleUuid(serviceInfo.uuid);
    this._charMap = new Map();
    this._charCache = new Map();
    for (const c of serviceInfo.characteristics || []) {
      const cUuid = normalizeBleUuid(c.uuid);
      this._charMap.set(cUuid, c);
    }
  }

  async getCharacteristic(uuid) {
    const norm = normalizeBleUuid(uuid);
    if (!this._charMap.has(norm)) {
      throw makeNotFoundError(`BLE characteristic ${norm} not found on service ${this.uuid}`);
    }
    if (!this._charCache.has(norm)) {
      this._charCache.set(norm, new NativeBleCharacteristic(this._ble, this._deviceId, this.uuid, norm));
    }
    return this._charCache.get(norm);
  }
}

class NativeBleGattServer {
  constructor(bleClient, device) {
    this._ble = bleClient;
    this.device = device;
    this.connected = false;
    this._services = null;
    this._serviceCache = new Map();
  }

  async connect() {
    if (this.connected && this._services) return this;
    this._serviceCache.clear();
    this._services = null;

    await this._ble.connect(
      this.device.id,
      () => {
        const wasConnected = this.connected;
        this.connected = false;
        this._services = null;
        this._serviceCache.clear();
        if (wasConnected) {
          this.device._emitDisconnected();
        }
      },
      { timeout: 15000 }
    );

    this.connected = true;
    const discovered = await this._ble.getServices(this.device.id);
    this._services = new Map();
    for (const svc of discovered || []) {
      this._services.set(normalizeBleUuid(svc.uuid), svc);
    }
    return this;
  }

  async getPrimaryService(uuid) {
    if (!this.connected || !this._services) {
      throw new Error('GATT Server is disconnected. Cannot retrieve services.');
    }
    const norm = normalizeBleUuid(uuid);
    const svcInfo = this._services.get(norm);
    if (!svcInfo) {
      throw makeNotFoundError(`BLE service ${norm} not found on device ${this.device.name || this.device.id}`);
    }
    if (!this._serviceCache.has(norm)) {
      this._serviceCache.set(norm, new NativeBleService(this._ble, this.device.id, svcInfo));
    }
    return this._serviceCache.get(norm);
  }

  disconnect() {
    if (!this.connected) return;
    this.connected = false;
    this._services = null;
    this._serviceCache.clear();
    this._ble.disconnect(this.device.id).catch(() => {});
    this.device._emitDisconnected();
  }
}

class NativeBleDevice {
  constructor(bleClient, deviceId, name) {
    this.id = deviceId;
    this.name = name || 'BLE Sensor';
    this._disconnectListeners = new Set();
    this.gatt = new NativeBleGattServer(bleClient, this);
  }

  addEventListener(type, listener) {
    if (type === 'gattserverdisconnected' && typeof listener === 'function') {
      this._disconnectListeners.add(listener);
    }
  }

  removeEventListener(type, listener) {
    if (type === 'gattserverdisconnected') {
      this._disconnectListeners.delete(listener);
    }
  }

  _emitDisconnected() {
    const ev = { target: this, currentTarget: this };
    for (const fn of [...this._disconnectListeners]) {
      try {
        fn(ev);
      } catch (err) {
        console.warn('[NativeBLE] Disconnect listener error:', err);
      }
    }
  }
}

/**
 * Create a Web Bluetooth-compatible navigator.bluetooth shim backed by
 * @capacitor-community/bluetooth-le's BleClient and VeloForge's modal picker.
 */
export function createNativeBluetoothShim(bleClient, { openModal, closeModal } = {}) {
  let initialized = false;
  const deviceCache = new Map();

  async function ensureInitialized() {
    if (initialized) return;
    await bleClient.initialize({ androidNeverForLocation: true });
    initialized = true;
  }

  async function requestDevice(options = {}) {
    await ensureInitialized();

    // If Bluetooth is turned off on Android, prompt the user to enable it
    if (typeof bleClient.isEnabled === 'function') {
      const enabled = await bleClient.isEnabled().catch(() => true);
      if (!enabled && typeof bleClient.requestEnable === 'function') {
        await bleClient.requestEnable();
      }
    }

    // If no UI modal hook was provided (e.g. headless test), fall back to BleClient.requestDevice
    if (typeof openModal !== 'function') {
      const services = [];
      for (const f of options.filters || []) {
        for (const s of f.services || []) services.push(normalizeBleUuid(s));
      }
      const optionalServices = (options.optionalServices || []).map((s) => normalizeBleUuid(s));
      const picked = await bleClient.requestDevice({
        services: services.length ? [...new Set(services)] : undefined,
        optionalServices: optionalServices.length ? [...new Set(optionalServices)] : undefined,
        acceptAllDevices: Boolean(options.acceptAllDevices),
      });
      const dev = deviceCache.get(picked.deviceId) || new NativeBleDevice(bleClient, picked.deviceId, picked.name);
      if (picked.name) dev.name = picked.name;
      deviceCache.set(picked.deviceId, dev);
      return dev;
    }

    // Collect service filter only when EVERY filter specifies services (no namePrefix-only filter)
    // so Android low-level scan never drops name-based devices like Zwift Click.
    const filters = Array.isArray(options.filters) ? options.filters : [];
    const allHaveServicesOnly =
      !options.acceptAllDevices &&
      filters.length > 0 &&
      filters.every((f) => Array.isArray(f.services) && f.services.length > 0 && !f.name && !f.namePrefix);
    const scanServices = allHaveServicesOnly
      ? [...new Set(filters.flatMap((f) => f.services.map((s) => normalizeBleUuid(s))))]
      : [];

    return new Promise((resolve, reject) => {
      let settled = false;
      let scanActive = false;
      const found = new Map();

      const stopScan = async () => {
        if (!scanActive) return;
        scanActive = false;
        try {
          await bleClient.stopLEScan();
        } catch {}
      };

      const finish = async (err, device = null) => {
        if (settled) return;
        settled = true;
        await stopScan();
        if (typeof closeModal === 'function') {
          try { closeModal(); } catch {}
        }
        if (err) reject(err);
        else resolve(device);
      };

      const renderList = () => {
        const listEl = document.getElementById('vf-bt-device-list');
        const statusEl = document.getElementById('vf-bt-status-text');
        if (!listEl || settled) return;

        const items = [...found.values()].sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
        if (!items.length) {
          if (statusEl) statusEl.textContent = 'Scanning for nearby Bluetooth sensors…';
          listEl.innerHTML = `
            <div class="bt-device-empty">
              No matching sensors found yet.<br />
              Spin your trainer pedals, wet your HR strap, or tap your Zwift Click button to wake it up.
            </div>
          `;
          return;
        }

        if (statusEl) {
          statusEl.textContent = `Found ${items.length} Bluetooth ${items.length === 1 ? 'sensor' : 'sensors'} — tap one to connect:`;
        }

        listEl.innerHTML = items.map((d) => `
          <button type="button" class="bt-device-row" data-bt-id="${escHtml(d.deviceId)}">
            <div>
              <div class="bt-device-name">${escHtml(d.name || 'Unnamed BLE Sensor')}</div>
              <div class="bt-device-id">${escHtml(d.deviceId)}${Number.isFinite(d.rssi) ? ` • ${d.rssi} dBm` : ''}</div>
            </div>
            <span class="bt-device-cta">Connect →</span>
          </button>
        `).join('');

        listEl.querySelectorAll('[data-bt-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (settled) return;
            const id = btn.getAttribute('data-bt-id') || '';
            const picked = found.get(id);
            if (!picked) return;
            const dev = deviceCache.get(id) || new NativeBleDevice(bleClient, id, picked.name);
            if (picked.name) dev.name = picked.name;
            deviceCache.set(id, dev);
            finish(null, dev);
          });
        });
      };

      openModal({
        title: '📡 Connect Bluetooth Sensor',
        bodyHtml: `
          <div class="bt-picker-status">
            <span class="bt-spinner" aria-hidden="true"></span>
            <span id="vf-bt-status-text">Scanning for nearby Bluetooth sensors…</span>
          </div>
          <div class="bt-device-list" id="vf-bt-device-list">
            <div class="bt-device-empty">
              Searching for compatible BLE devices…<br />
              Make sure Bluetooth is turned on and your trainer or sensor is awake.
            </div>
          </div>
        `,
        footerButtons: [
          {
            label: 'Cancel',
            className: 'btn btn-ghost',
            onClick: () => finish(makeNotFoundError('User cancelled the Bluetooth device chooser.')),
          },
        ],
        onClose: () => {
          if (!settled) {
            finish(makeNotFoundError('User cancelled the Bluetooth device chooser.'));
          }
        },
      });

      scanActive = true;
      bleClient.requestLEScan(
        {
          services: scanServices.length ? scanServices : undefined,
          allowDuplicates: false,
        },
        (result) => {
          if (settled) return;
          if (!matchesBleFilters(result, options)) return;
          const id = result.device.deviceId;
          const name = result.localName || result.device.name || found.get(id)?.name || 'BLE Sensor';
          found.set(id, {
            deviceId: id,
            name,
            rssi: typeof result.rssi === 'number' ? result.rssi : found.get(id)?.rssi,
          });
          renderList();
        }
      ).catch((err) => {
        scanActive = false;
        finish(err);
      });
    });
  }

  return {
    requestDevice,
    getAvailability: async () => {
      try {
        await ensureInitialized();
        if (typeof bleClient.isEnabled === 'function') {
          return await bleClient.isEnabled();
        }
        return true;
      } catch {
        return false;
      }
    },
  };
}
