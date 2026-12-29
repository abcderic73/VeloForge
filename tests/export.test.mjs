import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildFitBytes } from '../js/export/fit.js';
import { buildTcxString } from '../js/export/tcx.js';
import { buildStravaDescription } from '../js/integrations/strava.js';

// Independent FIT CRC-16 reference implementation to verify binary integrity
function verifyFitCrc(bytes, start, end) {
  const table = [
    0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
    0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
  ];
  let crc = 0;
  for (let i = start; i < end; i++) {
    const b = bytes[i];
    let tmp = table[crc & 0xf];
    crc = ((crc >> 4) & 0x0fff) ^ tmp ^ table[b & 0xf];
    tmp = table[crc & 0xf];
    crc = ((crc >> 4) & 0x0fff) ^ tmp ^ table[(b >> 4) & 0xf];
  }
  return crc & 0xffff;
}

function makeSampleRide({ withGps = false } = {}) {
  const samples = [];
  for (let t = 1; t <= 60; t++) {
    const s = {
      t,
      p: 220 + (t % 10),
      hr: 145 + (t % 5),
      cad: 90,
      spd: 34.2,
      d: Number((t * 9.5).toFixed(1)),
      tgt: 225,
    };
    if (withGps) {
      s.lat = 37.7749 + t * 0.0001;
      s.lon = -122.4194 + t * 0.0001;
      s.ele = 100 + t * 0.5;
      s.grd = 4.2;
    }
    samples.push(s);
  }
  return {
    id: 'ride-test-1',
    title: 'Test Threshold Ride',
    startedAt: Date.UTC(2026, 11, 20, 14, 0, 0),
    durationSec: 60,
    distanceMeters: 570,
    avgPower: 224,
    maxPower: 229,
    np: 225,
    ifactor: 0.9,
    tss: 1,
    kj: 13,
    avgHr: 147,
    maxHr: 149,
    avgCadence: 90,
    avgSpeedKmh: 34.2,
    elevationGainM: withGps ? 30 : 0,
    samples,
  };
}

describe('Binary .FIT Exporter', () => {
  it('generates a valid FIT 1.0 header, data length, and matching header + file CRCs for indoor rides', () => {
    const ride = makeSampleRide({ withGps: false });
    const bytes = buildFitBytes(ride, { includeGps: false });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    assert.equal(bytes[0], 14, 'FIT header length must be 14');
    assert.equal(bytes[1], 0x10, 'FIT protocol version must be 1.0');
    assert.equal(String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]), '.FIT');

    const dataSize = view.getUint32(4, true);
    assert.equal(bytes.length, 14 + dataSize + 2);

    const headerCrc = view.getUint16(12, true);
    assert.equal(headerCrc, verifyFitCrc(bytes, 0, 12), 'Header CRC-16 mismatch');

    const fileCrc = view.getUint16(bytes.length - 2, true);
    assert.equal(fileCrc, verifyFitCrc(bytes, 0, bytes.length - 2), 'File CRC-16 mismatch');
  });

  it('produces larger payloads with GPS records when includeGps=true and strips GPS when includeGps=false', () => {
    const ride = makeSampleRide({ withGps: true });
    const withGps = buildFitBytes(ride, { includeGps: true });
    const withoutGps = buildFitBytes(ride, { includeGps: false });

    assert.ok(withGps.length > withoutGps.length, 'GPS .FIT should include lat/lon/alt record fields');

    // Verify both files have valid CRCs
    for (const buf of [withGps, withoutGps]) {
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      assert.equal(view.getUint16(12, true), verifyFitCrc(buf, 0, 12));
      assert.equal(view.getUint16(buf.length - 2, true), verifyFitCrc(buf, 0, buf.length - 2));
    }
  });

  it('handles an empty samples array safely', () => {
    const ride = { startedAt: Date.UTC(2026, 0, 1), durationSec: 1, samples: [] };
    const bytes = buildFitBytes(ride);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    assert.equal(view.getUint16(bytes.length - 2, true), verifyFitCrc(bytes, 0, bytes.length - 2));
  });

  it('writes valid multi-lap FIT files when ride.laps contains interval/manual laps', () => {
    const singleLapRide = makeSampleRide({ withGps: false });
    const multiLapRide = {
      ...singleLapRide,
      laps: [
        { startSec: 0, endSec: 20, trigger: 'workout', label: 'Warmup' },
        { startSec: 20, endSec: 40, trigger: 'workout', label: 'Interval 1' },
        { startSec: 40, endSec: 60, trigger: 'manual', label: 'Cooldown' },
      ],
    };
    const singleBytes = buildFitBytes(singleLapRide, { includeGps: false });
    const multiBytes = buildFitBytes(multiLapRide, { includeGps: false });
    const view = new DataView(multiBytes.buffer, multiBytes.byteOffset, multiBytes.byteLength);

    assert.ok(multiBytes.length > singleBytes.length, 'Multi-lap FIT must contain extra lap data messages');
    assert.equal(view.getUint16(12, true), verifyFitCrc(multiBytes, 0, 12), 'Multi-lap header CRC mismatch');
    assert.equal(view.getUint16(multiBytes.length - 2, true), verifyFitCrc(multiBytes, 0, multiBytes.length - 2), 'Multi-lap file CRC mismatch');
  });
});

describe('TCX Exporter', () => {
  it('serializes valid TCX XML with trackpoints, watts, HR, and optional GPS', () => {
    const ride = makeSampleRide({ withGps: true });
    const xmlWithGps = buildTcxString(ride, { includeGps: true });
    const xmlIndoor = buildTcxString(ride, { includeGps: false });

    assert.match(xmlWithGps, /<Activity Sport="Biking">/);
    assert.match(xmlWithGps, /<LatitudeDegrees>37\.775000<\/LatitudeDegrees>/);
    assert.match(xmlWithGps, /<AltitudeMeters>100\.5<\/AltitudeMeters>/);
    assert.match(xmlWithGps, /<ns3:Watts>221<\/ns3:Watts>/);

    assert.doesNotMatch(xmlIndoor, /<LatitudeDegrees>/);
    assert.match(xmlIndoor, /<ns3:Watts>221<\/ns3:Watts>/);
  });

  it('emits multiple <Lap> blocks in TCX when ride.laps is populated', () => {
    const ride = {
      ...makeSampleRide({ withGps: false }),
      laps: [
        { startSec: 0, endSec: 30, trigger: 'workout', label: 'Interval 1' },
        { startSec: 30, endSec: 60, trigger: 'manual', label: 'Manual Lap' },
      ],
    };
    const xml = buildTcxString(ride, { includeGps: false });
    const lapMatches = xml.match(/<Lap StartTime=/g) || [];
    assert.equal(lapMatches.length, 2);
    assert.match(xml, /<TriggerMethod>Time<\/TriggerMethod>/);
    assert.match(xml, /<TriggerMethod>Manual<\/TriggerMethod>/);
  });
});

describe('Strava Ride Description', () => {
  it('places Recorded with VeloForge.xyz at the top followed by Avg Power, NP, and TSS on separate lines', () => {
    const desc = buildStravaDescription({
      avgPower: 210.4,
      np: 224.6,
      tss: 64.2,
      elevationGainM: 450,
    });
    assert.equal(
      desc,
      'Recorded with VeloForge.xyz\nAvg Power: 210W\nNP: 225W\nTSS: 64'
    );
  });

  it('omits missing or zero power/TSS metrics while keeping the header line', () => {
    assert.equal(buildStravaDescription({}), 'Recorded with VeloForge.xyz');
    assert.equal(
      buildStravaDescription({ avgPower: 185, np: 0, tss: 42 }),
      'Recorded with VeloForge.xyz\nAvg Power: 185W\nTSS: 42'
    );
  });
});
