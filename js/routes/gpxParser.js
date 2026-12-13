// ============================================================================
// Strava GPX Route Parser, Elevation/Gradient Smoother & Built-in Sample Routes
// ============================================================================

const EARTH_RADIUS_M = 6371000;

function haversineMeters(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Process raw GPS points [{ lat, lon, ele }] into a smoothed, resampled route
 * suitable for smooth smart trainer gradient control (~25m spacing).
 */
export function buildProcessedRoute({ id, name, description = '', category = 'Imported', builtin = false, rawPoints, hasElevation = true }) {
  if (!rawPoints || rawPoints.length < 2) {
    throw new Error('GPX file must contain at least 2 valid trackpoints.');
  }

  // Find first finite elevation to backfill any leading missing <ele> tags
  const firstValidEle = rawPoints.find((p) => Number.isFinite(p.ele))?.ele ?? 0;
  const anyElePresent = hasElevation && rawPoints.some((p) => Number.isFinite(p.ele));

  // 1. Compute cumulative distance along raw points
  const rawWithDist = [];
  let cumDist = 0;
  for (let i = 0; i < rawPoints.length; i++) {
    const p = rawPoints[i];
    if (i > 0) {
      const prev = rawPoints[i - 1];
      const step = haversineMeters(prev.lat, prev.lon, p.lat, p.lon);
      if (step < 0.5 && i < rawPoints.length - 1) continue; // skip duplicate stationary points
      cumDist += step;
    }
    rawWithDist.push({
      lat: p.lat,
      lon: p.lon,
      ele: Number.isFinite(p.ele) ? p.ele : (rawWithDist[rawWithDist.length - 1]?.ele ?? firstValidEle),
      d: cumDist,
    });
  }

  const totalDistanceM = rawWithDist[rawWithDist.length - 1]?.d || 0;
  if (totalDistanceM < 100) {
    throw new Error('GPX route is too short (under 100 meters).');
  }

  // 2. Resample to uniform spacing (25m for <40km, up to 50m for long gran fondos)
  const stepM = totalDistanceM > 60000 ? 50 : totalDistanceM > 25000 ? 35 : 25;
  const sampled = [];
  let rawIdx = 0;

  for (let d = 0; d <= totalDistanceM; d += stepM) {
    while (rawIdx < rawWithDist.length - 2 && rawWithDist[rawIdx + 1].d < d) {
      rawIdx++;
    }
    const a = rawWithDist[rawIdx];
    const b = rawWithDist[rawIdx + 1] || a;
    const span = Math.max(0.001, b.d - a.d);
    const t = Math.max(0, Math.min(1, (d - a.d) / span));
    sampled.push({
      d: Number(d.toFixed(1)),
      lat: Number((a.lat + (b.lat - a.lat) * t).toFixed(6)),
      lon: Number((a.lon + (b.lon - a.lon) * t).toFixed(6)),
      ele: a.ele + (b.ele - a.ele) * t,
    });
  }
  // Ensure final endpoint is exact
  const lastRaw = rawWithDist[rawWithDist.length - 1];
  if (totalDistanceM - sampled[sampled.length - 1].d > 2) {
    sampled.push({
      d: Number(totalDistanceM.toFixed(1)),
      lat: Number(lastRaw.lat.toFixed(6)),
      lon: Number(lastRaw.lon.toFixed(6)),
      ele: lastRaw.ele,
    });
  }

  // 3. Smooth elevation with Gaussian-like moving window (~75-100m radius) to kill GPS altitude spikes
  const smoothHalfWin = 2;
  const smoothedEle = sampled.map((_, i) => {
    let sum = 0;
    let wSum = 0;
    for (let k = -smoothHalfWin; k <= smoothHalfWin; k++) {
      const idx = Math.max(0, Math.min(sampled.length - 1, i + k));
      const weight = smoothHalfWin + 1 - Math.abs(k);
      sum += sampled[idx].ele * weight;
      wSum += weight;
    }
    return sum / wSum;
  });

  // 4. Compute smoothed gradient (%) and elevation gain/loss
  let elevationGainM = 0;
  let elevationLossM = 0;
  let minEleM = Infinity;
  let maxEleM = -Infinity;
  let maxGradePct = -100;
  let minGradePct = 100;

  const points = sampled.map((pt, i) => {
    const ele = Number(smoothedEle[i].toFixed(1));
    if (ele < minEleM) minEleM = ele;
    if (ele > maxEleM) maxEleM = ele;

    if (i > 0) {
      const diff = ele - smoothedEle[i - 1];
      if (diff > 0) elevationGainM += diff;
      else elevationLossM += Math.abs(diff);
    }

    // Look slightly ahead & behind (~50-75m span) for natural trainer slope feel
    const prevIdx = Math.max(0, i - 1);
    const nextIdx = Math.min(sampled.length - 1, i + 1);
    const dx = Math.max(1, sampled[nextIdx].d - sampled[prevIdx].d);
    const dy = smoothedEle[nextIdx] - smoothedEle[prevIdx];
    const grade = Math.max(-18, Math.min(22, Number(((dy / dx) * 100).toFixed(1))));

    if (grade > maxGradePct) maxGradePct = grade;
    if (grade < minGradePct) minGradePct = grade;

    return {
      d: pt.d,
      lat: pt.lat,
      lon: pt.lon,
      ele,
      grade,
    };
  });

  return {
    id: id || `route-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: (name || 'Imported GPX Route').trim(),
    description: description.trim(),
    category,
    builtin,
    totalDistanceM: Number(totalDistanceM.toFixed(1)),
    elevationGainM: Math.round(elevationGainM),
    elevationLossM: Math.round(elevationLossM),
    minEleM: Math.round(minEleM),
    maxEleM: Math.round(maxEleM),
    maxGradePct: Number(maxGradePct.toFixed(1)),
    minGradePct: Number(minGradePct.toFixed(1)),
    hasElevation: anyElePresent,
    points,
  };
}

function getElementsByLocalName(root, localName) {
  const lower = localName.toLowerCase();
  // getElementsByTagNameNS('*', ...) works across GPX 1.0, GPX 1.1, and prefixed XML namespaces
  const nsMatches = Array.from(root.getElementsByTagNameNS('*', localName));
  if (nsMatches.length > 0) return nsMatches;
  // Fallback case-insensitive traversal
  return Array.from(root.getElementsByTagName('*')).filter(
    (el) => (el.localName || el.tagName || '').toLowerCase() === lower
  );
}

function getDirectElevationValue(pointNode) {
  for (const child of pointNode.children || []) {
    const lname = (child.localName || child.tagName || '').toLowerCase();
    if (lname === 'ele' || lname === 'altitude' || lname === 'altitudemeters') {
      const val = parseFloat((child.textContent || '').trim());
      if (Number.isFinite(val)) return val;
    }
  }
  const nested = getElementsByLocalName(pointNode, 'ele')[0];
  if (nested) {
    const val = parseFloat((nested.textContent || '').trim());
    if (Number.isFinite(val)) return val;
  }
  return NaN;
}

/**
 * Parse a Strava (or Garmin / RideWithGPS / Komoot) .gpx XML file.
 */
export function parseGpxFile(filename, xmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Invalid GPX XML file.');
  }

  const nameEl = getElementsByLocalName(doc, 'name')[0];
  const descEl = getElementsByLocalName(doc, 'desc')[0];
  const name = nameEl?.textContent?.trim() || filename.replace(/\.gpx$/i, '');
  const description = descEl?.textContent?.trim() || `Imported from ${filename}`;

  // Prefer <trkpt> (Strava activities & routes), fallback to <rtept>
  let nodes = getElementsByLocalName(doc, 'trkpt');
  if (nodes.length < 2) {
    nodes = getElementsByLocalName(doc, 'rtept');
  }
  if (nodes.length < 2) {
    throw new Error('No <trkpt> or <rtept> GPS coordinates found in this GPX file.');
  }

  const rawPoints = [];
  let eleFoundCount = 0;
  for (const node of nodes) {
    const lat = parseFloat(node.getAttribute('lat'));
    const lon = parseFloat(node.getAttribute('lon'));
    const ele = getDirectElevationValue(node);
    if (Number.isFinite(ele)) eleFoundCount++;
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      rawPoints.push({ lat, lon, ele });
    }
  }

  return buildProcessedRoute({
    name,
    description,
    category: 'Strava / GPX',
    builtin: false,
    rawPoints,
    hasElevation: eleFoundCount > 0,
  });
}

/**
 * Enrich a GPX route that lacks <ele> tags using the free Open-Meteo Elevation API
 * (Copernicus DEM, CORS-enabled, no API key required).
 * Samples up to ~300 evenly spaced points along the course in batches of 90,
 * interpolates smoothly across all route points, and recalculates grade/climbing.
 */
export async function fetchElevationForRoute(route, onProgress = () => {}) {
  if (!route?.points?.length) {
    throw new Error('Route has no GPS coordinates.');
  }

  const pts = route.points;
  // Pick ~100m spacing (capped at 360 queries = 4 quick batches max)
  const targetSamples = Math.min(pts.length, Math.max(20, Math.min(360, Math.ceil(route.totalDistanceM / 100))));
  const sampleIndices = [];
  for (let i = 0; i < targetSamples; i++) {
    const idx = Math.round((i / Math.max(1, targetSamples - 1)) * (pts.length - 1));
    if (sampleIndices.length === 0 || sampleIndices[sampleIndices.length - 1] !== idx) {
      sampleIndices.push(idx);
    }
  }
  if (sampleIndices[sampleIndices.length - 1] !== pts.length - 1) {
    sampleIndices.push(pts.length - 1);
  }

  const batchSize = 90;
  const queriedElevations = new Map();

  for (let start = 0; start < sampleIndices.length; start += batchSize) {
    const batch = sampleIndices.slice(start, start + batchSize);
    const lats = batch.map((idx) => pts[idx].lat.toFixed(5)).join(',');
    const lons = batch.map((idx) => pts[idx].lon.toFixed(5)).join(',');
    onProgress(Math.min(95, Math.round((start / sampleIndices.length) * 100)));

    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Elevation service returned HTTP ${res.status}`);
    }
    const json = await res.json();
    if (!Array.isArray(json.elevation) || json.elevation.length !== batch.length) {
      throw new Error('Unexpected elevation response format.');
    }
    for (let j = 0; j < batch.length; j++) {
      const ele = Number(json.elevation[j]);
      if (Number.isFinite(ele)) {
        queriedElevations.set(batch[j], ele);
      }
    }
  }

  if (queriedElevations.size < 2) {
    throw new Error('Could not retrieve elevation data for these coordinates.');
  }

  // Linearly interpolate queried elevations across all route points
  const knownKeys = Array.from(queriedElevations.keys()).sort((a, b) => a - b);
  let kPtr = 0;
  const enrichedRaw = pts.map((p, idx) => {
    while (kPtr < knownKeys.length - 2 && knownKeys[kPtr + 1] < idx) {
      kPtr++;
    }
    const k0 = knownKeys[kPtr];
    const k1 = knownKeys[kPtr + 1] ?? k0;
    const e0 = queriedElevations.get(k0);
    const e1 = queriedElevations.get(k1);
    const t = k1 === k0 ? 0 : Math.max(0, Math.min(1, (idx - k0) / (k1 - k0)));
    return {
      lat: p.lat,
      lon: p.lon,
      ele: e0 + (e1 - e0) * t,
    };
  });

  onProgress(100);

  return buildProcessedRoute({
    id: route.id,
    name: route.name,
    description: route.description,
    category: route.category || 'Strava / GPX',
    builtin: false,
    rawPoints: enrichedRaw,
    hasElevation: true,
  });
}

// ============================================================================
// Built-in Demo Routes (so users can test GPX Sim + Virtual Shifting right away)
// ============================================================================

function generateProceduralRoute({ id, name, description, category, totalKm, shapeFn, eleFn }) {
  const steps = Math.round((totalKm * 1000) / 30);
  const rawPoints = [];
  for (let i = 0; i <= steps; i++) {
    const frac = i / steps;
    const { lat, lon } = shapeFn(frac);
    const ele = eleFn(frac, frac * totalKm);
    rawPoints.push({ lat, lon, ele });
  }
  return buildProcessedRoute({ id, name, description, category, builtin: true, rawPoints });
}

export const BUILTIN_ROUTES = [
  generateProceduralRoute({
    id: 'builtin-route-flat-coastal',
    name: 'Coastal Flats TT (12 km)',
    category: 'Flat',
    description: 'Fast, mostly flat coastal loop with gentle -1% to +2% rollers — ideal for testing SRAM Flat 50/37T gearing.',
    totalKm: 12,
    shapeFn: (t) => {
      const a = t * Math.PI * 2;
      return {
        lat: 37.82 + Math.sin(a) * 0.014 + Math.sin(a * 2) * 0.003,
        lon: -122.48 + Math.cos(a) * 0.022,
      };
    },
    eleFn: (t) => 24 + Math.sin(t * Math.PI * 6) * 8 + Math.sin(t * Math.PI * 2) * 10,
  }),

  generateProceduralRoute({
    id: 'builtin-route-rolling-valley',
    name: 'Rolling Valley Circuit (16 km)',
    category: 'Rolling',
    description: 'Punchy rollers from -4% descents up to +7% kickers — built for SRAM Rolling 48/35T or 24-Speed virtual shifting.',
    totalKm: 16,
    shapeFn: (t) => {
      const a = t * Math.PI * 2;
      return {
        lat: 40.02 + Math.sin(a) * 0.018 + Math.cos(a * 3) * 0.004,
        lon: -105.28 + Math.cos(a) * 0.028 + Math.sin(a * 2) * 0.005,
      };
    },
    eleFn: (t) => {
      return (
        1620 +
        Math.sin(t * Math.PI * 2) * 45 +
        Math.sin(t * Math.PI * 8) * 32 +
        Math.cos(t * Math.PI * 14) * 14
      );
    },
  }),

  generateProceduralRoute({
    id: 'builtin-route-alpine-col',
    name: 'Alpine Switchback Climb (10 km)',
    category: 'Climbing',
    description: 'Sustained 6–11% alpine ascent with hairpins and brief 3% relief benches — put the SRAM Climbing 46/33T × 10–36T cassette to work!',
    totalKm: 10,
    shapeFn: (t) => {
      // Winding mountain switchback road
      const climbLat = 45.09 + t * 0.055;
      const switchbacks = Math.sin(t * Math.PI * 10) * 0.0085 * (0.4 + 0.6 * t);
      return {
        lat: climbLat,
        lon: 6.07 + t * 0.032 + switchbacks,
      };
    },
    eleFn: (t, km) => {
      // 1km lead-in at 2%, then 8.5km climbing averaging ~8.2% with steeper ramps, 0.5km summit crest
      if (km < 1.0) return 720 + km * 22;
      const c = km - 1.0;
      const base = 742 + c * 78;
      const pitches = Math.sin(c * 2.1) * 18 + Math.cos(c * 4.3) * 7;
      return base + pitches;
    },
  }),
];
