// ============================================================================
// High-DPI HTML5 Canvas Charts (Zero Dependencies)
//  - drawWorkoutThumb: compact workout profile bars/ramps colored by zone
//  - drawWorkoutLiveChart: full workout profile + playhead + live power/HR trace
//  - drawLiveRollingChart: free-ride scrolling 3-min telemetry chart
//  - drawHistoryDetailChart: full ride power/HR/cadence summary chart
// ============================================================================

import { getPowerZone, getPowerZoneByFraction, formatDuration } from '../utils/metrics.js';

function isLightTheme() {
  return document.documentElement.dataset.theme === 'light';
}

function chartPalette() {
  const light = isLightTheme();
  return {
    grid: light ? 'rgba(15, 23, 42, 0.1)' : 'rgba(148, 163, 184, 0.1)',
    label: light ? 'rgba(51, 65, 85, 0.82)' : 'rgba(148, 163, 184, 0.7)',
    ftpLine: light ? 'rgba(15, 23, 42, 0.25)' : 'rgba(255, 255, 255, 0.14)',
    blockBorder: light ? 'rgba(255, 255, 255, 0.8)' : 'rgba(9, 13, 20, 0.7)',
    trace: light ? '#0f172a' : '#f8fafc',
    guide: light ? 'rgba(15, 23, 42, 0.45)' : 'rgba(248, 250, 252, 0.55)',
    courseBase: light ? 'rgba(100, 116, 139, 0.35)' : 'rgba(148, 163, 184, 0.35)',
  };
}

function prepCanvas(canvas) {
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(10, Math.floor(rect.width || canvas.clientWidth || 300));
  const h = Math.max(10, Math.floor(rect.height || canvas.clientHeight || 120));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

/**
 * Draw compact workout profile preview (used in Library cards & Builder)
 */
export function drawWorkoutThumb(canvas, segments, ftp = 250, options = {}) {
  const prep = prepCanvas(canvas);
  if (!prep || !segments || segments.length === 0) return;
  const { ctx, w, h } = prep;

  const padX = options.padX ?? 6;
  const padTop = options.padTop ?? 10;
  const padBot = options.padBot ?? 6;
  const plotW = w - padX * 2;
  const plotH = h - padTop - padBot;

  const totalDur = segments.reduce((a, s) => a + s.duration, 0);
  if (totalDur <= 0) return;

  let maxFrac = 1.25;
  for (const s of segments) {
    maxFrac = Math.max(maxFrac, s.powerStart || 0, s.powerEnd || 0);
  }
  maxFrac = Math.min(2.2, maxFrac * 1.08);

  // FTP reference line (1.0)
  const pal = chartPalette();
  const ftpY = padTop + plotH * (1 - 1.0 / maxFrac);
  ctx.strokeStyle = pal.ftpLine;
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, ftpY);
  ctx.lineTo(w - padX, ftpY);
  ctx.stroke();
  ctx.setLineDash([]);

  for (const seg of segments) {
    const x1 = padX + (seg.startSec / totalDur) * plotW;
    const x2 = padX + (seg.endSec / totalDur) * plotW;
    const y1 = padTop + plotH * (1 - (seg.powerStart || 0.5) / maxFrac);
    const y2 = padTop + plotH * (1 - (seg.powerEnd || 0.5) / maxFrac);
    const baseY = padTop + plotH;

    const avgFrac = ((seg.powerStart || 0.5) + (seg.powerEnd || 0.5)) / 2;
    const zone = getPowerZoneByFraction(avgFrac);

    ctx.beginPath();
    ctx.moveTo(x1, baseY);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x2, baseY);
    ctx.closePath();

    ctx.fillStyle = seg.freeRide ? 'rgba(148, 163, 184, 0.25)' : hexAlpha(zone.color, 0.78);
    ctx.fill();

    ctx.strokeStyle = pal.blockBorder;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  if (options.showFtpLabel) {
    ctx.fillStyle = pal.label;
    ctx.font = '10px monospace';
    ctx.fillText(`FTP ${ftp}W`, padX + 4, Math.max(12, ftpY - 4));
  }
}

/**
 * Draw full Structured Workout profile with live playhead and recorded power/HR trace
 */
export function drawWorkoutLiveChart(canvas, { segments, totalDuration, elapsedSec, samples, ftp, maxHr, biasPct = 100 }) {
  const prep = prepCanvas(canvas);
  if (!prep || !segments || segments.length === 0) return;
  const { ctx, w, h } = prep;

  const padL = 44;
  const padR = 38;
  const padT = 14;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const totalDur = Math.max(1, totalDuration);
  const scale = biasPct / 100;

  let maxWatts = Math.max(ftp * 1.35, 300);
  for (const s of segments) {
    maxWatts = Math.max(maxWatts, (s.powerStart || 0) * ftp * scale * 1.15, (s.powerEnd || 0) * ftp * scale * 1.15);
  }
  for (const pt of samples || []) {
    if (pt.p > maxWatts) maxWatts = pt.p * 1.08;
  }
  maxWatts = Math.ceil(maxWatts / 50) * 50;

  // Horizontal grid lines
  const pal = chartPalette();
  ctx.strokeStyle = pal.grid;
  ctx.fillStyle = pal.label;
  ctx.font = '10px monospace';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const watts = Math.round((maxWatts / 4) * i);
    const y = padT + plotH * (1 - watts / maxWatts);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.fillText(`${watts}W`, 4, y + 3);
  }

  // Draw workout blocks
  for (const seg of segments) {
    const x1 = padL + (seg.startSec / totalDur) * plotW;
    const x2 = padL + (seg.endSec / totalDur) * plotW;
    const w1 = (seg.powerStart || 0.5) * ftp * scale;
    const w2 = (seg.powerEnd || 0.5) * ftp * scale;
    const y1 = padT + plotH * (1 - w1 / maxWatts);
    const y2 = padT + plotH * (1 - w2 / maxWatts);
    const baseY = padT + plotH;

    const avgFrac = (((seg.powerStart || 0.5) + (seg.powerEnd || 0.5)) / 2) * scale;
    const zone = getPowerZoneByFraction(avgFrac);
    const isPast = seg.endSec <= elapsedSec;

    ctx.beginPath();
    ctx.moveTo(x1, baseY);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x2, baseY);
    ctx.closePath();

    ctx.fillStyle = seg.freeRide
      ? 'rgba(148, 163, 184, 0.14)'
      : hexAlpha(zone.color, isPast ? 0.22 : 0.42);
    ctx.fill();

    ctx.strokeStyle = seg.freeRide ? 'rgba(148, 163, 184, 0.4)' : hexAlpha(zone.color, 0.85);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  // FTP dashed line
  const ftpY = padT + plotH * (1 - ftp / maxWatts);
  ctx.strokeStyle = 'rgba(234, 179, 8, 0.45)';
  ctx.setLineDash([5, 5]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, ftpY);
  ctx.lineTo(padL + plotW, ftpY);
  ctx.stroke();
  ctx.setLineDash([]);

  // Recorded live power trace
  if (samples && samples.length > 1) {
    ctx.strokeStyle = pal.trace;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    for (const s of samples) {
      if (s.t > totalDur) break;
      const x = padL + (s.t / totalDur) * plotW;
      const y = padT + plotH * (1 - Math.min(maxWatts, s.p || 0) / maxWatts);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // HR trace (right axis)
    const hrMax = Math.max(180, maxHr || 190);
    const hrMin = 50;
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    started = false;
    for (const s of samples) {
      if (!s.hr || s.t > totalDur) continue;
      const x = padL + (s.t / totalDur) * plotW;
      const norm = Math.max(0, Math.min(1, (s.hr - hrMin) / (hrMax - hrMin)));
      const y = padT + plotH * (1 - norm);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Playhead cursor
  const curX = padL + (Math.min(elapsedSec, totalDur) / totalDur) * plotW;
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(curX, padT);
  ctx.lineTo(curX, padT + plotH);
  ctx.stroke();

  // X-axis time ticks
  ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
  ctx.font = '10px monospace';
  const tickCount = 5;
  for (let i = 0; i <= tickCount; i++) {
    const tSec = Math.round((totalDur / tickCount) * i);
    const x = padL + (tSec / totalDur) * plotW;
    ctx.fillText(formatDuration(tSec), Math.min(w - 36, Math.max(padL, x - 14)), h - 6);
  }
}

/**
 * Draw Free-Ride rolling live telemetry chart (last 180 seconds)
 */
export function drawLiveRollingChart(canvas, { buffer, ftp, maxHr, targetWatts }) {
  const prep = prepCanvas(canvas);
  if (!prep) return;
  const { ctx, w, h } = prep;

  const padL = 44;
  const padR = 38;
  const padT = 14;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const windowSize = 180; // 3 minutes

  const data = (buffer || []).slice(-windowSize);
  let maxWatts = Math.max(ftp * 1.35, (targetWatts || 0) * 1.2, 300);
  for (const pt of data) {
    if (pt.p > maxWatts) maxWatts = pt.p * 1.1;
  }
  maxWatts = Math.ceil(maxWatts / 50) * 50;

  // Grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
  ctx.font = '10px monospace';
  for (let i = 0; i <= 4; i++) {
    const watts = Math.round((maxWatts / 4) * i);
    const y = padT + plotH * (1 - watts / maxWatts);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.fillText(`${watts}W`, 4, y + 3);
  }

  // Right axis HR labels
  const hrMax = Math.max(180, maxHr || 190);
  const hrMin = 50;
  ctx.fillStyle = 'rgba(244, 63, 94, 0.75)';
  ctx.fillText(`${hrMax}`, w - 32, padT + 6);
  ctx.fillText(`${Math.round((hrMax + hrMin) / 2)}`, w - 32, padT + plotH / 2 + 3);
  ctx.fillText(`${hrMin}`, w - 32, padT + plotH);

  // Target watts dashed line if in ERG mode
  if (targetWatts > 0) {
    const ty = padT + plotH * (1 - Math.min(maxWatts, targetWatts) / maxWatts);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padL, ty);
    ctx.lineTo(padL + plotW, ty);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  if (data.length === 0) {
    ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.font = '13px sans-serif';
    ctx.fillText('Start riding or enable the Simulator to see live telemetry…', padL + 16, padT + plotH / 2);
    return;
  }

  const barW = Math.max(2, plotW / windowSize);
  const offsetSlots = windowSize - data.length;

  // Power bars colored by Coggan zone
  for (let i = 0; i < data.length; i++) {
    const pt = data[i];
    const x = padL + ((offsetSlots + i) / windowSize) * plotW;
    const pH = (Math.min(maxWatts, pt.p || 0) / maxWatts) * plotH;
    const zone = getPowerZone(pt.p || 0, ftp);
    ctx.fillStyle = hexAlpha(zone.color, 0.68);
    ctx.fillRect(x, padT + plotH - pH, barW + 0.5, pH);
  }

  // Heart rate line
  ctx.strokeStyle = '#f43f5e';
  ctx.lineWidth = 2;
  ctx.beginPath();
  let started = false;
  for (let i = 0; i < data.length; i++) {
    const pt = data[i];
    if (!pt.hr) continue;
    const x = padL + ((offsetSlots + i) / windowSize) * plotW + barW / 2;
    const norm = Math.max(0, Math.min(1, (pt.hr - hrMin) / (hrMax - hrMin)));
    const y = padT + plotH * (1 - norm);
    if (!started) { ctx.moveTo(x, y); started = true; }
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Cadence subtle line
  ctx.strokeStyle = 'rgba(52, 211, 153, 0.7)';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  started = false;
  for (let i = 0; i < data.length; i++) {
    const pt = data[i];
    const x = padL + ((offsetSlots + i) / windowSize) * plotW + barW / 2;
    const norm = Math.max(0, Math.min(1, (pt.cad || 0) / 140));
    const y = padT + plotH * (1 - norm);
    if (!started) { ctx.moveTo(x, y); started = true; }
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // X axis labels
  ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
  ctx.font = '10px monospace';
  ctx.fillText('-3:00', padL, h - 5);
  ctx.fillText('-1:30', padL + plotW / 2 - 14, h - 5);
  ctx.fillText('NOW', padL + plotW - 22, h - 5);
}

/**
 * Draw full Ride History detail chart
 */
export function drawHistoryDetailChart(canvas, ride, ftp = 250, maxHr = 190) {
  const prep = prepCanvas(canvas);
  if (!prep || !ride?.samples?.length) return;
  const { ctx, w, h } = prep;

  const samples = ride.samples;
  const padL = 44;
  const padR = 38;
  const padT = 14;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const totalT = Math.max(1, samples[samples.length - 1].t || samples.length);

  let maxWatts = Math.max(ftp * 1.25, 250);
  for (const s of samples) {
    if (s.p > maxWatts) maxWatts = s.p * 1.08;
  }
  maxWatts = Math.ceil(maxWatts / 50) * 50;

  // Grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
  ctx.font = '10px monospace';
  for (let i = 0; i <= 4; i++) {
    const watts = Math.round((maxWatts / 4) * i);
    const y = padT + plotH * (1 - watts / maxWatts);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.fillText(`${watts}W`, 4, y + 3);
  }

  // Downsample for fast rendering on very long rides
  const step = Math.max(1, Math.floor(samples.length / plotW));

  // Power filled area
  ctx.beginPath();
  ctx.moveTo(padL, padT + plotH);
  for (let i = 0; i < samples.length; i += step) {
    const s = samples[i];
    const x = padL + (s.t / totalT) * plotW;
    const y = padT + plotH * (1 - (s.p || 0) / maxWatts);
    ctx.lineTo(x, y);
  }
  ctx.lineTo(padL + plotW, padT + plotH);
  ctx.closePath();
  ctx.fillStyle = 'rgba(56, 189, 248, 0.28)';
  ctx.fill();

  // Power stroke
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  for (let i = 0; i < samples.length; i += step) {
    const s = samples[i];
    const x = padL + (s.t / totalT) * plotW;
    const y = padT + plotH * (1 - (s.p || 0) / maxWatts);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Target power line if structured workout
  if (samples.some((s) => s.tgt > 0)) {
    ctx.strokeStyle = 'rgba(234, 179, 8, 0.65)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < samples.length; i += step) {
      const s = samples[i];
      if (!s.tgt) continue;
      const x = padL + (s.t / totalT) * plotW;
      const y = padT + plotH * (1 - Math.min(maxWatts, s.tgt) / maxWatts);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Heart rate line
  const hrMax = Math.max(180, maxHr || 190);
  const hrMin = 50;
  ctx.strokeStyle = '#f43f5e';
  ctx.lineWidth = 1.7;
  ctx.beginPath();
  let started = false;
  for (let i = 0; i < samples.length; i += step) {
    const s = samples[i];
    if (!s.hr) continue;
    const x = padL + (s.t / totalT) * plotW;
    const norm = Math.max(0, Math.min(1, (s.hr - hrMin) / (hrMax - hrMin)));
    const y = padT + plotH * (1 - norm);
    if (!started) { ctx.moveTo(x, y); started = true; }
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // X-axis labels
  ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
  ctx.font = '10px monospace';
  for (let i = 0; i <= 5; i++) {
    const tSec = Math.round((totalT / 5) * i);
    const x = padL + (tSec / totalT) * plotW;
    ctx.fillText(formatDuration(tSec), Math.min(w - 38, Math.max(padL, x - 14)), h - 6);
  }
}

function hexAlpha(hex, alpha) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function getGradeColor(gradePct) {
  if (gradePct <= -1.5) return '#38bdf8'; // Descent
  if (gradePct < 2.0)   return '#22c55e'; // Flat
  if (gradePct < 4.5)   return '#84cc16'; // Rolling
  if (gradePct < 7.5)   return '#eab308'; // Climb
  if (gradePct < 10.5)  return '#f97316'; // Steep
  return '#ef4444';                       // Very steep
}

/**
 * Draw compact gradient-colored elevation profile thumbnail for Route cards
 */
export function drawRouteThumb(canvas, route) {
  const prep = prepCanvas(canvas);
  if (!prep || !route?.points?.length) return;
  const { ctx, w, h } = prep;
  const pts = route.points;
  const totalD = Math.max(1, route.totalDistanceM);

  const rawSpan = Math.max(15, route.maxEleM - route.minEleM);
  const minE = route.minEleM - rawSpan * 0.18;
  const spanE = rawSpan * 1.28;
  const padX = 6;
  const padT = 10;
  const padB = 6;
  const plotW = w - padX * 2;
  const plotH = h - padT - padB;
  const baseY = padT + plotH;

  const step = Math.max(1, Math.floor(pts.length / 120));
  for (let i = 0; i < pts.length - 1; i += step) {
    const a = pts[i];
    const b = pts[Math.min(pts.length - 1, i + step)];
    const x1 = padX + (a.d / totalD) * plotW;
    const x2 = padX + (b.d / totalD) * plotW;
    const y1 = padT + plotH * (1 - (a.ele - minE) / spanE);
    const y2 = padT + plotH * (1 - (b.ele - minE) / spanE);
    const color = getGradeColor((a.grade + b.grade) / 2);

    ctx.beginPath();
    ctx.moveTo(x1, baseY);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x2, baseY);
    ctx.closePath();
    ctx.fillStyle = hexAlpha(color, 0.55);
    ctx.fill();

    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
}

/**
 * Draw full interactive GPX Elevation Profile with moving rider dot
 */
export function drawRouteElevationLive(canvas, { route, distanceM = 0, units = 'metric' }) {
  const prep = prepCanvas(canvas);
  if (!prep || !route?.points?.length) return;
  const { ctx, w, h } = prep;
  const pts = route.points;
  const totalD = Math.max(1, route.totalDistanceM);

  const padL = 48;
  const padR = 16;
  const padT = 16;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const baseY = padT + plotH;

  const rawSpan = Math.max(20, route.maxEleM - route.minEleM);
  const minE = route.minEleM - rawSpan * 0.14;
  const spanE = rawSpan * 1.26;

  // Horizontal grid lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
  ctx.font = '10px monospace';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const eleM = minE + (spanE / 3) * i;
    const y = padT + plotH * (1 - (eleM - minE) / spanE);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    const label = units === 'imperial' ? `${Math.round(eleM * 3.28084)}ft` : `${Math.round(eleM)}m`;
    ctx.fillText(label, 4, y + 3);
  }

  // Elevation slices colored by gradient
  const step = Math.max(1, Math.floor(pts.length / 260));
  for (let i = 0; i < pts.length - 1; i += step) {
    const a = pts[i];
    const b = pts[Math.min(pts.length - 1, i + step)];
    const x1 = padL + (a.d / totalD) * plotW;
    const x2 = padL + (b.d / totalD) * plotW;
    const y1 = padT + plotH * (1 - (a.ele - minE) / spanE);
    const y2 = padT + plotH * (1 - (b.ele - minE) / spanE);
    const color = getGradeColor((a.grade + b.grade) / 2);
    const isCovered = b.d <= distanceM;

    ctx.beginPath();
    ctx.moveTo(x1, baseY);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x2, baseY);
    ctx.closePath();
    ctx.fillStyle = hexAlpha(color, isCovered ? 0.58 : 0.28);
    ctx.fill();

    ctx.strokeStyle = hexAlpha(color, isCovered ? 1.0 : 0.75);
    ctx.lineWidth = isCovered ? 2.2 : 1.5;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  // Rider marker along elevation curve
  const clampedD = Math.max(0, Math.min(totalD, distanceM));
  let idx = 0;
  while (idx < pts.length - 2 && pts[idx + 1].d < clampedD) idx++;
  const a = pts[idx];
  const b = pts[idx + 1] || a;
  const t = Math.max(0, Math.min(1, (clampedD - a.d) / Math.max(0.001, b.d - a.d)));
  const curEle = a.ele + (b.ele - a.ele) * t;
  const rx = padL + (clampedD / totalD) * plotW;
  const ry = padT + plotH * (1 - (curEle - minE) / spanE);

  ctx.strokeStyle = 'rgba(248, 250, 252, 0.55)';
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(rx, padT);
  ctx.lineTo(rx, baseY);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = 'rgba(56, 189, 248, 0.32)';
  ctx.beginPath();
  ctx.arc(rx, ry, 10, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#f8fafc';
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(rx, ry, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // X-axis distance ticks
  ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
  ctx.font = '10px monospace';
  for (let i = 0; i <= 4; i++) {
    const dM = (totalD / 4) * i;
    const x = padL + (dM / totalD) * plotW;
    const distVal = units === 'imperial' ? `${((dM / 1000) * 0.621371).toFixed(1)}mi` : `${(dM / 1000).toFixed(1)}km`;
    ctx.fillText(distVal, Math.min(w - 38, Math.max(padL, x - 14)), h - 6);
  }
}

/**
 * Draw 2D offline GPS Route Minimap with live rider dot
 */
export function drawRouteMinimap(canvas, { route, distanceM = 0 }) {
  const prep = prepCanvas(canvas);
  if (!prep || !route?.points?.length) return;
  const { ctx, w, h } = prep;
  const pts = route.points;

  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const p of pts) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }

  // Equirectangular cosine correction for accurate aspect ratio
  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const cosLat = Math.max(0.2, Math.cos(midLatRad));
  const spanLon = Math.max(0.0001, (maxLon - minLon) * cosLat);
  const spanLat = Math.max(0.0001, maxLat - minLat);

  const pad = 18;
  const scale = Math.min((w - pad * 2) / spanLon, (h - pad * 2) / spanLat);
  const drawW = spanLon * scale;
  const drawH = spanLat * scale;
  const offX = (w - drawW) / 2;
  const offY = (h - drawH) / 2;

  const project = (lat, lon) => ({
    x: offX + (lon - minLon) * cosLat * scale,
    y: offY + (maxLat - lat) * scale,
  });

  // Full course outline
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
  ctx.lineWidth = 3.5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  const step = Math.max(1, Math.floor(pts.length / 400));
  for (let i = 0; i < pts.length; i += step) {
    const p = project(pts[i].lat, pts[i].lon);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  const endP = project(pts[pts.length - 1].lat, pts[pts.length - 1].lon);
  ctx.lineTo(endP.x, endP.y);
  ctx.stroke();

  // Covered portion in electric cyan
  const clampedD = Math.max(0, Math.min(route.totalDistanceM, distanceM));
  if (clampedD > 0) {
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < pts.length; i += step) {
      if (pts[i].d > clampedD) break;
      const p = project(pts[i].lat, pts[i].lon);
      if (!started) { ctx.moveTo(p.x, p.y); started = true; }
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }

  // Start (green) & Finish (checkered amber) markers
  const startP = project(pts[0].lat, pts[0].lon);
  ctx.fillStyle = '#22c55e';
  ctx.beginPath();
  ctx.arc(startP.x, startP.y, 4.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#f59e0b';
  ctx.beginPath();
  ctx.arc(endP.x, endP.y, 4.5, 0, Math.PI * 2);
  ctx.fill();

  // Live rider dot
  let idx = 0;
  while (idx < pts.length - 2 && pts[idx + 1].d < clampedD) idx++;
  const a = pts[idx];
  const b = pts[idx + 1] || a;
  const t = Math.max(0, Math.min(1, (clampedD - a.d) / Math.max(0.001, b.d - a.d)));
  const rp = project(a.lat + (b.lat - a.lat) * t, a.lon + (b.lon - a.lon) * t);

  ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
  ctx.beginPath();
  ctx.arc(rp.x, rp.y, 11, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(rp.x, rp.y, 5.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

/**
 * Draw Performance Management Chart (CTL Fitness, ATL Fatigue, TSB Form + Daily TSS bars)
 */
export function drawPmcChart(canvas, series = []) {
  const prep = prepCanvas(canvas);
  if (!prep || !Array.isArray(series) || series.length === 0) return;
  const { ctx, w, h } = prep;
  const pal = chartPalette();

  const padL = 36;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const plotW = Math.max(20, w - padL - padR);
  const plotH = Math.max(20, h - padT - padB);

  let maxLoad = 40;
  let minVal = -15;
  let maxTss = 80;
  for (const pt of series) {
    if (pt.ctl > maxLoad) maxLoad = pt.ctl;
    if (pt.atl > maxLoad) maxLoad = pt.atl;
    if (pt.tsb > maxLoad) maxLoad = pt.tsb;
    if (pt.tsb < minVal) minVal = pt.tsb;
    if (pt.tss > maxTss) maxTss = pt.tss;
  }
  maxLoad = Math.ceil((maxLoad * 1.12) / 10) * 10;
  minVal = Math.floor((Math.min(-10, minVal) * 1.15) / 10) * 10;
  const span = Math.max(20, maxLoad - minVal);

  const xAt = (i) => padL + (series.length <= 1 ? plotW / 2 : (i / (series.length - 1)) * plotW);
  const yAt = (v) => padT + plotH * (1 - (v - minVal) / span);

  // Horizontal grid lines
  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const gridSteps = 4;
  for (let i = 0; i <= gridSteps; i++) {
    const val = minVal + (span * i) / gridSteps;
    const y = yAt(val);
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();

    ctx.fillStyle = pal.label;
    ctx.fillText(String(Math.round(val)), padL - 6, y);
  }

  // Zero baseline (TSB = 0)
  const zeroY = yAt(0);
  ctx.strokeStyle = pal.ftpLine;
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, zeroY);
  ctx.lineTo(w - padR, zeroY);
  ctx.stroke();
  ctx.setLineDash([]);

  // Daily TSS subtle background bars (anchored at bottom)
  const barW = Math.max(2, Math.min(8, (plotW / Math.max(1, series.length)) * 0.55));
  ctx.fillStyle = isLightTheme() ? 'rgba(100, 116, 139, 0.22)' : 'rgba(148, 163, 184, 0.2)';
  for (let i = 0; i < series.length; i++) {
    const tss = series[i].tss || 0;
    if (tss <= 0) continue;
    const bh = Math.max(2, (tss / Math.max(100, maxTss)) * (plotH * 0.42));
    ctx.fillRect(xAt(i) - barW / 2, padT + plotH - bh, barW, bh);
  }

  const drawLine = (key, color, lineWidth = 2, fillZero = false) => {
    ctx.beginPath();
    for (let i = 0; i < series.length; i++) {
      const x = xAt(i);
      const y = yAt(series[i][key] || 0);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';
    ctx.stroke();

    if (fillZero && series.length > 1) {
      ctx.lineTo(xAt(series.length - 1), zeroY);
      ctx.lineTo(xAt(0), zeroY);
      ctx.closePath();
      ctx.fillStyle = isLightTheme() ? 'rgba(34, 197, 94, 0.08)' : 'rgba(34, 197, 94, 0.1)';
      ctx.fill();
    }
  };

  // TSB (Form), ATL (Fatigue), CTL (Fitness)
  drawLine('tsb', '#22c55e', 1.6, true);
  drawLine('atl', '#f43f5e', 1.8, false);
  drawLine('ctl', '#38bdf8', 2.4, false);

  // X-axis date ticks (start, quarters/mid, end)
  ctx.fillStyle = pal.label;
  ctx.textBaseline = 'top';
  const tickCount = series.length >= 150 ? 4 : 2;
  const tickIdxs = [];
  for (let t = 0; t <= tickCount; t++) {
    tickIdxs.push(Math.round((t * (series.length - 1)) / tickCount));
  }
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  for (let t = 0; t < tickIdxs.length; t++) {
    const idx = tickIdxs[t];
    const d = series[idx]?.date || '';
    let label = d.slice(5);
    const parts = d.split('-').map(Number);
    if (parts.length === 3 && parts[1] >= 1 && parts[1] <= 12) {
      label = series.length >= 180
        ? `${months[parts[1] - 1]} '${String(parts[0]).slice(-2)}`
        : `${months[parts[1] - 1]} ${parts[2]}`;
    }
    ctx.textAlign = t === 0 ? 'left' : t === tickIdxs.length - 1 ? 'right' : 'center';
    ctx.fillText(label, xAt(idx), padT + plotH + 6);
  }
}

/**
 * Draw Weekly or Monthly Volume Trend Bar Chart (Time, Distance, Elevation, or TSS)
 * with a 3-period moving average trend line overlay.
 */
export function drawVolumeTrendChart(canvas, buckets = [], { metric = 'distance', units = 'metric' } = {}) {
  const prep = prepCanvas(canvas);
  if (!prep || !Array.isArray(buckets) || buckets.length === 0) return;
  const { ctx, w, h } = prep;
  const pal = chartPalette();

  const metricConfig = {
    time: {
      color: '#38bdf8',
      value: (b) => (b.durationSec || 0) / 3600,
      formatAxis: (v) => `${v >= 10 ? Math.round(v) : v.toFixed(1)}h`,
      formatBar: (v) => (v >= 10 ? `${v.toFixed(0)}h` : `${v.toFixed(1)}h`),
    },
    distance: {
      color: '#22c55e',
      value: (b) => {
        const km = (b.distanceMeters || 0) / 1000;
        return units === 'imperial' ? km * 0.621371 : km;
      },
      formatAxis: (v) => `${Math.round(v)}${units === 'imperial' ? 'mi' : 'km'}`,
      formatBar: (v) => (v >= 100 ? `${Math.round(v)}` : v.toFixed(0)),
    },
    elevation: {
      color: '#f59e0b',
      value: (b) => {
        const m = b.elevationGainM || 0;
        return units === 'imperial' ? m * 3.28084 : m;
      },
      formatAxis: (v) => {
        const suffix = units === 'imperial' ? 'ft' : 'm';
        return v >= 1000 ? `${(v / 1000).toFixed(1)}k${suffix}` : `${Math.round(v)}${suffix}`;
      },
      formatBar: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`),
    },
    tss: {
      color: '#c084fc',
      value: (b) => b.tss || 0,
      formatAxis: (v) => `${Math.round(v)}`,
      formatBar: (v) => `${Math.round(v)}`,
    },
  };

  const cfg = metricConfig[metric] || metricConfig.distance;
  const values = buckets.map((b) => Math.max(0, cfg.value(b)));
  let maxVal = Math.max(...values, 0);
  if (maxVal <= 0) {
    maxVal = metric === 'time' ? 4 : metric === 'tss' ? 200 : metric === 'elevation' ? 1000 : 100;
  } else {
    maxVal *= 1.18;
  }

  const padL = 48;
  const padR = 14;
  const padT = 18;
  const padB = 26;
  const plotW = Math.max(20, w - padL - padR);
  const plotH = Math.max(20, h - padT - padB);
  const baseY = padT + plotH;

  // Horizontal gridlines
  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const gridSteps = 3;
  for (let i = 0; i <= gridSteps; i++) {
    const val = (maxVal * i) / gridSteps;
    const y = baseY - (plotH * i) / gridSteps;
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();

    ctx.fillStyle = pal.label;
    ctx.fillText(cfg.formatAxis(val), padL - 6, y);
  }

  const slotW = plotW / buckets.length;
  const barW = Math.max(6, Math.min(34, slotW * 0.62));
  const barCenterX = (i) => padL + slotW * i + slotW / 2;

  // Bars
  for (let i = 0; i < buckets.length; i++) {
    const val = values[i];
    const isLatest = i === buckets.length - 1;
    const cx = barCenterX(i);
    const bh = val > 0 ? Math.max(3, (val / maxVal) * plotH) : 0;
    const x = cx - barW / 2;
    const y = baseY - bh;

    if (bh > 0) {
      ctx.fillStyle = hexAlpha(cfg.color, isLatest ? 0.92 : 0.56);
      const r = Math.min(4, barW / 2, bh);
      ctx.beginPath();
      ctx.moveTo(x, baseY);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.lineTo(x + barW - r, y);
      ctx.quadraticCurveTo(x + barW, y, x + barW, y + r);
      ctx.lineTo(x + barW, baseY);
      ctx.closePath();
      ctx.fill();

      // Value label above bar if room
      if (slotW >= 32 && val > 0) {
        ctx.fillStyle = isLatest ? pal.trace : pal.label;
        ctx.font = '9.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(cfg.formatBar(val), cx, Math.max(padT - 2, y - 3));
      }
    }
  }

  // 3-period moving-average trend line
  if (values.some((v) => v > 0) && values.length >= 3) {
    ctx.beginPath();
    for (let i = 0; i < values.length; i++) {
      const start = Math.max(0, i - 2);
      let sum = 0;
      for (let j = start; j <= i; j++) sum += values[j];
      const avg = sum / (i - start + 1);
      const x = barCenterX(i);
      const y = baseY - (avg / maxVal) * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = pal.trace;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // X-axis bucket labels (thin out automatically on narrow viewports)
  const minLabelPx = 42;
  const labelStride = Math.max(1, Math.ceil(minLabelPx / Math.max(1, slotW)));
  ctx.fillStyle = pal.label;
  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let i = 0; i < buckets.length; i++) {
    const isLast = i === buckets.length - 1;
    if (i % labelStride !== 0 && !isLast) continue;
    if (!isLast && (buckets.length - 1 - i) < labelStride && slotW < minLabelPx) continue;
    ctx.fillText(buckets[i].label || '', barCenterX(i), baseY + 7);
  }
}
