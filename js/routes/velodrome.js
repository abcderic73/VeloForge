// ============================================================================
// Velodrome Track Module (Reversible via FEATURES.velodrome in js/config.js)
//  - Exact UCI 250m track geometry & GPS footprint (Velódromo Bicentenario)
//  - Banking angle, curvature & centripetal G-load telemetry along each lap
//  - Altitude air density, wood surface rolling resistance & track aero presets
//  - High-detail HTML5 Canvas visualizers (Card Thumb, Top-Down UCI Track,
//    and Pro Track Timing Board / Lap Splits Chart)
// ============================================================================

import { getPowerZone, formatDuration } from '../utils/metrics.js';

export const TRACK_AERO_PRESETS = {
  pursuit: {
    id: 'pursuit',
    name: 'Pursuit / Aero Bars',
    shortName: 'Pursuit Aero',
    cda: 0.215,
    description: 'UCI Hour Record / Individual Pursuit aero tuck (CdA 0.215)',
  },
  drops: {
    id: 'drops',
    name: 'Track Drops (Mass Start)',
    shortName: 'Track Drops',
    cda: 0.275,
    description: 'Scratch / Points / Sprint track drops position (CdA 0.275)',
  },
  hoods: {
    id: 'hoods',
    name: 'Road Comparison (Hoods)',
    shortName: 'Road Hoods',
    cda: 0.32,
    description: 'Standard road bike aerodynamic drag for comparison (CdA 0.320)',
  },
};

export const TRACK_EVENTS = {
  free: {
    id: 'free',
    name: 'Open Track (Endless Laps)',
    shortName: 'Open Track',
    targetLaps: null,
    targetDurationSec: null,
  },
  kilo: {
    id: 'kilo',
    name: '1 km Time Trial (4 Laps)',
    shortName: '1 km Kilo',
    targetLaps: 4,
    targetDurationSec: null,
  },
  pursuit: {
    id: 'pursuit',
    name: '4 km Individual Pursuit (16 Laps)',
    shortName: '4 km Pursuit',
    targetLaps: 16,
    targetDurationSec: null,
  },
  scratch: {
    id: 'scratch',
    name: '10 km Scratch Race (40 Laps)',
    shortName: '10 km Scratch',
    targetLaps: 40,
    targetDurationSec: null,
  },
  hour: {
    id: 'hour',
    name: 'UCI Hour Record (60:00)',
    shortName: 'Hour Record',
    targetLaps: null,
    targetDurationSec: 3600,
  },
};

// ============================================================================
// Built-in Velodrome Definitions
// ============================================================================

export const VELODROME_DEFINITIONS = [
  {
    id: 'velo-aguascalientes-bicentenario',
    name: 'Velódromo Bicentenario (Aguascalientes)',
    shortName: 'AGUASCALIENTES',
    location: 'Aguascalientes, Mexico',
    category: 'Velodrome',
    description:
      'World-record 250 m indoor Siberian spruce velodrome at 1,887 m altitude (Peter Junek design, 42° banked turns, thin high-altitude air).',
    centerLat: 21.897675,
    centerLon: -102.283712,
    gpsRotationDeg: 104.4,   // Real building major axis: ~14.4° west of North (NNW–SSE)
    elevationM: 1887,
    lapLengthM: 250,
    straightLengthM: 38,     // Two 38m straights (76m) + two 87m 180° bends (174m) = 250.0m exact
    finishOffsetFromCenterM: 10, // Finish line sits 10m east of home-straight midpoint (9m before Turn 1)
    minBankDeg: 13.0,
    maxBankDeg: 42.0,
    apexRadiusM: 22.5,       // Tighter transition-curve apex radius for realistic centripetal G-load
    surface: 'Siberian Spruce Wood',
    woodTone: '#c88c4b',
    physics: {
      rho: 0.985,            // ~1,887m elevation + ~24°C indoor velodrome air (~19.6% lower drag than sea level)
      crr: 0.0018,           // Polished indoor wood + high-pressure track tubulars
      bikeKg: 7.0,           // Track bike mass
      defaultAeroId: 'pursuit',
    },
  },
];

// ============================================================================
// Exact Parametric 250 m Stadium Geometry + Banking / Curvature Sampler
// ============================================================================

function getOvalGeometry(def) {
  const lapLen = def.lapLengthM || 250;
  const L = def.straightLengthM || 38;
  const bendArc = (lapLen - 2 * L) / 2; // 87.0m per 180° bend
  const R = bendArc / Math.PI;          // 27.693m geometric stadium radius
  const finishOffset = Math.max(-L / 2 + 1, Math.min(L / 2 - 1, def.finishOffsetFromCenterM ?? 10));
  return { lapLen, L, bendArc, R, finishOffset };
}

/**
 * Sample local oval position (x, y in meters), heading (radians), section name,
 * banking angle (degrees), and effective curvature (1/m) at lap distance s (0..lapLen).
 * Counter-clockwise travel: East along Home Straight -> Turn 1-2 -> West along Back Straight -> Turn 3-4.
 */
export function sampleVelodromeAt(def, rawS) {
  const { lapLen, L, bendArc, R, finishOffset } = getOvalGeometry(def);
  const s = ((rawS % lapLen) + lapLen) % lapLen;

  // Map s=0 at Finish Line (home straight at x = +finishOffset, y = -R)
  // Canonical coordinate u=0 starts at start of Home Straight (x = -L/2, y = -R)
  const uStart = L / 2 + finishOffset;
  const u = (s + uStart) % lapLen;

  const minBank = def.minBankDeg ?? 13.0;
  const maxBank = def.maxBankDeg ?? 42.0;
  const apexRadius = def.apexRadiusM ?? 22.5;

  let x = 0;
  let y = 0;
  let heading = 0;
  let section = 'Home Straight';
  let bendFactor = 0; // 0 on straight, 1 at turn apex

  if (u < L) {
    // Home straight: (-L/2, -R) -> (+L/2, -R), heading East (0)
    x = -L / 2 + u;
    y = -R;
    heading = 0;
    section = 'Home Straight';
    // Gentle entry/exit banking transition near ends of straight (last 6m)
    const distToEnd = Math.min(u, L - u);
    bendFactor = distToEnd < 6 ? 0.14 * (1 - distToEnd / 6) : 0;
  } else if (u < L + bendArc) {
    // Turn 1-2: centered at (+L/2, 0), angle -pi/2 -> +pi/2
    const arcPos = u - L;
    const phi = -Math.PI / 2 + (arcPos / bendArc) * Math.PI;
    x = L / 2 + R * Math.cos(phi);
    y = R * Math.sin(phi);
    heading = phi + Math.PI / 2;
    section = 'Turn 1–2';
    // Smooth cosine banking curve peaking through the center of the bend
    const t = arcPos / bendArc; // 0..1
    bendFactor = 0.14 + 0.86 * Math.pow(Math.sin(t * Math.PI), 0.72);
  } else if (u < 2 * L + bendArc) {
    // Back straight: (+L/2, +R) -> (-L/2, +R), heading West (pi)
    const stPos = u - (L + bendArc);
    x = L / 2 - stPos;
    y = R;
    heading = Math.PI;
    section = 'Back Straight';
    const distToEnd = Math.min(stPos, L - stPos);
    bendFactor = distToEnd < 6 ? 0.14 * (1 - distToEnd / 6) : 0;
  } else {
    // Turn 3-4: centered at (-L/2, 0), angle +pi/2 -> +3pi/2
    const arcPos = u - (2 * L + bendArc);
    const phi = Math.PI / 2 + (arcPos / bendArc) * Math.PI;
    x = -L / 2 + R * Math.cos(phi);
    y = R * Math.sin(phi);
    heading = phi + Math.PI / 2;
    section = 'Turn 3–4';
    const t = arcPos / bendArc;
    bendFactor = 0.14 + 0.86 * Math.pow(Math.sin(t * Math.PI), 0.72);
  }

  const bankAngleDeg = minBank + (maxBank - minBank) * bendFactor;
  // Smooth curvature proportional to bend transition (0 on straights, 1/apexRadius at apex)
  const curvatureInvM = (section.startsWith('Turn') ? bendFactor : 0) / apexRadius;

  return {
    s,
    x,
    y,
    heading,
    section,
    bankAngleDeg: Number(bankAngleDeg.toFixed(1)),
    curvatureInvM,
    L,
    R,
    lapLen,
    finishOffset,
  };
}

/**
 * Compute centripetal normal-force multiplier (G-load) in a turn at speed v (m/s).
 * Returns 1.00 on straights, ~1.30-1.75 in banked bends at race pace.
 */
export function computeCornerGLoad(speedMps, curvatureInvM) {
  const v = Math.max(0, speedMps || 0);
  const k = Math.max(0, curvatureInvM || 0);
  if (v <= 0.1 || k <= 0) return 1.0;
  const latAccelG = (v * v * k) / 9.80665;
  return Math.sqrt(1 + latAccelG * latAccelG);
}

/**
 * Build processed VeloForge route objects for all built-in velodromes.
 * Produces 125 evenly spaced GPS points (2.0m spacing) placed accurately on
 * the real-world facility coordinates.
 */
export function buildVelodromeRoutes(buildProcessedRoute) {
  return VELODROME_DEFINITIONS.map((def) => {
    const numSteps = 125; // 2.0m per segment for a 250m track
    const metersPerLat = (Math.PI / 180) * 6371000; // matches haversine EARTH_RADIUS_M
    const metersPerLon = metersPerLat * Math.cos((def.centerLat * Math.PI) / 180);
    const rotRad = ((def.gpsRotationDeg || 0) * Math.PI) / 180;
    const cosR = Math.cos(rotRad);
    const sinR = Math.sin(rotRad);

    const rawPoints = [];
    for (let i = 0; i <= numSteps; i++) {
      const s = (i / numSteps) * def.lapLengthM;
      const sample = sampleVelodromeAt(def, s);
      const eastM = sample.x * cosR - sample.y * sinR;
      const northM = sample.x * sinR + sample.y * cosR;
      rawPoints.push({
        lat: Number((def.centerLat + northM / metersPerLat).toFixed(7)),
        lon: Number((def.centerLon + eastM / metersPerLon).toFixed(7)),
        ele: def.elevationM,
      });
    }

    const processed = buildProcessedRoute({
      id: def.id,
      name: def.name,
      location: def.location,
      description: def.description,
      category: def.category,
      builtin: true,
      hasElevation: true,
      rawPoints,
    });

    // Enforce exact nominal lap length & attach rich velodrome metadata
    processed.totalDistanceM = def.lapLengthM;
    processed.velodrome = { ...def };
    processed.physics = { ...def.physics };
    return processed;
  });
}

// ============================================================================
// High-Detail Canvas Visualizers for Velodrome Mode
// ============================================================================

function isLightTheme() {
  return typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'light';
}

function prepCanvas(canvas) {
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(10, Math.floor(rect.width || canvas.clientWidth || 300));
  const h = Math.max(10, Math.floor(rect.height || canvas.clientHeight || 120));
  const dpr = Math.min((typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1, 2);
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function stadiumPath(ctx, cx, cy, halfStraightPx, radiusPx) {
  ctx.beginPath();
  ctx.moveTo(cx - halfStraightPx, cy + radiusPx);
  ctx.lineTo(cx + halfStraightPx, cy + radiusPx);
  ctx.arc(cx + halfStraightPx, cy, radiusPx, Math.PI / 2, -Math.PI / 2, true);
  ctx.lineTo(cx - halfStraightPx, cy - radiusPx);
  ctx.arc(cx - halfStraightPx, cy, radiusPx, -Math.PI / 2, Math.PI / 2, true);
  ctx.closePath();
}

function hexAlpha(hex, alpha) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Draw compact miniature UCI velodrome preview on Routes Library cards
 */
export function drawVelodromeThumb(canvas, route) {
  const prep = prepCanvas(canvas);
  if (!prep || !route?.velodrome) return;
  const { ctx, w, h } = prep;
  const def = route.velodrome;
  const light = isLightTheme();

  const padX = 14;
  const padY = 10;
  const availW = w - padX * 2;
  const availH = h - padY * 2;
  const outerR = Math.min(availH * 0.45, availW * 0.24);
  const halfStraight = Math.max(12, Math.min(availW * 0.22, outerR * 0.85));
  const trackW = Math.max(8, outerR * 0.42);
  const cx = w / 2;
  const cy = h / 2;

  // Outer balustrade shadow
  stadiumPath(ctx, cx, cy, halfStraight, outerR + 1.5);
  ctx.fillStyle = light ? 'rgba(15, 23, 42, 0.14)' : 'rgba(248, 250, 252, 0.14)';
  ctx.fill();

  // Wood track surface
  stadiumPath(ctx, cx, cy, halfStraight, outerR);
  const woodGrad = ctx.createLinearGradient(cx - halfStraight - outerR, cy, cx + halfStraight + outerR, cy);
  woodGrad.addColorStop(0, '#9c632d');
  woodGrad.addColorStop(0.24, '#d29a59');
  woodGrad.addColorStop(0.5, '#dfac6b');
  woodGrad.addColorStop(0.76, '#d29a59');
  woodGrad.addColorStop(1, '#9c632d');
  ctx.fillStyle = woodGrad;
  ctx.fill();

  // Blue Côte d'Azur apron
  const innerR = Math.max(4, outerR - trackW);
  stadiumPath(ctx, cx, cy, halfStraight, innerR + 3.2);
  ctx.fillStyle = '#0284c7';
  ctx.fill();

  // Infield
  stadiumPath(ctx, cx, cy, halfStraight, innerR);
  ctx.fillStyle = light ? '#e2e8f0' : '#0f172a';
  ctx.fill();

  // Black measurement line & Red sprinter line
  stadiumPath(ctx, cx, cy, halfStraight, innerR + 4.4);
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  stadiumPath(ctx, cx, cy, halfStraight, innerR + trackW * 0.34);
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Finish line tick on home straight
  const finishX = cx + halfStraight * 0.45;
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(finishX, cy + innerR + 3);
  ctx.lineTo(finishX, cy + outerR);
  ctx.stroke();

  // Infield caption
  ctx.fillStyle = light ? '#334155' : 'rgba(226, 232, 240, 0.85)';
  ctx.font = '700 9px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${def.lapLengthM}m • ${def.maxBankDeg}° BANK`, cx, cy - 5);
  ctx.fillStyle = '#38bdf8';
  ctx.font = '600 8.5px monospace';
  ctx.fillText(`${def.elevationM}m ALT`, cx, cy + 6);
  ctx.textAlign = 'start';
  ctx.textBaseline = 'alphabetic';
}

/**
 * Draw full high-detail top-down UCI Velodrome with wood planking, banking
 * shading, Côte d'Azur apron, black/red/blue lines, sprint/pursuit markings,
 * live rider dot + fading slipstream trail, and banking/G-load corner badge.
 */
export function drawVelodromeTrackLive(canvas, { route, distanceM = 0, trackState = null }) {
  const prep = prepCanvas(canvas);
  if (!prep || !route?.velodrome) return;
  const { ctx, w, h } = prep;
  const def = route.velodrome;
  const light = isLightTheme();
  const { lapLen, L, R, finishOffset } = getOvalGeometry(def);

  const trackWidthM = 7.5; // UCI standard 7.0–7.5m track width
  const apronWidthM = 2.6; // Blue Côte d'Azur inner apron
  const totalOuterHalfW = L / 2 + R + trackWidthM + 2;
  const totalOuterHalfH = R + trackWidthM + 2;

  const padX = 14;
  const padTop = 16;
  const padBot = 24;
  const scale = Math.min(
    (w - padX * 2) / (totalOuterHalfW * 2),
    (h - padTop - padBot) / (totalOuterHalfH * 2)
  );

  const cx = w / 2;
  const cy = padTop + (h - padTop - padBot) / 2;
  const halfStraightPx = (L / 2) * scale;
  const blackR = R * scale;
  const outerR = (R + trackWidthM) * scale;
  const apronOuterR = Math.max(4, blackR - 0.5 * scale);
  const infieldR = Math.max(3, apronOuterR - apronWidthM * scale);
  const redR = (R + 1.35) * scale;
  const stayerR = (R + 3.45) * scale;

  // Map track local meters (x east, y north) -> canvas pixels (y inverted)
  const toPx = (mx, my) => ({
    px: cx + mx * scale,
    py: cy - my * scale,
  });

  // 1. Outer balustrade border
  stadiumPath(ctx, cx, cy, halfStraightPx, outerR + 2.5);
  ctx.fillStyle = light ? 'rgba(15, 23, 42, 0.22)' : 'rgba(248, 250, 252, 0.22)';
  ctx.fill();

  // 2. Siberian Spruce wooden surface with horizontal banking shading (darker steep ends, warm lit straights)
  stadiumPath(ctx, cx, cy, halfStraightPx, outerR);
  const woodGrad = ctx.createLinearGradient(cx - halfStraightPx - outerR, cy, cx + halfStraightPx + outerR, cy);
  woodGrad.addColorStop(0.0, '#854d1e');
  woodGrad.addColorStop(0.18, '#b97a3d');
  woodGrad.addColorStop(0.36, '#d9a464');
  woodGrad.addColorStop(0.50, '#e3b374');
  woodGrad.addColorStop(0.64, '#d9a464');
  woodGrad.addColorStop(0.82, '#b97a3d');
  woodGrad.addColorStop(1.0, '#854d1e');
  ctx.fillStyle = woodGrad;
  ctx.fill();

  // Subtle concentric wood-plank texture rings
  ctx.strokeStyle = 'rgba(69, 34, 8, 0.18)';
  ctx.lineWidth = 0.8;
  for (let frac = 0.2; frac <= 0.85; frac += 0.22) {
    stadiumPath(ctx, cx, cy, halfStraightPx, blackR + (outerR - blackR) * frac);
    ctx.stroke();
  }

  // 3. Blue Côte d'Azur apron
  stadiumPath(ctx, cx, cy, halfStraightPx, apronOuterR);
  ctx.fillStyle = '#0284c7';
  ctx.fill();

  // 4. Inner infield floor
  stadiumPath(ctx, cx, cy, halfStraightPx, infieldR);
  ctx.fillStyle = light ? '#f1f5f9' : '#0b1220';
  ctx.fill();
  ctx.strokeStyle = light ? 'rgba(15,23,42,0.18)' : 'rgba(148,163,184,0.22)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // 5. UCI regulation track lines: Black measurement, Red sprinter, Blue stayer
  stadiumPath(ctx, cx, cy, halfStraightPx, blackR);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  stadiumPath(ctx, cx, cy, halfStraightPx, redR);
  ctx.strokeStyle = '#dc2626';
  ctx.lineWidth = 1.25;
  ctx.stroke();

  stadiumPath(ctx, cx, cy, halfStraightPx, stayerR);
  ctx.strokeStyle = '#2563eb';
  ctx.lineWidth = 1.1;
  ctx.stroke();

  // 6. Track markings: Finish line, Pursuit lines (both straights), 200m line
  // Finish line (black center stripe inside white band across home straight)
  const finX = cx + finishOffset * scale;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 4.2;
  ctx.beginPath();
  ctx.moveTo(finX, cy + apronOuterR);
  ctx.lineTo(finX, cy + outerR);
  ctx.stroke();
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(finX, cy + apronOuterR);
  ctx.lineTo(finX, cy + outerR);
  ctx.stroke();

  // Pursuit lines (red ticks at midpoints of both straights)
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(cx, cy + apronOuterR);
  ctx.lineTo(cx, cy + (R + trackWidthM * 0.52) * scale);
  ctx.moveTo(cx, cy - apronOuterR);
  ctx.lineTo(cx, cy - (R + trackWidthM * 0.52) * scale);
  ctx.stroke();

  // 200m Flying Sprint line (white tick at s = 50m, i.e., 200m before finish)
  const pt200 = sampleVelodromeAt(def, lapLen - 200);
  const nx = Math.cos(pt200.heading - Math.PI / 2); // outward normal (right of CCW motion)
  const ny = Math.sin(pt200.heading - Math.PI / 2);
  const p200In = toPx(pt200.x - nx * 0.4, pt200.y - ny * 0.4);
  const p200Out = toPx(pt200.x + nx * trackWidthM, pt200.y + ny * trackWidthM);
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(p200In.px, p200In.py);
  ctx.lineTo(p200Out.px, p200Out.py);
  ctx.stroke();

  // 7. Infield branding & direction arrow (counter-clockwise)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = light ? 'rgba(15, 23, 42, 0.72)' : 'rgba(226, 232, 240, 0.78)';
  ctx.font = '800 10px sans-serif';
  ctx.fillText(def.shortName || 'VELODROME', cx, cy - 8);
  ctx.fillStyle = '#38bdf8';
  ctx.font = '700 9px monospace';
  ctx.fillText(`${def.lapLengthM}m • ${def.elevationM}m ALT`, cx, cy + 4);
  ctx.fillStyle = light ? 'rgba(71, 85, 105, 0.65)' : 'rgba(148, 163, 184, 0.6)';
  ctx.font = '600 8px monospace';
  ctx.fillText('↺ CCW  •  42° BANK', cx, cy + 15);

  // Subtle Finish label
  ctx.fillStyle = light ? '#0f172a' : '#f8fafc';
  ctx.font = '700 8px monospace';
  ctx.fillText('FIN', finX, cy + outerR + 10);

  // 8. Fading slipstream trail behind live rider (~38m tail)
  const trailLenM = 38;
  const trailSteps = 18;
  for (let i = 1; i <= trailSteps; i++) {
    const d0 = distanceM - ((i - 1) / trailSteps) * trailLenM;
    const d1 = distanceM - (i / trailSteps) * trailLenM;
    const a = sampleVelodromeAt(def, d0);
    const b = sampleVelodromeAt(def, d1);
    const pa = toPx(a.x, a.y);
    const pb = toPx(b.x, b.y);
    const alpha = (1 - i / trailSteps) * 0.78;
    ctx.strokeStyle = `rgba(56, 189, 248, ${alpha.toFixed(2)})`;
    ctx.lineWidth = 3.5 * (1 - (i / trailSteps) * 0.55);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pa.px, pa.py);
    ctx.lineTo(pb.px, pb.py);
    ctx.stroke();
  }

  // 9. Live rider marker on black measurement line
  const cur = sampleVelodromeAt(def, distanceM);
  const rp = toPx(cur.x, cur.y);

  ctx.fillStyle = 'rgba(56, 189, 248, 0.34)';
  ctx.beginPath();
  ctx.arc(rp.px, rp.py, 10, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(rp.px, rp.py, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // 10. Bottom live corner & G-load status bar
  const bankTxt = `${cur.section} • ${cur.bankAngleDeg.toFixed(0)}° bank`;
  const gTxt = trackState?.gLoad > 1.03 ? ` • ${trackState.gLoad.toFixed(2)}G` : '';
  ctx.fillStyle = light ? '#334155' : 'rgba(203, 213, 225, 0.85)';
  ctx.font = '600 10px monospace';
  ctx.textAlign = 'left';
  ctx.fillText(`${bankTxt}${gTxt}`, 8, h - 7);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#38bdf8';
  ctx.fillText(`${Math.round(cur.s)} / ${lapLen}m`, w - 8, h - 7);

  ctx.textAlign = 'start';
  ctx.textBaseline = 'alphabetic';
}

/**
 * Draw Pro Track Timing Board & Lap Splits Chart (replaces flat elevation chart).
 * - Before Lap 1 finishes: renders the 250 m Banking Angle profile (13° -> 42°)
 *   with a moving rider dot through Turn 1-2 & Turn 3-4.
 * - Once laps complete: renders color-coded lap split bars (last 20 laps) with
 *   lap times, best-lap dashed reference line, and live lap-progress bar.
 */
export function drawVelodromeSplitsChart(canvas, { route, distanceM = 0, trackState = null, ftp = 250 }) {
  const prep = prepCanvas(canvas);
  if (!prep || !route?.velodrome) return;
  const { ctx, w, h } = prep;
  const def = route.velodrome;
  const light = isLightTheme();
  const laps = trackState?.lapHistory || [];

  const gridColor = light ? 'rgba(15, 23, 42, 0.1)' : 'rgba(148, 163, 184, 0.11)';
  const labelColor = light ? 'rgba(51, 65, 85, 0.82)' : 'rgba(148, 163, 184, 0.78)';

  // Mode A: On Lap 1 (no completed splits yet) -> show 250 m Banking Profile
  if (laps.length === 0) {
    const padL = 40;
    const padR = 14;
    const padT = 18;
    const padB = 24;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const baseY = padT + plotH;
    const maxDeg = 50;

    // Grid
    ctx.strokeStyle = gridColor;
    ctx.fillStyle = labelColor;
    ctx.font = '10px monospace';
    ctx.lineWidth = 1;
    for (const deg of [0, 15, 30, 45]) {
      const y = padT + plotH * (1 - deg / maxDeg);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillText(`${deg}°`, 6, y + 3);
    }

    // Banking profile curve (0..250m)
    const steps = 100;
    const lapLen = def.lapLengthM;
    const clampedD = ((distanceM % lapLen) + lapLen) % lapLen;

    for (let i = 0; i < steps; i++) {
      const s1 = (i / steps) * lapLen;
      const s2 = ((i + 1) / steps) * lapLen;
      const a = sampleVelodromeAt(def, s1);
      const b = sampleVelodromeAt(def, s2);
      const x1 = padL + (s1 / lapLen) * plotW;
      const x2 = padL + (s2 / lapLen) * plotW;
      const y1 = padT + plotH * (1 - a.bankAngleDeg / maxDeg);
      const y2 = padT + plotH * (1 - b.bankAngleDeg / maxDeg);
      const isTurn = (a.bankAngleDeg + b.bankAngleDeg) / 2 > 22;
      const color = isTurn ? '#f59e0b' : '#38bdf8';
      const covered = s2 <= clampedD;

      ctx.beginPath();
      ctx.moveTo(x1, baseY);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.lineTo(x2, baseY);
      ctx.closePath();
      ctx.fillStyle = hexAlpha(color, covered ? 0.48 : 0.22);
      ctx.fill();

      ctx.strokeStyle = hexAlpha(color, covered ? 0.95 : 0.65);
      ctx.lineWidth = covered ? 2.2 : 1.5;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // Section labels above curve
    ctx.fillStyle = labelColor;
    ctx.font = '700 9px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('TURN 1–2 (42°)', padL + (52.5 / lapLen) * plotW, padT + 10);
    ctx.fillText('BACK STR', padL + (115 / lapLen) * plotW, padT + 10);
    ctx.fillText('TURN 3–4 (42°)', padL + (177.5 / lapLen) * plotW, padT + 10);

    // Live rider marker
    const cur = sampleVelodromeAt(def, clampedD);
    const rx = padL + (clampedD / lapLen) * plotW;
    const ry = padT + plotH * (1 - cur.bankAngleDeg / maxDeg);
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.5)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(rx, padT);
    ctx.lineTo(rx, baseY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = 'rgba(56, 189, 248, 0.34)';
    ctx.beginPath();
    ctx.arc(rx, ry, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(rx, ry, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // X-axis distance ticks
    ctx.fillStyle = labelColor;
    ctx.font = '10px monospace';
    for (const m of [0, 62.5, 125, 187.5, 250]) {
      const x = padL + (m / lapLen) * plotW;
      ctx.fillText(`${Math.round(m)}m`, x, h - 6);
    }
    ctx.textAlign = 'start';
    return;
  }

  // Mode B: Completed Lap Splits Bar Chart (last 20 laps)
  const visible = laps.slice(-20);
  const padL = 44;
  const padR = 14;
  const padT = 22;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const baseY = padT + plotH;

  let minT = Infinity;
  let maxT = 0;
  for (const l of visible) {
    if (l.timeSec < minT) minT = l.timeSec;
    if (l.timeSec > maxT) maxT = l.timeSec;
  }
  const yMin = Math.max(0, Math.floor((minT - 2) / 2) * 2);
  const yMax = Math.max(yMin + 6, Math.ceil((maxT + 2) / 2) * 2);
  const ySpan = yMax - yMin;

  // Horizontal grid lines (lap seconds)
  ctx.strokeStyle = gridColor;
  ctx.fillStyle = labelColor;
  ctx.font = '10px monospace';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const sec = yMin + (ySpan / 3) * i;
    const y = padT + plotH * (1 - (sec - yMin) / ySpan);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.fillText(`${sec.toFixed(1)}s`, 4, y + 3);
  }

  // Bars colored by Coggan power zone
  const slotW = plotW / Math.max(6, visible.length);
  const barW = Math.max(6, Math.min(34, slotW * 0.7));
  const bestLapNum = trackState?.bestLap?.lap;

  visible.forEach((l, idx) => {
    const cxBar = padL + (idx + 0.5) * slotW;
    const norm = Math.max(0.06, Math.min(1, (l.timeSec - yMin) / ySpan));
    const barH = norm * plotH;
    const yTop = baseY - barH;
    const zone = getPowerZone(l.avgWatts || 0, ftp);
    const isBest = l.lap === bestLapNum;

    ctx.fillStyle = hexAlpha(zone.color, isBest ? 0.92 : 0.68);
    ctx.fillRect(cxBar - barW / 2, yTop, barW, barH);

    if (isBest) {
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(cxBar - barW / 2, yTop, barW, barH);
    }

    // Lap number under bar
    ctx.fillStyle = labelColor;
    ctx.font = '9.5px monospace';
    ctx.textAlign = 'center';
    if (visible.length <= 14 || idx % 2 === 0 || idx === visible.length - 1) {
      ctx.fillText(`L${l.lap}`, cxBar, h - 7);
    }

    // Split time above bar (when space allows)
    if (visible.length <= 12 || isBest || idx === visible.length - 1) {
      ctx.fillStyle = isBest ? '#38bdf8' : labelColor;
      ctx.font = isBest ? '700 9.5px monospace' : '9px monospace';
      ctx.fillText(`${l.timeSec.toFixed(1)}`, cxBar, Math.max(padT - 3, yTop - 4));
    }
  });

  // Best-lap horizontal dashed reference line
  if (trackState?.bestLap && trackState.bestLap.timeSec >= yMin && trackState.bestLap.timeSec <= yMax) {
    const by = padT + plotH * (1 - (trackState.bestLap.timeSec - yMin) / ySpan);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(padL, by);
    ctx.lineTo(padL + plotW, by);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Top-right current lap progress pill
  const curLapNum = trackState?.lapNumber || (laps.length + 1);
  const curLapSec = trackState?.lapElapsedSec || 0;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#38bdf8';
  ctx.font = '700 10px monospace';
  ctx.fillText(`Lap ${curLapNum}: ${curLapSec.toFixed(1)}s`, w - padR, 12);
  ctx.textAlign = 'start';
}

/**
 * Helper to format a projected track split/time cleanly for HUD readouts.
 */
export function formatTrackPaceProjection(trackState, speedKmh, units = 'metric') {
  if (!trackState || !speedKmh || speedKmh < 5) return '—';
  const event = TRACK_EVENTS[trackState.eventId] || TRACK_EVENTS.free;
  const speedMps = speedKmh / 3.6;

  if (event.id === 'hour') {
    const projKm = speedKmh; // At current pace, km covered in 1 hour
    return units === 'imperial'
      ? `${(projKm * 0.621371).toFixed(1)} mi/hr`
      : `${projKm.toFixed(1)} km/hr`;
  }
  if (event.targetLaps) {
    const totalM = event.targetLaps * (trackState.lapLengthM || 250);
    const estTotalSec = Math.round(totalM / speedMps);
    return `${event.shortName}: ${formatDuration(estTotalSec)}`;
  }
  // Open track: show projected 250m lap time at current speed
  const estLapSec = (trackState.lapLengthM || 250) / speedMps;
  return `~${estLapSec.toFixed(1)}s / lap`;
}
