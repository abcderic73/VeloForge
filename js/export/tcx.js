// ============================================================================
// TCX (Training Center XML) Ride Exporter
// Compatible with Strava, Garmin Connect, Intervals.icu, TrainingPeaks
// ============================================================================

export function buildTcxString(ride, { includeGps = true } = {}) {
  const startIso = new Date(ride.startedAt).toISOString();
  const samples = ride.samples || [];
  const rideHasGps = samples.some((s) => s.lat != null && s.lon != null);
  const hasGps = Boolean(includeGps && rideHasGps);
  const rideHasElevation = (ride.elevationGainM || 0) > 0
    || samples.some((s) => s.ele != null && Math.abs(s.ele) > 0.05);
  const includeAltitude = hasGps || (!rideHasGps && rideHasElevation);
  const totalDurationSec = Math.max(1, Math.round(ride.durationSec || samples.length || 1));
  const rawLaps = Array.isArray(ride.laps) && ride.laps.length > 0
    ? ride.laps
    : [{ startSec: 0, endSec: totalDurationSec, trigger: 'manual' }];

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<TrainingCenterDatabase',
    '  xsi:schemaLocation="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2 http://www.garmin.com/xmlschemas/TrainingCenterDatabasev2.xsd"',
    '  xmlns:ns5="http://www.garmin.com/xmlschemas/ActivityGoals/v1"',
    '  xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2"',
    '  xmlns:ns2="http://www.garmin.com/xmlschemas/UserProfile/v2"',
    '  xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"',
    '  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    '  <Activities>',
    '    <Activity Sport="Biking">',
    `      <Id>${startIso}</Id>`,
  ];

  const isSingleFullLap = rawLaps.length === 1 && !Array.isArray(ride.laps);
  for (const lap of rawLaps) {
    const s0 = Math.max(0, Math.round(Number(lap.startSec) || 0));
    const s1 = Math.min(totalDurationSec, Math.round(Number(lap.endSec ?? totalDurationSec)));
    const lapSamples = isSingleFullLap
      ? samples
      : samples.filter((s) => (s.t || 0) > s0 && (s.t || 0) <= s1);
    const lapStartIso = new Date(ride.startedAt + s0 * 1000).toISOString();
    const lapTimeSec = Math.max(1, s1 - s0).toFixed(1);

    let lapDistM = Number(ride.distanceMeters || 0);
    let lapCal = Math.round(ride.kj || 0);
    let lapAvgHr = ride.avgHr || 0;
    let lapMaxHr = ride.maxHr || 0;
    let lapAvgCad = ride.avgCadence || 0;

    if (!isSingleFullLap) {
      let sumHr = 0, maxHr = 0, hrCount = 0;
      let sumCad = 0, cadCount = 0;
      let sumJoules = 0;
      for (const pt of lapSamples) {
        if (pt.hr > 0) { sumHr += pt.hr; if (pt.hr > maxHr) maxHr = pt.hr; hrCount++; }
        if (pt.cad > 0) { sumCad += pt.cad; cadCount++; }
        if (pt.p > 0) sumJoules += pt.p;
      }
      const prevDist = s0 === 0 ? 0 : (samples.find((s) => (s.t || 0) >= s0)?.d ?? 0);
      const endDist = lapSamples.length ? (lapSamples[lapSamples.length - 1].d ?? prevDist) : prevDist;
      lapDistM = Math.max(0, endDist - prevDist);
      lapCal = Math.round(sumJoules / 1000);
      lapAvgHr = hrCount ? sumHr / hrCount : 0;
      lapMaxHr = maxHr;
      lapAvgCad = cadCount ? sumCad / cadCount : 0;
    }

    lines.push(`      <Lap StartTime="${lapStartIso}">`);
    lines.push(`        <TotalTimeSeconds>${lapTimeSec}</TotalTimeSeconds>`);
    lines.push(`        <DistanceMeters>${lapDistM.toFixed(1)}</DistanceMeters>`);
    lines.push(`        <Calories>${lapCal}</Calories>`);
    if (lapAvgHr > 0) {
      lines.push(`        <AverageHeartRateBpm><Value>${Math.round(lapAvgHr)}</Value></AverageHeartRateBpm>`);
    }
    if (lapMaxHr > 0) {
      lines.push(`        <MaximumHeartRateBpm><Value>${Math.round(lapMaxHr)}</Value></MaximumHeartRateBpm>`);
    }
    lines.push('        <Intensity>Active</Intensity>');
    if (lapAvgCad > 0) {
      lines.push(`        <Cadence>${Math.round(lapAvgCad)}</Cadence>`);
    }
    lines.push(`        <TriggerMethod>${lap.trigger === 'workout' ? 'Time' : 'Manual'}</TriggerMethod>`);
    lines.push('        <Track>');

    for (const s of lapSamples) {
      const tIso = new Date(ride.startedAt + s.t * 1000).toISOString();
      const speedMps = ((s.spd || 0) / 3.6).toFixed(3);
      lines.push('          <Trackpoint>');
      lines.push(`            <Time>${tIso}</Time>`);
      if (hasGps && s.lat != null && s.lon != null) {
        lines.push('            <Position>');
        lines.push(`              <LatitudeDegrees>${Number(s.lat).toFixed(6)}</LatitudeDegrees>`);
        lines.push(`              <LongitudeDegrees>${Number(s.lon).toFixed(6)}</LongitudeDegrees>`);
        lines.push('            </Position>');
      }
      if (includeAltitude && s.ele != null) {
        lines.push(`            <AltitudeMeters>${Number(s.ele).toFixed(1)}</AltitudeMeters>`);
      }
      lines.push(`            <DistanceMeters>${(s.d || 0).toFixed(1)}</DistanceMeters>`);
      if (s.hr > 0) {
        lines.push(`            <HeartRateBpm><Value>${Math.round(s.hr)}</Value></HeartRateBpm>`);
      }
      if (s.cad != null) {
        lines.push(`            <Cadence>${Math.min(254, Math.max(0, Math.round(s.cad)))}</Cadence>`);
      }
      lines.push('            <Extensions>');
      lines.push('              <ns3:TPX>');
      lines.push(`                <ns3:Speed>${speedMps}</ns3:Speed>`);
      if (s.p != null) {
        lines.push(`                <ns3:Watts>${Math.max(0, Math.round(s.p))}</ns3:Watts>`);
      }
      lines.push('              </ns3:TPX>');
      lines.push('            </Extensions>');
      lines.push('          </Trackpoint>');
    }

    lines.push('        </Track>');
    lines.push('      </Lap>');
  }

  lines.push('      <Creator xsi:type="Device_t">');
  lines.push('        <Name>VeloForge BLE Trainer</Name>');
  lines.push('      </Creator>');
  lines.push('    </Activity>');
  lines.push('  </Activities>');
  lines.push('</TrainingCenterDatabase>');

  return lines.join('\n');
}

export function downloadTcx(ride, options = {}) {
  const xml = buildTcxString(ride, options);
  const blob = new Blob([xml], { type: 'application/vnd.garmin.tcx+xml' });
  const safeName = (ride.title || 'veloforge-ride').replace(/[^a-z0-9-_]+/gi, '_').slice(0, 48);
  const dateStr = new Date(ride.startedAt).toISOString().slice(0, 10);
  triggerDownload(blob, `${dateStr}_${safeName}.tcx`);
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 200);
}
