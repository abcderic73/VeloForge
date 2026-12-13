// ============================================================================
// Workout File Parser & Serializer (.zwo XML, .mrc, .erg)
// Plus helper to expand high-level workout blocks into linear timeline segments
// ============================================================================

/**
 * Expand workout blocks into flat sequential segments:
 * [{ startSec, endSec, duration, powerStart, powerEnd, type, label, message, cadenceTarget, freeRide }]
 */
export function expandWorkoutBlocks(blocks = []) {
  const segments = [];
  let cursor = 0;

  for (const b of blocks) {
    const type = b.type || 'steady';
    if (type === 'intervals') {
      const repeat = Math.max(1, Math.round(Number(b.repeat) || 1));
      const onDur = Math.max(5, Math.round(Number(b.onDuration) || 60));
      const offDur = Math.max(5, Math.round(Number(b.offDuration) || 60));
      const onPwr = Number(b.onPower ?? 1.0);
      const offPwr = Number(b.offPower ?? 0.55);

      for (let i = 0; i < repeat; i++) {
        segments.push({
          startSec: cursor,
          endSec: cursor + onDur,
          duration: onDur,
          powerStart: onPwr,
          powerEnd: onPwr,
          type: 'interval-on',
          label: `${b.label || 'Interval'} ${i + 1}/${repeat} (ON)`,
          message: i === 0 ? (b.message || '') : '',
          cadenceTarget: b.cadenceTarget || null,
          freeRide: false,
        });
        cursor += onDur;

        segments.push({
          startSec: cursor,
          endSec: cursor + offDur,
          duration: offDur,
          powerStart: offPwr,
          powerEnd: offPwr,
          type: 'interval-off',
          label: `${b.label || 'Interval'} ${i + 1}/${repeat} (Recovery)`,
          message: '',
          cadenceTarget: null,
          freeRide: false,
        });
        cursor += offDur;
      }
    } else if (type === 'warmup' || type === 'cooldown' || type === 'ramp') {
      const duration = Math.max(5, Math.round(Number(b.duration) || 300));
      const pLow = Number(b.powerLow ?? (type === 'cooldown' ? 0.65 : 0.45));
      const pHigh = Number(b.powerHigh ?? (type === 'cooldown' ? 0.40 : 0.75));
      segments.push({
        startSec: cursor,
        endSec: cursor + duration,
        duration,
        powerStart: pLow,
        powerEnd: pHigh,
        type,
        label: b.label || (type === 'warmup' ? 'Warmup' : type === 'cooldown' ? 'Cooldown' : 'Ramp'),
        message: b.message || '',
        cadenceTarget: b.cadenceTarget || null,
        freeRide: false,
      });
      cursor += duration;
    } else if (type === 'freeride') {
      const duration = Math.max(5, Math.round(Number(b.duration) || 300));
      segments.push({
        startSec: cursor,
        endSec: cursor + duration,
        duration,
        powerStart: 0.65,
        powerEnd: 0.65,
        type: 'freeride',
        label: b.label || 'Free Ride',
        message: b.message || 'Ride at your own pace (ERG paused for this block).',
        cadenceTarget: null,
        freeRide: true,
      });
      cursor += duration;
    } else {
      const duration = Math.max(5, Math.round(Number(b.duration) || 300));
      const pwr = Number(b.power ?? 0.75);
      segments.push({
        startSec: cursor,
        endSec: cursor + duration,
        duration,
        powerStart: pwr,
        powerEnd: pwr,
        type: 'steady',
        label: b.label || 'Steady State',
        message: b.message || '',
        cadenceTarget: b.cadenceTarget || null,
        freeRide: false,
      });
      cursor += duration;
    }
  }

  return segments;
}

/**
 * Parse a .zwo (Zwift XML), .mrc, or .erg workout file into a VeloForge workout object.
 */
export function parseWorkoutFile(filename, text, currentFtp = 250) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.zwo') || text.trim().startsWith('<')) {
    return parseZWO(filename, text);
  }
  if (lower.endsWith('.mrc') || lower.endsWith('.erg')) {
    return parseMrcOrErg(filename, text, lower.endsWith('.erg'), currentFtp);
  }
  throw new Error('Unsupported workout file format. Please use .zwo, .mrc, or .erg.');
}

function parseZWO(filename, xmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    throw new Error('Could not parse .zwo XML file.');
  }

  const name = doc.querySelector('workout_file > name')?.textContent?.trim()
    || filename.replace(/\.zwo$/i, '');
  const author = doc.querySelector('workout_file > author')?.textContent?.trim() || 'Imported';
  const description = doc.querySelector('workout_file > description')?.textContent?.trim() || '';
  const workoutEl = doc.querySelector('workout');
  if (!workoutEl) {
    throw new Error('No <workout> element found inside .zwo file.');
  }

  const blocks = [];
  for (const el of workoutEl.children) {
    const tag = el.tagName.toLowerCase();
    const num = (attr, fallback = 0) => {
      const v = parseFloat(el.getAttribute(attr));
      return Number.isFinite(v) ? v : fallback;
    };
    const firstMsg = el.querySelector('textevent')?.getAttribute('message') || '';

    if (tag === 'warmup') {
      blocks.push({
        type: 'warmup',
        duration: Math.round(num('Duration', 300)),
        powerLow: num('PowerLow', 0.45),
        powerHigh: num('PowerHigh', 0.75),
        label: 'Warmup',
        message: firstMsg,
      });
    } else if (tag === 'cooldown') {
      blocks.push({
        type: 'cooldown',
        duration: Math.round(num('Duration', 300)),
        powerLow: num('PowerLow', 0.65),
        powerHigh: num('PowerHigh', 0.40),
        label: 'Cooldown',
        message: firstMsg,
      });
    } else if (tag === 'ramp') {
      blocks.push({
        type: 'ramp',
        duration: Math.round(num('Duration', 300)),
        powerLow: num('PowerLow', 0.50),
        powerHigh: num('PowerHigh', 0.90),
        label: 'Ramp',
        message: firstMsg,
      });
    } else if (tag === 'steadystate') {
      blocks.push({
        type: 'steady',
        duration: Math.round(num('Duration', 300)),
        power: num('Power', num('PowerLow', 0.75)),
        cadenceTarget: num('Cadence', 0) || null,
        label: 'Steady State',
        message: firstMsg,
      });
    } else if (tag === 'intervalst') {
      blocks.push({
        type: 'intervals',
        repeat: Math.max(1, Math.round(num('Repeat', 3))),
        onDuration: Math.round(num('OnDuration', 60)),
        offDuration: Math.round(num('OffDuration', 60)),
        onPower: num('OnPower', 1.05),
        offPower: num('OffPower', 0.55),
        cadenceTarget: num('Cadence', 0) || null,
        label: 'Intervals',
        message: firstMsg,
      });
    } else if (tag === 'freeride') {
      blocks.push({
        type: 'freeride',
        duration: Math.round(num('Duration', 300)),
        label: 'Free Ride',
        message: firstMsg,
      });
    }
  }

  if (blocks.length === 0) {
    throw new Error('No workout intervals were found in this .zwo file.');
  }

  return {
    id: `imported-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    author,
    category: 'Imported',
    description: description || `Imported from ${filename}`,
    builtin: false,
    blocks,
  };
}

function parseMrcOrErg(filename, text, isErg, currentFtp = 250) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  let name = filename.replace(/\.(mrc|erg)$/i, '');
  let description = '';
  let fileFtp = currentFtp;
  let inHeader = false;
  let inData = false;
  const points = [];

  for (const line of lines) {
    if (!line) continue;
    const upper = line.toUpperCase();
    if (upper === '[COURSE HEADER]') { inHeader = true; inData = false; continue; }
    if (upper === '[END COURSE HEADER]') { inHeader = false; continue; }
    if (upper === '[COURSE DATA]') { inData = true; inHeader = false; continue; }
    if (upper === '[END COURSE DATA]') { inData = false; continue; }

    if (inHeader) {
      const [k, ...rest] = line.split('=');
      const key = (k || '').trim().toUpperCase();
      const val = rest.join('=').trim();
      if (key === 'DESCRIPTION' && val) description = val;
      if (key === 'FILE NAME' && val) name = val.replace(/\.(mrc|erg)$/i, '');
      if (key === 'FTP' && parseFloat(val) > 0) fileFtp = parseFloat(val);
    } else if (inData) {
      const parts = line.split(/\s+/);
      if (parts.length >= 2) {
        const min = parseFloat(parts[0]);
        const val = parseFloat(parts[1]);
        if (Number.isFinite(min) && Number.isFinite(val)) {
          const frac = isErg ? val / Math.max(50, fileFtp) : val / 100;
          points.push({ sec: Math.round(min * 60), frac: Number(frac.toFixed(3)) });
        }
      }
    }
  }

  if (points.length < 2) {
    throw new Error('Could not find valid [COURSE DATA] points in this .mrc/.erg file.');
  }

  const blocks = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const duration = b.sec - a.sec;
    if (duration <= 0) continue;
    if (Math.abs(a.frac - b.frac) < 0.005) {
      blocks.push({
        type: 'steady',
        duration,
        power: a.frac,
        label: `Block ${blocks.length + 1}`,
      });
    } else {
      blocks.push({
        type: a.frac < b.frac ? 'warmup' : 'cooldown',
        duration,
        powerLow: a.frac,
        powerHigh: b.frac,
        label: a.frac < b.frac ? 'Ramp Up' : 'Ramp Down',
      });
    }
  }

  return {
    id: `imported-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    author: 'Imported',
    category: 'Imported',
    description: description || `Imported from ${filename}`,
    builtin: false,
    blocks,
  };
}

function escapeXml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Serialize a VeloForge workout to a Zwift-compatible .zwo XML string.
 */
export function serializeToZWO(workout) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<workout_file>',
    `  <author>${escapeXml(workout.author || 'VeloForge')}</author>`,
    `  <name>${escapeXml(workout.name || 'Custom Workout')}</name>`,
    `  <description>${escapeXml(workout.description || '')}</description>`,
    '  <sportType>bike</sportType>',
    '  <tags/>',
    '  <workout>',
  ];

  for (const b of workout.blocks || []) {
    const msgXml = b.message
      ? `\n      <textevent timeoffset="0" message="${escapeXml(b.message)}"/>\n    `
      : '';
    if (b.type === 'warmup') {
      lines.push(`    <Warmup Duration="${Math.round(b.duration)}" PowerLow="${Number(b.powerLow).toFixed(2)}" PowerHigh="${Number(b.powerHigh).toFixed(2)}">${msgXml}</Warmup>`);
    } else if (b.type === 'cooldown') {
      lines.push(`    <Cooldown Duration="${Math.round(b.duration)}" PowerLow="${Number(b.powerLow).toFixed(2)}" PowerHigh="${Number(b.powerHigh).toFixed(2)}">${msgXml}</Cooldown>`);
    } else if (b.type === 'ramp') {
      lines.push(`    <Ramp Duration="${Math.round(b.duration)}" PowerLow="${Number(b.powerLow).toFixed(2)}" PowerHigh="${Number(b.powerHigh).toFixed(2)}">${msgXml}</Ramp>`);
    } else if (b.type === 'intervals') {
      lines.push(`    <IntervalsT Repeat="${Math.round(b.repeat)}" OnDuration="${Math.round(b.onDuration)}" OffDuration="${Math.round(b.offDuration)}" OnPower="${Number(b.onPower).toFixed(2)}" OffPower="${Number(b.offPower).toFixed(2)}">${msgXml}</IntervalsT>`);
    } else if (b.type === 'freeride') {
      lines.push(`    <FreeRide Duration="${Math.round(b.duration)}">${msgXml}</FreeRide>`);
    } else {
      lines.push(`    <SteadyState Duration="${Math.round(b.duration)}" Power="${Number(b.power).toFixed(2)}">${msgXml}</SteadyState>`);
    }
  }

  lines.push('  </workout>');
  lines.push('</workout_file>');
  return lines.join('\n');
}
