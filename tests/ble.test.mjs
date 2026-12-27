import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { FTMSDriver } from '../js/ble/ftms.js';
import { HeartRateDriver, CyclingPowerDriver, CSCDriver } from '../js/ble/sensors.js';
import { ZwiftControllerDriver } from '../js/ble/zwiftController.js';
import { BleAutoReconnector } from '../js/ble/reconnect.js';
import { DeviceManager } from '../js/ble/deviceManager.js';
import { VirtualTrainerSimulator } from '../js/ble/simulator.js';

function makeDataView(bytes) {
  const arr = new Uint8Array(bytes);
  return new DataView(arr.buffer);
}

describe('FTMSDriver Parsing & Control Commands', () => {
  it('parses Indoor Bike Data (0x2AD2) with speed, cadence, power, and HR flags', () => {
    let parsed = null;
    const driver = new FTMSDriver({ onData: (d) => { parsed = d; } });

    // Flags: bit0=0 (Speed present), bit2=1 (Cadence), bit6=1 (Power), bit9=1 (HR) -> 0x0244
    const buf = new ArrayBuffer(9);
    const dv = new DataView(buf);
    dv.setUint16(0, 0x0244, true);
    dv.setUint16(2, 3250, true); // 32.50 km/h
    dv.setUint16(4, 180, true);  // 90.0 rpm (0.5 resolution)
    dv.setInt16(6, 245, true);   // 245 W
    dv.setUint8(8, 152);         // 152 bpm

    driver._parseIndoorBikeData(dv);
    assert.equal(parsed.speedKmh, 32.5);
    assert.equal(parsed.cadence, 90);
    assert.equal(parsed.power, 245);
    assert.equal(parsed.hr, 152);
  });

  it('encodes ERG, Resistance, and Sim Grade FTMS control point writes accurately', async () => {
    const writes = [];
    const driver = new FTMSDriver();
    driver.device = { gatt: { connected: true } };
    driver.controlPoint = {
      writeValueWithResponse: async (bytes) => writes.push(Array.from(bytes)),
    };

    await driver.setTargetPower(260); // 0x05, 0x04, 0x01 (260 LE)
    await driver.setResistancePct(50); // 0x04, 255 (clamped from 500 -> 255)
    await driver.setSimGrade(6.5);     // 0x11, wind=0, grade=650 (0x8a, 0x02), crr=40, cw=51

    assert.deepEqual(writes[0], [0x05, 0x04, 0x01]);
    assert.equal(writes[1][0], 0x04);
    assert.deepEqual(writes[2], [0x11, 0x00, 0x00, 0x8a, 0x02, 40, 51]);
  });
});

describe('BLE Peripheral Sensor Drivers (HR, CPS, CSC)', () => {
  it('parses 8-bit and 16-bit Heart Rate packets with contact flags', () => {
    const readings = [];
    const hr = new HeartRateDriver({ onData: (d) => readings.push(d) });

    // 8-bit HR, contact supported & detected (flags = 0x06), HR = 148
    hr._parse(makeDataView([0x06, 148]));
    // 16-bit HR (flags = 0x01), HR = 165 (0x00A5 LE)
    hr._parse(makeDataView([0x01, 165, 0]));

    assert.equal(readings[0].hr, 148);
    assert.equal(readings[0].contactDetected, true);
    assert.equal(readings[1].hr, 165);
  });

  it('parses Cycling Power Meter power, L/R pedal balance, and crank cadence rollover', () => {
    const readings = [];
    const pm = new CyclingPowerDriver({ onData: (d) => readings.push(d) });

    // Flags: bit0=1 (balance), bit1=1 (right ref), bit5=1 (crank revs) -> 0x0023
    const packet = (watts, balRaw, revs, time1024) => {
      const buf = new ArrayBuffer(9);
      const dv = new DataView(buf);
      dv.setUint16(0, 0x0023, true);
      dv.setInt16(2, watts, true);
      dv.setUint8(4, balRaw); // 0.5% units
      dv.setUint16(5, revs, true);
      dv.setUint16(7, time1024, true);
      return dv;
    };

    // Simulate uint16 time rollover from 65024 -> 512 (delta = 1024 = 1.0s, 1.5 revs = 90 rpm -> use 2 revs in 1.333s = 90 rpm)
    pm._parse(packet(250, 102, 100, 65024)); // 51.0% Right
    pm._parse(packet(260, 102, 102, 853));   // dRevs=2, dTime=1365 (~1.333s) -> ~90 rpm

    assert.equal(readings[0].power, 250);
    assert.equal(readings[0].balanceRight, 51);
    assert.equal(readings[1].cadence, 90);
  });

  it('parses CSC wheel speed and crank cadence', () => {
    const readings = [];
    const csc = new CSCDriver({
      onData: (d) => readings.push(d),
      getWheelCircumferenceMm: () => 2100, // 2.1m per wheel rev
    });

    const packet = (wheelRevs, wheelTime, crankRevs, crankTime) => {
      const buf = new ArrayBuffer(11);
      const dv = new DataView(buf);
      dv.setUint8(0, 0x03); // both wheel & crank present
      dv.setUint32(1, wheelRevs, true);
      dv.setUint16(5, wheelTime, true);
      dv.setUint16(7, crankRevs, true);
      dv.setUint16(9, crankTime, true);
      return dv;
    };

    csc._parse(packet(100, 1000, 50, 1000));
    // 5 wheel revs * 2.1m = 10.5m in 1.0s (1024 ticks) = 37.8 km/h; 1.5 crank revs -> use 3 revs in 2s (2048 ticks) = 90 rpm
    csc._parse(packet(105, 2024, 53, 3048));

    assert.ok(Math.abs(readings[0].speedKmh - 37.8) < 0.1);
    assert.equal(readings[0].cadence, 90);
  });
});

describe('ZwiftControllerDriver (Click v1 & v2)', () => {
  it('decodes Click v2 (0x23) active-low button edges without double-firing on hold', () => {
    const events = [];
    const ctrl = new ZwiftControllerDriver({ onButton: (ev) => events.push(ev) });

    // Opcode 0x23, protobuf field 1 (tag 0x08), varint active-low bitmask:
    // Bit 0x0002 (UP -> shiftUp) pressed => 0xfffd (varint: fd ff 03)
    const pressedUp = makeDataView([0x23, 0x08, 0xfd, 0xff, 0x03]);
    const releasedAll = makeDataView([0x23, 0x08, 0xff, 0xff, 0x03]);

    ctrl._handleAsyncPacket(pressedUp);   // Rising edge -> fires
    ctrl._handleAsyncPacket(pressedUp);   // Still held -> ignored
    ctrl._handleAsyncPacket(releasedAll); // Released
    ctrl._handleAsyncPacket(pressedUp);   // Pressed again -> fires second time

    assert.equal(events.length, 2);
    assert.equal(events[0].action, 'shiftUp');
    assert.equal(events[0].buttonName, 'UP');
  });

  it('decodes Click v1 (0x37) PLUS/MINUS buttons and ignores keepalives', () => {
    const events = [];
    const ctrl = new ZwiftControllerDriver({ onButton: (ev) => events.push(ev) });

    // Keepalive packets (0x15 / 0x19) do nothing
    ctrl._handleAsyncPacket(makeDataView([0x15, 0x00]));
    ctrl._handleAsyncPacket(makeDataView([0x19, 0x00]));

    // 0x37: field 1 = 0 (PLUS pressed), field 2 = 1 (MINUS released)
    ctrl._handleAsyncPacket(makeDataView([0x37, 0x08, 0x00, 0x10, 0x01]));
    // Release both, then press MINUS
    ctrl._handleAsyncPacket(makeDataView([0x37, 0x08, 0x01, 0x10, 0x01]));
    ctrl._handleAsyncPacket(makeDataView([0x37, 0x08, 0x01, 0x10, 0x00]));

    assert.deepEqual(events.map((e) => e.action), ['shiftUp', 'shiftDown']);
  });
});

describe('DeviceManager Bridged Click Deduplication & Custom Button Mapping', () => {
  it('deduplicates simultaneous bridged pod packets and applies user button overrides', () => {
    const received = [];
    const dm = new DeviceManager({
      getSettings: () => ({
        controllerButtonMap: {
          LEFT: 'frontRing',
          B: 'shiftDown',
          Z: 'none',
        },
      }),
      onButtonAction: (ev) => received.push(ev),
    });

    // Simulate real Zwift Click v2 dual-pod bridge: CLICK-1 and CLICK-2 both emit B 4ms apart
    dm._handleControllerButton({ buttonName: 'B', action: 'shiftDown', label: 'CLICK-1' }, 1000);
    dm._handleControllerButton({ buttonName: 'B', action: 'shiftDown', label: 'CLICK-2' }, 1004);
    // Deliberate second tap 200ms later should register cleanly
    dm._handleControllerButton({ buttonName: 'B', action: 'shiftDown', label: 'CLICK-1' }, 1205);
    // Custom mappings on LEFT and Z
    dm._handleControllerButton({ buttonName: 'LEFT', action: 'shiftDown', label: 'CLICK-2' }, 1300);
    dm._handleControllerButton({ buttonName: 'Z', action: 'pause', label: 'CLICK-1' }, 1400);

    assert.equal(received.length, 4);
    assert.deepEqual(
      received.map((r) => [r.buttonName, r.action]),
      [
        ['B', 'shiftDown'],
        ['B', 'shiftDown'],
        ['LEFT', 'frontRing'],
        ['Z', 'none'],
      ]
    );
  });
});

describe('BleAutoReconnector', () => {
  it('retries failed reconnect attempts and fires onSuccess once connected', async () => {
    let calls = 0;
    let succeeded = false;
    let gaveUp = false;

    await new Promise((resolve, reject) => {
      const rec = new BleAutoReconnector({
        label: 'TEST',
        delaysMs: [5, 5, 5],
        attemptConnect: async () => {
          calls += 1;
          if (calls < 2) throw new Error('temporary failure');
        },
        onSuccess: () => {
          succeeded = true;
          resolve();
        },
        onGiveUp: () => {
          gaveUp = true;
          reject(new Error('Should not give up'));
        },
      });
      rec.start();
    });

    assert.equal(calls, 2);
    assert.equal(succeeded, true);
    assert.equal(gaveUp, false);
  });

  it('gives up cleanly after exhausting retries and supports manual cancel', async () => {
    let gaveUp = false;
    await new Promise((resolve) => {
      const rec = new BleAutoReconnector({
        label: 'TEST',
        delaysMs: [5, 5],
        attemptConnect: async () => { throw new Error('offline'); },
        onGiveUp: () => {
          gaveUp = true;
          resolve();
        },
      });
      rec.start();
    });
    assert.equal(gaveUp, true);

    // Cancelling stops pending timers cleanly
    let called = false;
    const rec2 = new BleAutoReconnector({
      label: 'TEST-CANCEL',
      delaysMs: [20],
      attemptConnect: async () => { called = true; },
    });
    rec2.start();
    rec2.cancel();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(called, false);
    assert.equal(rec2.active, false);
  });
});

describe('VirtualTrainerSimulator', () => {
  it('honors cadence settings below 40 rpm and drops cleanly to 0 rpm when coasting', () => {
    let latest = null;
    const sim = new VirtualTrainerSimulator({
      onData: (d) => { latest = d; },
      getSettings: () => ({ ftp: 250, weightKg: 75, maxHr: 190, restingHr: 55 }),
    });

    // Low cadence (25 rpm) should converge near 25 rather than clamping to 40
    sim.setRiderControls({ cadence: 25, effort: 1.0 });
    sim._currentCadence = 25;
    for (let i = 0; i < 20; i++) sim._tick();
    assert.ok(latest.cadence >= 20 && latest.cadence <= 30, `Expected ~25 rpm, got ${latest.cadence}`);
    assert.ok(latest.power > 0, `Expected non-zero power at 25 rpm, got ${latest.power}`);

    // Very low cadence (10 rpm) should converge near 10
    sim.setRiderControls({ cadence: 10 });
    for (let i = 0; i < 25; i++) sim._tick();
    assert.ok(latest.cadence >= 7 && latest.cadence <= 13, `Expected ~10 rpm, got ${latest.cadence}`);

    // Zero cadence (0 rpm) should coast cadence and power all the way down to 0
    sim.setRiderControls({ cadence: 0 });
    for (let i = 0; i < 30; i++) sim._tick();
    assert.equal(latest.cadence, 0);
    assert.equal(latest.power, 0);
  });
});
