// ============================================================================
// Binary Garmin .FIT Activity File Encoder (Zero Dependencies)
// Implements FIT 1.0 Header, Definitions, Data Messages (file_id, event,
// record, lap, session, activity) & official FIT CRC-16 checksum.
// Compatible with Strava, Garmin Connect, Intervals.icu, TrainingPeaks.
// ============================================================================

const FIT_EPOCH_MS = Date.UTC(1989, 11, 31, 0, 0, 0);

// FIT Base Types
const BASE = {
  ENUM:    { code: 0x00, size: 1 },
  UINT8:   { code: 0x02, size: 1 },
  UINT16:  { code: 0x84, size: 2 },
  SINT32:  { code: 0x85, size: 4 },
  UINT32:  { code: 0x86, size: 4 },
  UINT32Z: { code: 0x8c, size: 4 },
};

const DEG_TO_SEMICIRCLES = 2147483648 / 180;

// Official FIT CRC-16 nibble lookup table
const CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
];

function computeFitCrc(bytes, start = 0, end = bytes.length) {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const b = bytes[i];
    let tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[b & 0xf];

    tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[(b >> 4) & 0xf];
  }
  return crc & 0xffff;
}

function toFitTimestamp(ms) {
  return Math.max(0, Math.round((ms - FIT_EPOCH_MS) / 1000));
}

class ByteBuffer {
  constructor(initialCap = 16384) {
    this.buf = new Uint8Array(initialCap);
    this.view = new DataView(this.buf.buffer);
    this.pos = 0;
  }

  ensure(extra) {
    if (this.pos + extra <= this.buf.length) return;
    let nextLen = this.buf.length * 2;
    while (nextLen < this.pos + extra) nextLen *= 2;
    const next = new Uint8Array(nextLen);
    next.set(this.buf);
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v) {
    this.ensure(1);
    this.view.setUint8(this.pos, v & 0xff);
    this.pos += 1;
  }

  u16(v) {
    this.ensure(2);
    this.view.setUint16(this.pos, v & 0xffff, true);
    this.pos += 2;
  }

  u32(v) {
    this.ensure(4);
    this.view.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }

  i32(v) {
    this.ensure(4);
    this.view.setInt32(this.pos, v | 0, true);
    this.pos += 4;
  }

  writeField(baseType, value) {
    if (baseType === BASE.ENUM || baseType === BASE.UINT8) this.u8(value);
    else if (baseType === BASE.UINT16) this.u16(value);
    else if (baseType === BASE.SINT32) this.i32(value);
    else this.u32(value);
  }

  toUint8Array() {
    return this.buf.subarray(0, this.pos);
  }
}

function writeDefinition(out, localMsgNum, globalMsgNum, fields) {
  out.u8(0x40 | (localMsgNum & 0x0f)); // Definition message header
  out.u8(0x00);                        // Reserved
  out.u8(0x00);                        // Architecture: Little-Endian
  out.u16(globalMsgNum);               // Global Message Number
  out.u8(fields.length);               // Number of fields
  for (const [fieldDefNum, baseType] of fields) {
    out.u8(fieldDefNum);
    out.u8(baseType.size);
    out.u8(baseType.code);
  }
}

function writeData(out, localMsgNum, fields, values) {
  out.u8(localMsgNum & 0x0f); // Data message header
  for (let i = 0; i < fields.length; i++) {
    out.writeField(fields[i][1], values[i]);
  }
}

function buildLapSummaries(ride, startMs, totalDurationSec) {
  const samples = Array.isArray(ride.samples) ? ride.samples : [];
  const rawLaps = Array.isArray(ride.laps) && ride.laps.length > 0 ? ride.laps : null;

  if (!rawLaps) {
    return [{
      startSec: 0,
      endSec: totalDurationSec,
      durationSec: totalDurationSec,
      distanceMeters: Number(ride.distanceMeters || 0),
      avgPower: ride.avgPower || 0,
      maxPower: ride.maxPower || 0,
      avgHr: ride.avgHr || 0,
      maxHr: ride.maxHr || 0,
      avgCadence: ride.avgCadence || 0,
      trigger: 'manual',
    }];
  }

  const out = [];
  for (const lap of rawLaps) {
    const s0 = Math.max(0, Math.round(Number(lap.startSec) || 0));
    const s1 = Math.min(totalDurationSec, Math.round(Number(lap.endSec ?? totalDurationSec)));
    const dur = Math.max(1, s1 - s0);
    const slice = samples.filter((s) => (s.t || 0) > s0 && (s.t || 0) <= s1);

    let sumP = 0, maxP = 0, pCount = 0;
    let sumHr = 0, maxHr = 0, hrCount = 0;
    let sumCad = 0, cadCount = 0;
    for (const pt of slice) {
      if (pt.p != null) {
        sumP += pt.p;
        if (pt.p > maxP) maxP = pt.p;
        pCount++;
      }
      if (pt.hr > 0) {
        sumHr += pt.hr;
        if (pt.hr > maxHr) maxHr = pt.hr;
        hrCount++;
      }
      if (pt.cad > 0) {
        sumCad += pt.cad;
        cadCount++;
      }
    }

    const prevDist = samples.find((s) => (s.t || 0) >= s0)?.d ?? 0;
    const endDist = slice.length ? (slice[slice.length - 1].d ?? prevDist) : prevDist;
    const distM = Math.max(0, s0 === 0 ? endDist : endDist - prevDist);

    out.push({
      startSec: s0,
      endSec: s1,
      durationSec: dur,
      distanceMeters: distM,
      avgPower: pCount ? sumP / pCount : 0,
      maxPower: maxP,
      avgHr: hrCount ? sumHr / hrCount : 0,
      maxHr,
      avgCadence: cadCount ? sumCad / cadCount : 0,
      trigger: lap.trigger || 'manual',
    });
  }

  return out.length ? out : buildLapSummaries({ ...ride, laps: null }, startMs, totalDurationSec);
}

export function buildFitBytes(ride, { includeGps = true } = {}) {
  const data = new ByteBuffer(Math.max(4096, (ride.samples?.length || 60) * 20));
  const startMs = ride.startedAt || Date.now();
  const durationSec = Math.max(1, Math.round(ride.durationSec || ride.samples?.length || 1));
  const endMs = startMs + durationSec * 1000;

  const startFit = toFitTimestamp(startMs);
  const endFit = toFitTimestamp(endMs);

  // ---- Local 0: file_id (Global 0) ----
  const fileIdFields = [
    [0, BASE.ENUM],    // type = 4 (activity)
    [1, BASE.UINT16],  // manufacturer = 255 (development)
    [2, BASE.UINT16],  // product = 1
    [3, BASE.UINT32Z], // serial_number
    [4, BASE.UINT32],  // time_created
  ];
  writeDefinition(data, 0, 0, fileIdFields);
  writeData(data, 0, fileIdFields, [4, 255, 1, 9001, startFit]);

  // ---- Local 1: event (Global 21) ----
  const eventFields = [
    [253, BASE.UINT32], // timestamp
    [0, BASE.ENUM],     // event: 0 = timer
    [1, BASE.ENUM],     // event_type: 0 = start, 4 = stop_all
    [4, BASE.UINT8],    // event_group
  ];
  writeDefinition(data, 1, 21, eventFields);
  writeData(data, 1, eventFields, [startFit, 0, 0, 0]);

  // ---- Local 2: record (Global 20) ----
  const rideHasGps = (ride.samples || []).some((s) => s.lat != null && s.lon != null);
  const hasGps = Boolean(includeGps && rideHasGps);
  const rideHasElevation = (ride.elevationGainM || 0) > 0
    || (ride.samples || []).some((s) => s.ele != null && Math.abs(s.ele) > 0.05);
  const hasAltitude = hasGps || (!rideHasGps && rideHasElevation);
  // FIT sub_sport: 58 = virtual_activity (Strava Virtual Ride with map, off outdoor KOMs), 6 = indoor_cycling
  const subSport = hasGps ? 58 : 6;
  const recordFields = hasGps
    ? [
        [253, BASE.UINT32], // timestamp
        [0, BASE.SINT32],   // position_lat (semicircles)
        [1, BASE.SINT32],   // position_long (semicircles)
        [2, BASE.UINT16],   // altitude ((m + 500) * 5)
        [5, BASE.UINT32],   // distance (m * 100)
        [6, BASE.UINT16],   // speed (m/s * 1000)
        [7, BASE.UINT16],   // power (watts)
        [3, BASE.UINT8],    // heart_rate (bpm)
        [4, BASE.UINT8],    // cadence (rpm)
      ]
    : hasAltitude
      ? [
          [253, BASE.UINT32], // timestamp
          [2, BASE.UINT16],   // altitude ((m + 500) * 5)
          [5, BASE.UINT32],   // distance (m * 100)
          [6, BASE.UINT16],   // speed (m/s * 1000)
          [7, BASE.UINT16],   // power (watts)
          [3, BASE.UINT8],    // heart_rate (bpm)
          [4, BASE.UINT8],    // cadence (rpm)
        ]
      : [
          [253, BASE.UINT32], // timestamp
          [5, BASE.UINT32],   // distance (m * 100)
          [6, BASE.UINT16],   // speed (m/s * 1000)
          [7, BASE.UINT16],   // power (watts)
          [3, BASE.UINT8],    // heart_rate (bpm)
          [4, BASE.UINT8],    // cadence (rpm)
        ];
  writeDefinition(data, 2, 20, recordFields);

  for (const s of ride.samples || []) {
    const ts = toFitTimestamp(startMs + (s.t || 0) * 1000);
    const distCm = Math.max(0, Math.round((s.d || 0) * 100));
    const speedMmS = Math.min(65534, Math.max(0, Math.round(((s.spd || 0) / 3.6) * 1000)));
    const power = s.p != null ? Math.min(65534, Math.max(0, Math.round(s.p))) : 0xffff;
    const hr = s.hr > 0 ? Math.min(254, Math.round(s.hr)) : 0xff;
    const cad = s.cad != null ? Math.min(254, Math.max(0, Math.round(s.cad))) : 0xff;
    const altRaw = s.ele != null ? Math.max(0, Math.min(65534, Math.round((s.ele + 500) * 5))) : 0xffff;
    if (hasGps) {
      const latSemi = s.lat != null ? Math.round(s.lat * DEG_TO_SEMICIRCLES) : 0x7fffffff;
      const lonSemi = s.lon != null ? Math.round(s.lon * DEG_TO_SEMICIRCLES) : 0x7fffffff;
      writeData(data, 2, recordFields, [ts, latSemi, lonSemi, altRaw, distCm, speedMmS, power, hr, cad]);
    } else if (hasAltitude) {
      writeData(data, 2, recordFields, [ts, altRaw, distCm, speedMmS, power, hr, cad]);
    } else {
      writeData(data, 2, recordFields, [ts, distCm, speedMmS, power, hr, cad]);
    }
  }

  // Timer stop event
  writeData(data, 1, eventFields, [endFit, 0, 4, 0]);

  const totalTimeMs = durationSec * 1000;
  const totalDistCm = Math.max(0, Math.round((ride.distanceMeters || 0) * 100));
  const avgSpeedMmS = Math.min(65534, Math.max(0, Math.round(((ride.avgSpeedKmh || 0) / 3.6) * 1000)));
  const avgPower = ride.avgPower > 0 ? Math.round(ride.avgPower) : 0xffff;
  const maxPower = ride.maxPower > 0 ? Math.round(ride.maxPower) : 0xffff;
  const avgHr = ride.avgHr > 0 ? Math.min(254, Math.round(ride.avgHr)) : 0xff;
  const maxHr = ride.maxHr > 0 ? Math.min(254, Math.round(ride.maxHr)) : 0xff;
  const avgCad = ride.avgCadence > 0 ? Math.min(254, Math.round(ride.avgCadence)) : 0xff;
  const np = ride.np > 0 ? Math.round(ride.np) : 0xffff;
  const tss10 = ride.tss > 0 ? Math.round(ride.tss * 10) : 0xffff;
  const if1000 = ride.ifactor > 0 ? Math.round(ride.ifactor * 1000) : 0xffff;
  const workJ = Math.max(0, Math.round((ride.kj || 0) * 1000));
  const calories = Math.min(65534, Math.max(0, Math.round(ride.kj || 0)));

  // ---- Local 3: lap (Global 19) ----
  const lapSummaries = buildLapSummaries(ride, startMs, durationSec);
  const lapFields = [
    [253, BASE.UINT32], // timestamp
    [2, BASE.UINT32],   // start_time
    [7, BASE.UINT32],   // total_elapsed_time (ms)
    [8, BASE.UINT32],   // total_timer_time (ms)
    [9, BASE.UINT32],   // total_distance (cm)
    [19, BASE.UINT16],  // avg_power
    [20, BASE.UINT16],  // max_power
    [15, BASE.UINT8],   // avg_heart_rate
    [16, BASE.UINT8],   // max_heart_rate
    [17, BASE.UINT8],   // avg_cadence
    [25, BASE.ENUM],    // sport: 2 = cycling
    [39, BASE.ENUM],    // sub_sport: 58 = virtual_activity (with GPS) or 6 = indoor_cycling
  ];
  writeDefinition(data, 3, 19, lapFields);
  for (const lap of lapSummaries) {
    const lapStartFit = toFitTimestamp(startMs + lap.startSec * 1000);
    const lapEndFit = toFitTimestamp(startMs + lap.endSec * 1000);
    const lapTimeMs = lap.durationSec * 1000;
    const lapDistCm = Math.max(0, Math.round((lap.distanceMeters || 0) * 100));
    const lapAvgP = lap.avgPower > 0 ? Math.min(65534, Math.round(lap.avgPower)) : 0xffff;
    const lapMaxP = lap.maxPower > 0 ? Math.min(65534, Math.round(lap.maxPower)) : 0xffff;
    const lapAvgHr = lap.avgHr > 0 ? Math.min(254, Math.round(lap.avgHr)) : 0xff;
    const lapMaxHr = lap.maxHr > 0 ? Math.min(254, Math.round(lap.maxHr)) : 0xff;
    const lapAvgCad = lap.avgCadence > 0 ? Math.min(254, Math.round(lap.avgCadence)) : 0xff;
    writeData(data, 3, lapFields, [
      lapEndFit, lapStartFit, lapTimeMs, lapTimeMs, lapDistCm,
      lapAvgP, lapMaxP, lapAvgHr, lapMaxHr, lapAvgCad, 2, subSport,
    ]);
  }

  // ---- Local 4: session (Global 18) ----
  const totalAscent = hasAltitude && ride.elevationGainM > 0 ? Math.min(65534, Math.round(ride.elevationGainM)) : 0xffff;
  const sessionFields = [
    [253, BASE.UINT32], // timestamp
    [2, BASE.UINT32],   // start_time
    [5, BASE.ENUM],     // sport = 2 (cycling)
    [6, BASE.ENUM],     // sub_sport = 58 (virtual_activity) or 6 (indoor_cycling)
    [7, BASE.UINT32],   // total_elapsed_time (ms)
    [8, BASE.UINT32],   // total_timer_time (ms)
    [9, BASE.UINT32],   // total_distance (cm)
    [11, BASE.UINT16],  // total_calories
    [14, BASE.UINT16],  // avg_speed (mm/s)
    [16, BASE.UINT8],   // avg_heart_rate
    [17, BASE.UINT8],   // max_heart_rate
    [18, BASE.UINT8],   // avg_cadence
    [20, BASE.UINT16],  // avg_power
    [21, BASE.UINT16],  // max_power
    [22, BASE.UINT16],  // total_ascent (m)
    [34, BASE.UINT16],  // normalized_power
    [35, BASE.UINT16],  // training_stress_score (x10)
    [36, BASE.UINT16],  // intensity_factor (x1000)
    [48, BASE.UINT32],  // total_work (joules)
    [25, BASE.UINT16],  // first_lap_index
    [26, BASE.UINT16],  // num_laps
  ];
  writeDefinition(data, 4, 18, sessionFields);
  writeData(data, 4, sessionFields, [
    endFit, startFit, 2, subSport, totalTimeMs, totalTimeMs, totalDistCm,
    calories, avgSpeedMmS, avgHr, maxHr, avgCad, avgPower, maxPower, totalAscent,
    np, tss10, if1000, workJ, 0, lapSummaries.length,
  ]);

  // ---- Local 5: activity (Global 34) ----
  const activityFields = [
    [253, BASE.UINT32], // timestamp
    [0, BASE.UINT32],   // total_timer_time (ms)
    [1, BASE.UINT16],   // num_sessions
    [2, BASE.ENUM],     // type = 0 (manual)
    [3, BASE.ENUM],     // event = 26 (activity)
    [4, BASE.ENUM],     // event_type = 1 (stop)
  ];
  writeDefinition(data, 5, 34, activityFields);
  writeData(data, 5, activityFields, [endFit, totalTimeMs, 1, 0, 26, 1]);

  const dataBytes = data.toUint8Array();

  // ---- Assemble 14-byte FIT Header + Data + 2-byte File CRC ----
  const totalLen = 14 + dataBytes.length + 2;
  const file = new Uint8Array(totalLen);
  const view = new DataView(file.buffer);

  file[0] = 14;         // Header size
  file[1] = 0x10;       // Protocol version 1.0
  view.setUint16(2, 2132, true); // Profile version 21.32
  view.setUint32(4, dataBytes.length, true); // Data size
  file[8] = 0x2e;       // '.'
  file[9] = 0x46;       // 'F'
  file[10] = 0x49;      // 'I'
  file[11] = 0x54;      // 'T'
  const headerCrc = computeFitCrc(file, 0, 12);
  view.setUint16(12, headerCrc, true);

  file.set(dataBytes, 14);
  const fileCrc = computeFitCrc(file, 0, 14 + dataBytes.length);
  view.setUint16(14 + dataBytes.length, fileCrc, true);

  return file;
}

export function downloadFit(ride, options = {}) {
  const bytes = buildFitBytes(ride, options);
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const safeName = (ride.title || 'veloforge-ride').replace(/[^a-z0-9-_]+/gi, '_').slice(0, 48);
  const dateStr = new Date(ride.startedAt).toISOString().slice(0, 10);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${dateStr}_${safeName}.fit`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 200);
}
