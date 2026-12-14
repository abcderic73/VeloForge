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
  const totalDistMeters = (ride.distanceMeters || 0).toFixed(1);
  const totalTimeSec = (ride.durationSec || samples.length).toFixed(1);
  const calories = Math.round(ride.kj || 0); // ~1 kcal ≈ 1 kJ mechanical work on bike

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
    `      <Lap StartTime="${startIso}">`,
    `        <TotalTimeSeconds>${totalTimeSec}</TotalTimeSeconds>`,
    `        <DistanceMeters>${totalDistMeters}</DistanceMeters>`,
    `        <Calories>${calories}</Calories>`,
  ];

  if (ride.avgHr > 0) {
    lines.push(`        <AverageHeartRateBpm><Value>${Math.round(ride.avgHr)}</Value></AverageHeartRateBpm>`);
  }
  if (ride.maxHr > 0) {
    lines.push(`        <MaximumHeartRateBpm><Value>${Math.round(ride.maxHr)}</Value></MaximumHeartRateBpm>`);
  }
  lines.push('        <Intensity>Active</Intensity>');
  if (ride.avgCadence > 0) {
    lines.push(`        <Cadence>${Math.round(ride.avgCadence)}</Cadence>`);
  }
  lines.push('        <TriggerMethod>Manual</TriggerMethod>');
  lines.push('        <Track>');

  for (const s of samples) {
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
