import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeBleUuid,
  toDataView,
  matchesBleFilters,
  createNativeBluetoothShim,
} from '../js/ble/nativeBleBridge.js';

describe('Native BLE Bridge (Capacitor @capacitor-community/bluetooth-le)', () => {
  it('normalizes 16-bit numbers, short hex strings, and 128-bit UUIDs to lowercase canonical format', () => {
    assert.equal(normalizeBleUuid(0x1826), '00001826-0000-1000-8000-00805f9b34fb');
    assert.equal(normalizeBleUuid(0xfc82), '0000fc82-0000-1000-8000-00805f9b34fb');
    assert.equal(normalizeBleUuid('0x2AD2'), '00002ad2-0000-1000-8000-00805f9b34fb');
    assert.equal(normalizeBleUuid('180D'), '0000180d-0000-1000-8000-00805f9b34fb');
    assert.equal(
      normalizeBleUuid('00000001-19CA-4651-86E5-FA29DCDD09D1'),
      '00000001-19ca-4651-86e5-fa29dcdd09d1'
    );
  });

  it('converts Uint8Array slices into exact-length DataViews', () => {
    const raw = new Uint8Array([99, 0x05, 0xfa, 0x00, 88]);
    const slice = raw.subarray(1, 4);
    const dv = toDataView(slice);
    assert.equal(dv.byteLength, 3);
    assert.equal(dv.getUint8(0), 0x05);
    assert.equal(dv.getUint16(1, true), 250);
  });

  it('matches Web Bluetooth OR-ed service & namePrefix filters accurately', () => {
    const zwiftV2 = {
      device: { deviceId: 'AA:BB', name: 'Zwift Click' },
      localName: 'Zwift Click',
      uuids: ['0000fc82-0000-1000-8000-00805f9b34fb'],
    };
    const hrStrap = {
      device: { deviceId: 'CC:DD', name: 'Polar H10' },
      localName: 'Polar H10',
      uuids: ['0000180d-0000-1000-8000-00805f9b34fb'],
    };

    const zwiftFilters = {
      filters: [
        { services: [0xfc82] },
        { services: ['00000001-19ca-4651-86e5-fa29dcdd09d1'] },
        { namePrefix: 'Zwift' },
      ],
    };
    assert.equal(matchesBleFilters(zwiftV2, zwiftFilters), true);
    assert.equal(matchesBleFilters(hrStrap, zwiftFilters), false);
    assert.equal(matchesBleFilters(hrStrap, { acceptAllDevices: true }), true);
  });

  it('bridges requestDevice, connect, service discovery, notifications, reads, writes, and disconnects', async () => {
    const writes = [];
    let notifyCb = null;
    let disconnectCb = null;

    const mockBleClient = {
      initialize: async () => {},
      isEnabled: async () => true,
      requestDevice: async () => ({ deviceId: 'KICKR-01', name: 'KICKR CORE' }),
      connect: async (_id, onDisconnect) => {
        disconnectCb = onDisconnect;
      },
      disconnect: async () => {},
      getServices: async () => [
        {
          uuid: '00001826-0000-1000-8000-00805f9b34fb',
          characteristics: [
            { uuid: '00002ad2-0000-1000-8000-00805f9b34fb' },
            { uuid: '00002ad9-0000-1000-8000-00805f9b34fb' },
            { uuid: '00002ad8-0000-1000-8000-00805f9b34fb' },
          ],
        },
      ],
      read: async () => toDataView(new Uint8Array([0x00, 0x00, 0xd0, 0x07, 0x01, 0x00])),
      write: async (deviceId, svc, ch, dv) => {
        writes.push({ deviceId, svc, ch, bytes: [...new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength)] });
      },
      writeWithoutResponse: async () => {},
      startNotifications: async (_id, _svc, _ch, cb) => {
        notifyCb = cb;
      },
      stopNotifications: async () => {
        notifyCb = null;
      },
    };

    const bt = createNativeBluetoothShim(mockBleClient);
    const device = await bt.requestDevice({ filters: [{ services: [0x1826] }] });
    assert.equal(device.id, 'KICKR-01');
    assert.equal(device.name, 'KICKR CORE');

    let sawDisconnect = false;
    device.addEventListener('gattserverdisconnected', () => { sawDisconnect = true; });

    const server = await device.gatt.connect();
    assert.equal(device.gatt.connected, true);

    const ftms = await server.getPrimaryService(0x1826);
    await assert.rejects(() => server.getPrimaryService(0x180d), { name: 'NotFoundError' });

    const pwrRange = await ftms.getCharacteristic(0x2ad8);
    const rangeDv = await pwrRange.readValue();
    assert.equal(rangeDv.getInt16(2, true), 2000);

    const cp = await ftms.getCharacteristic(0x2ad9);
    await cp.writeValueWithResponse(new Uint8Array([0x05, 0xfa, 0x00]));
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].bytes, [0x05, 0xfa, 0x00]);

    const ibd = await ftms.getCharacteristic(0x2ad2);
    let receivedPower = null;
    ibd.addEventListener('characteristicvaluechanged', (ev) => {
      receivedPower = ev.target.value.getInt16(0, true);
    });
    await ibd.startNotifications();
    notifyCb(toDataView(new Uint8Array([0x2c, 0x01])));
    assert.equal(receivedPower, 300);

    // Simulate unexpected drop -> triggers gattserverdisconnected for AutoReconnectManager
    disconnectCb('KICKR-01');
    assert.equal(device.gatt.connected, false);
    assert.equal(sawDisconnect, true);
  });
});
