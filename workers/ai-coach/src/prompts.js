// ============================================================================
// Structured Prompts & Server-Side Physiological Safety Validators
// ============================================================================

const ALLOWED_CATEGORIES = new Set([
  'Recovery',
  'Endurance',
  'Tempo',
  'Sweet Spot',
  'Threshold',
  'VO2 Max',
  'Anaerobic',
  'Sprint',
  'Test',
  'Custom',
]);

/**
 * Strict server-side workout block sanitizer & physiological safety validator.
 */
export function sanitizeWorkoutBlocks(blocks) {
  const errors = [];
  const warnings = [];
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return { valid: false, blocks: [], totalSec: 0, errors: ['Workout must contain at least one block.'], warnings };
  }

  const clampPct = (v, min = 0.30, max = 2.00) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0.55;
    if (n < min) {
      warnings.push(`Clamped power ${Math.round(n * 100)}% up to ${Math.round(min * 100)}% FTP.`);
      return min;
    }
    if (n > max) {
      warnings.push(`Clamped power ${Math.round(n * 100)}% down to ${Math.round(max * 100)}% FTP.`);
      return max;
    }
    return Number(n.toFixed(2));
  };

  const sanitized = [];
  let totalSec = 0;

  for (let i = 0; i < Math.min(blocks.length, 40); i++) {
    const b = blocks[i];
    if (!b || typeof b !== 'object') continue;
    const type = String(b.type || 'steady').toLowerCase();

    if (type === 'intervals') {
      const repeat = Math.max(1, Math.min(30, Math.round(Number(b.repeat || 1))));
      const onDuration = Math.max(5, Math.min(3600, Math.round(Number(b.onDuration || 60))));
      const offDuration = Math.max(5, Math.min(1800, Math.round(Number(b.offDuration || 60))));
      const maxOn = onDuration > 600 ? 1.10 : onDuration > 180 ? 1.30 : 2.00;
      const onPower = clampPct(b.onPower ?? 1.0, 0.40, maxOn);
      const offPower = clampPct(b.offPower ?? 0.50, 0.30, 0.90);
      totalSec += repeat * (onDuration + offDuration);
      sanitized.push({
        type: 'intervals',
        repeat,
        onDuration,
        onPower,
        offDuration,
        offPower,
        label: String(b.label || 'Intervals').slice(0, 60),
        message: String(b.message || '').slice(0, 180),
      });
    } else if (type === 'warmup' || type === 'cooldown' || type === 'ramp') {
      const duration = Math.max(30, Math.min(3600, Math.round(Number(b.duration || 300))));
      const powerLow = clampPct(b.powerLow ?? (type === 'cooldown' ? 0.65 : 0.45), 0.30, 1.35);
      const powerHigh = clampPct(b.powerHigh ?? (type === 'cooldown' ? 0.40 : 0.75), 0.30, 1.35);
      totalSec += duration;
      sanitized.push({
        type,
        duration,
        powerLow,
        powerHigh,
        label: String(b.label || (type === 'cooldown' ? 'Cooldown' : type === 'warmup' ? 'Warmup' : 'Ramp')).slice(0, 60),
        message: String(b.message || '').slice(0, 180),
      });
    } else if (type === 'freeride') {
      const duration = Math.max(30, Math.min(7200, Math.round(Number(b.duration || 300))));
      totalSec += duration;
      sanitized.push({
        type: 'freeride',
        duration,
        power: clampPct(b.power ?? 0.65, 0.30, 1.05),
        label: String(b.label || 'Free Ride').slice(0, 60),
        message: String(b.message || '').slice(0, 180),
      });
    } else {
      const duration = Math.max(10, Math.min(7200, Math.round(Number(b.duration || 300))));
      const maxSteady = duration > 600 ? 1.10 : duration > 180 ? 1.30 : 2.00;
      const power = clampPct(b.power ?? 0.65, 0.30, maxSteady);
      totalSec += duration;
      sanitized.push({
        type: 'steady',
        duration,
        power,
        label: String(b.label || 'Steady').slice(0, 60),
        message: String(b.message || '').slice(0, 180),
      });
    }
  }

  if (totalSec < 300) errors.push('Total workout duration must be at least 5 minutes.');
  if (totalSec > 6 * 3600) errors.push('Total workout duration cannot exceed 6 hours.');

  return {
    valid: errors.length === 0 && sanitized.length > 0,
    blocks: sanitized,
    totalSec,
    errors,
    warnings,
  };
}

export function buildWorkoutPrompts({ prompt, ftp = 250, progressionLevels = {}, pmc = null } = {}) {
  const systemPrompt = [
    'You are VeloForge AI Coach, an expert endurance cycling coach creating structured ERG indoor workouts.',
    'Always include a sensible warmup and cooldown unless the user explicitly asks otherwise.',
    'Output ONLY valid JSON with this exact schema:',
    '{',
    '  "name": "Short workout title (<= 55 chars)",',
    '  "category": "Recovery|Endurance|Tempo|Sweet Spot|Threshold|VO2 Max|Anaerobic|Sprint|Custom",',
    '  "description": "1-2 sentence coaching summary",',
    '  "blocks": [',
    '    { "type": "warmup", "duration": 300, "powerLow": 0.45, "powerHigh": 0.72, "label": "Warmup", "message": "Optional cue" },',
    '    { "type": "steady", "duration": 600, "power": 0.88, "label": "Sweet Spot", "message": "Optional cue" },',
    '    { "type": "intervals", "repeat": 4, "onDuration": 180, "onPower": 1.15, "offDuration": 180, "offPower": 0.52, "label": "VO2 Intervals", "message": "Optional cue" },',
    '    { "type": "cooldown", "duration": 300, "powerLow": 0.60, "powerHigh": 0.40, "label": "Cooldown", "message": "Optional cue" }',
    '  ]',
    '}',
    'All power values MUST be decimal fractions of FTP (e.g. 0.88 for 88% FTP, 1.15 for 115% FTP).',
    'All durations MUST be integer seconds. Keep total workout duration matched to what the user requested.',
  ].join('\n');

  const userPrompt = JSON.stringify({
    request: String(prompt || '').slice(0, 600),
    athlete: {
      ftpWatts: Number(ftp) || 250,
      progressionLevels,
      formTsb: pmc?.tsb ?? null,
      fitnessCtl: pmc?.ctl ?? null,
    },
  });

  return { systemPrompt, userPrompt };
}

export function validateWorkoutAiOutput(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('AI returned an invalid workout object.');
  }
  const checked = sanitizeWorkoutBlocks(raw.blocks);
  if (!checked.valid) {
    throw new Error(checked.errors.join(' '));
  }
  const rawCat = String(raw.category || 'Custom');
  const category = ALLOWED_CATEGORIES.has(rawCat) ? rawCat : 'Custom';
  return {
    name: String(raw.name || 'AI Custom Workout').trim().slice(0, 60),
    category,
    description: String(raw.description || 'Generated by VeloForge AI Coach.').trim().slice(0, 260),
    blocks: checked.blocks,
    warnings: checked.warnings,
  };
}

export function buildAdaptWeekPrompts({
  message,
  localDateContext = null,
  planSummary,
  weekSessions,
  pmc,
  progressionLevels,
  catalog,
} = {}) {
  const systemPrompt = [
    'You are VeloForge AI Coach, an expert cycling coach helping an athlete adapt their upcoming training week.',
    'Review the athlete message, localDateContext, their Fitness (CTL), Fatigue (ATL), Form (TSB), Progression Levels, upcomingSessions, and the provided workout catalog.',
    'CRITICAL DATE RULE: Always interpret "today", "tomorrow", and weekday names strictly using localDateContext.today, localDateContext.tomorrow, and localDateContext.calendar (the athlete’s local timezone — NEVER UTC).',
    'Supported change actions:',
    '  - "swap": replace the workout on an existing sessionId from upcomingSessions using an exact workoutId from catalog.',
    '  - "add": add a new workout on a rest day using an exact date (YYYY-MM-DD) from localDateContext.calendar and an exact workoutId from catalog.',
    '  - "skip": mark an existing sessionId from upcomingSessions as skipped.',
    '  - "restore": restore a skipped sessionId from upcomingSessions.',
    'If the athlete asks to schedule a workout (e.g. a Ramp Test) on a specific day like tomorrow and that date is currently a rest day in localDateContext.calendar, use action "add" with that exact date — do NOT move it to a different day.',
    'Protect recovery: never stack >2 consecutive hard (Threshold/VO2 Max/Anaerobic/Sprint/Test) days, and adjust surrounding sessions if adding a hard test or workout.',
    'Output ONLY valid JSON with this exact schema:',
    '{',
    '  "summary": "1-sentence summary of the adjustment plan",',
    '  "coachNote": "2-3 concise sentences explaining the physiological reasoning and encouragement (informational coaching, not medical advice)",',
    '  "changes": [',
    '    { "action": "add", "date": "YYYY-MM-DD", "workoutId": "builtin-test-ramp", "reason": "Short reason shown on session card" },',
    '    { "action": "swap", "sessionId": "sess-YYYY-MM-DD", "workoutId": "builtin-...", "reason": "Short reason shown on session card" },',
    '    { "action": "skip", "sessionId": "sess-YYYY-MM-DD", "reason": "Short reason" }',
    '  ]',
    '}',
    'If no schedule edits are needed, return an empty changes array and helpful advice in coachNote.',
  ].join('\n');

  const compactCatalog = Array.isArray(catalog)
    ? catalog.slice(0, 115).map((w) =>
        `${w.id} | ${w.name} | ${w.category} | L${Number(w.level || 0).toFixed(1)} | ${w.durationMin || 0}m | ${w.tss || 0}TSS`
      )
    : [];

  const userPrompt = JSON.stringify({
    athleteMessage: String(message || '').slice(0, 600),
    localDateContext: localDateContext || null,
    plan: planSummary || {},
    pmc: pmc || {},
    progressionLevels: progressionLevels || {},
    upcomingSessions: Array.isArray(weekSessions) ? weekSessions.slice(0, 14) : [],
    catalogFormat: 'workoutId | name | category | level | durationMin | tss',
    catalog: compactCatalog,
  });

  return { systemPrompt, userPrompt };
}

export function validateAdaptWeekOutput(raw, {
  validSessionIds = new Set(),
  validWorkoutIds = new Set(),
  validAddDates = new Set(),
  sessionIdByDate = new Map(),
} = {}) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('AI returned an invalid week adaptation payload.');
  }
  const changes = [];
  for (const ch of Array.isArray(raw.changes) ? raw.changes.slice(0, 10) : []) {
    const action = String(ch?.action || '').toLowerCase();
    const rawDate = String(ch?.date || '').trim();
    const sessionId = String(ch?.sessionId || '');

    if (action === 'add') {
      const workoutId = String(ch?.workoutId || '');
      if (!validWorkoutIds.has(workoutId)) continue;
      // If a session already exists on that date, convert cleanly to a swap on that sessionId
      const existingSessId = sessionIdByDate.get(rawDate) || (validSessionIds.has(sessionId) ? sessionId : '');
      if (existingSessId) {
        changes.push({
          sessionId: existingSessId,
          date: rawDate || null,
          action: 'swap',
          workoutId,
          reason: String(ch?.reason || 'Adapted by AI Coach.').trim().slice(0, 180),
        });
        continue;
      }
      if (!validAddDates.has(rawDate)) continue;
      changes.push({
        sessionId: `sess-${rawDate}`,
        date: rawDate,
        action: 'add',
        workoutId,
        reason: String(ch?.reason || 'Added by AI Coach.').trim().slice(0, 180),
      });
      continue;
    }

    const resolvedSessionId = validSessionIds.has(sessionId)
      ? sessionId
      : (rawDate && sessionIdByDate.get(rawDate)) || '';
    if (!resolvedSessionId) continue;
    if (!['swap', 'skip', 'restore'].includes(action)) continue;

    if (action === 'swap') {
      const workoutId = String(ch?.workoutId || '');
      if (!validWorkoutIds.has(workoutId)) continue;
      changes.push({
        sessionId: resolvedSessionId,
        date: rawDate || null,
        action: 'swap',
        workoutId,
        reason: String(ch?.reason || 'Adapted by AI Coach.').trim().slice(0, 180),
      });
    } else {
      changes.push({
        sessionId: resolvedSessionId,
        date: rawDate || null,
        action,
        workoutId: null,
        reason: String(ch?.reason || (action === 'skip' ? 'Skipped by AI Coach.' : 'Restored by AI Coach.')).trim().slice(0, 180),
      });
    }
  }

  return {
    summary: String(raw.summary || 'Coach Recommendation').trim().slice(0, 160),
    coachNote: String(raw.coachNote || '').trim().slice(0, 700),
    changes,
  };
}

export function buildDebriefPrompts({ rideSummary, workoutSummary = null, pmc = null } = {}) {
  const systemPrompt = [
    'You are VeloForge AI Coach writing a concise, insightful post-ride cycling analysis from ride summary metrics.',
    'Interpret power, Normalized Power, IF, TSS, RPE, workout compliance, Aerobic Decoupling (Pw:Hr drift), time-in-zone distribution, and current Form (TSB).',
    'Never invent numbers not present in the input. Keep tone encouraging, practical, and specific. Informational coaching only, not medical advice.',
    'Output ONLY valid JSON with this exact schema:',
    '{',
    '  "headline": "Punchy 1-line headline summarizing the ride (<= 85 chars)",',
    '  "takeaways": ["Specific insight 1", "Specific insight 2", "Specific insight 3"],',
    '  "recoveryTip": "1 concise hydration/fueling/recovery suggestion",',
    '  "nextStep": "1 concise suggestion for the next 24-48 hours of training"',
    '}',
  ].join('\n');

  const userPrompt = JSON.stringify({
    ride: rideSummary || {},
    plannedWorkout: workoutSummary || null,
    pmc: pmc || null,
  });

  return { systemPrompt, userPrompt };
}

export function validateDebriefOutput(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('AI returned an invalid debrief payload.');
  }
  const takeaways = (Array.isArray(raw.takeaways) ? raw.takeaways : [])
    .map((t) => String(t || '').trim().slice(0, 220))
    .filter(Boolean)
    .slice(0, 4);

  return {
    headline: String(raw.headline || 'Solid Training Session').trim().slice(0, 110),
    takeaways: takeaways.length > 0 ? takeaways : ['Completed your session and added productive aerobic load.'],
    recoveryTip: String(raw.recoveryTip || 'Hydrate, refuel with carbs + protein, and prioritize sleep tonight.').trim().slice(0, 240),
    nextStep: String(raw.nextStep || 'Keep tomorrow’s effort aligned with your leg feel and Form (TSB).').trim().slice(0, 240),
    generatedAt: Date.now(),
  };
}
