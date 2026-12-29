// ============================================================================
// VeloForge AI Coach Client (Layer B — Cloudflare Worker + Gemini)
// - Authenticates with the signed-in user's Firebase ID token
// - Tracks daily quota (10 free / 50 Buy Me a Coffee supporter) cleanly in UI
// - Sends ONLY compact training summaries (never raw 1Hz telemetry or GPS)
// - Re-validates all AI workouts locally with Layer A physiological guardrails
// ============================================================================

import { AI_COACH_CONFIG, POWER_ZONES } from '../config.js';
import { getPowerZone, computePeakPowers } from '../utils/metrics.js';
import { getWorkoutSummaryFast } from '../training/progression.js';
import { validateWorkoutBlocks } from '../training/planEngine.js';
import { formatLocalYmd, addDaysYmd, parseLocalYmd } from '../training/pmc.js';

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function weekdayName(ymd) {
  return WEEKDAY_NAMES[parseLocalYmd(ymd).getDay()] || '';
}

const QUOTA_CACHE_KEY = 'veloforge_ai_quota_v1';

/**
 * Returns true inside the native Google Play / Capacitor Android wrapper.
 * Used to keep external Buy Me a Coffee donation links out of the Play Store binary.
 */
export function isNativeAndroidApp() {
  if (typeof window !== 'undefined' && window.veloforgeMobile?.isNative) return true;
  if (typeof document !== 'undefined' && document.documentElement?.classList?.contains('native-mobile-app')) return true;
  return false;
}

/**
 * Format an ISO UTC reset timestamp as a friendly countdown (e.g. "5h 14m").
 */
export function formatQuotaResetCountdown(resetsAtIso, nowMs = Date.now()) {
  const ts = Date.parse(resetsAtIso || '');
  if (!Number.isFinite(ts) || ts <= nowMs) return 'soon';
  const diffMin = Math.max(1, Math.round((ts - nowMs) / 60000));
  const hrs = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hrs > 0) return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  return `${mins}m`;
}

/**
 * Build a compact, privacy-safe summary of a saved ride for AI Coach Debrief.
 * Raw 1Hz samples and GPS coordinates are NEVER transmitted.
 */
export function buildCompactRideSummary(ride, ftp = 250) {
  const effFtp = Number(ride?.ftpUsed || ftp || 250);
  const samples = Array.isArray(ride?.samples) ? ride.samples : [];
  const peaks = samples.length >= 5 ? computePeakPowers(samples, [5, 60, 300, 1200]) : {};

  const zoneCounts = POWER_ZONES.map((z) => ({ key: z.key, sec: 0 }));
  for (const s of samples) {
    const z = getPowerZone(s?.p || 0, effFtp);
    if (zoneCounts[z.id - 1]) zoneCounts[z.id - 1].sec += 1;
  }
  const totalSamples = Math.max(1, samples.length);
  const timeInZonesPct = {};
  for (const zc of zoneCounts) {
    const pct = Math.round((zc.sec / totalSamples) * 100);
    if (pct > 0) timeInZonesPct[zc.key] = pct;
  }

  return {
    title: String(ride?.title || 'Indoor Ride').slice(0, 80),
    durationMin: Math.round(Number(ride?.durationSec || 0) / 60),
    avgPowerW: Math.round(Number(ride?.avgPower || 0)),
    normalizedPowerW: Math.round(Number(ride?.np || 0)),
    ftpW: effFtp,
    intensityFactor: Number(Number(ride?.ifactor || 0).toFixed(2)),
    tss: Math.round(Number(ride?.tss || 0)),
    avgHrBpm: ride?.avgHr ? Math.round(ride.avgHr) : null,
    maxHrBpm: ride?.maxHr ? Math.round(ride.maxHr) : null,
    avgCadenceRpm: ride?.avgCadence ? Math.round(ride.avgCadence) : null,
    elevationGainM: ride?.elevationGainM ? Math.round(ride.elevationGainM) : 0,
    rpeOutOf10: ride?.rpe ?? null,
    athleteNotes: ride?.notes ? String(ride.notes).slice(0, 200) : '',
    complianceScorePct: ride?.compliance?.scorePct ?? null,
    complianceStatus: ride?.compliance?.status ?? null,
    aerobicDecouplingPct: ride?.compliance?.aerobicDecouplingPct ?? null,
    peakPowerW: {
      '5s': peaks[5] ?? null,
      '1m': peaks[60] ?? null,
      '5m': peaks[300] ?? null,
      '20m': peaks[1200] ?? null,
    },
    timeInZonesPct,
  };
}

/**
 * Build a compact workout catalog for the AI week-adaptation endpoint.
 */
export function buildCompactWorkoutCatalog(workouts = [], ftp = 250) {
  return (workouts || [])
    .filter((w) => w && w.id && w.id !== 'builtin-quick-demo' && Array.isArray(w.blocks) && w.blocks.length > 0)
    .slice(0, 115)
    .map((w) => {
      const stats = getWorkoutSummaryFast(w, ftp);
      return {
        id: w.id,
        name: w.name,
        category: w.category || 'Custom',
        level: Number(w.level || 0),
        durationMin: Math.round((stats.duration || 0) / 60),
        tss: stats.tss || 0,
      };
    });
}

export class AiCoachClient {
  constructor({
    getIdToken,
    getUserUid,
    onQuotaChange = () => {},
    fetchImpl = null,
    workerUrl = AI_COACH_CONFIG.workerUrl,
  } = {}) {
    this._getIdToken = getIdToken;
    this._getUserUid = getUserUid || (() => null);
    this._onQuotaChange = onQuotaChange;
    this._fetch = fetchImpl;
    this.workerUrl = String(workerUrl || '').replace(/\/+$/, '');
    this.quota = null;
    this.loading = false;
    this.lastError = null;
    this._loadCachedQuota();
  }

  get isConfigured() {
    return Boolean(this.workerUrl);
  }

  _endpoint(path) {
    return `${this.workerUrl}${path}`;
  }

  _loadCachedQuota() {
    try {
      const raw = localStorage.getItem(QUOTA_CACHE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const uid = this._getUserUid();
      const todayUtc = new Date().toISOString().slice(0, 10);
      if (parsed?.quota && parsed.uid && parsed.uid === uid && parsed.quota.date === todayUtc) {
        this.quota = parsed.quota;
      }
    } catch {}
  }

  _saveQuota(quota) {
    if (!quota) return;
    this.quota = quota;
    try {
      const uid = this._getUserUid();
      if (uid) {
        localStorage.setItem(QUOTA_CACHE_KEY, JSON.stringify({ uid, quota }));
      }
    } catch {}
    this._onQuotaChange(quota);
  }

  clearQuota() {
    this.quota = null;
    this.lastError = null;
    try { localStorage.removeItem(QUOTA_CACHE_KEY); } catch {}
    this._onQuotaChange(null);
  }

  async _request(path, { method = 'GET', body = null, timeoutMs = 28000 } = {}) {
    if (!this.isConfigured) {
      throw new Error('AI Coach endpoint is not configured.');
    }
    if (typeof this._getIdToken !== 'function') {
      throw new Error('Sign in to your free VeloForge account to use AI Coach.');
    }

    const token = await this._getIdToken();
    const fetchFn = this._fetch || fetch;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    try {
      const res = await fetchFn(this._endpoint(path), {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller?.signal,
      });

      const data = await res.json().catch(() => ({}));
      if (data?.quota) {
        this._saveQuota(data.quota);
      }

      if (!res.ok) {
        const err = new Error(data?.error || `AI Coach request failed (HTTP ${res.status}).`);
        err.status = res.status;
        err.code = data?.code || (res.status === 429 ? 'QUOTA_EXCEEDED' : 'AI_ERROR');
        err.quota = data?.quota || this.quota;
        throw err;
      }
      this.lastError = null;
      return data;
    } catch (err) {
      if (err?.name === 'AbortError') {
        const tErr = new Error('AI Coach timed out — please try again (no action was used).');
        tErr.code = 'TIMEOUT';
        this.lastError = tErr.message;
        throw tErr;
      }
      this.lastError = err?.message || 'AI Coach unavailable.';
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Fetch current daily quota & supporter tier without consuming an action.
   */
  async fetchQuota({ silent = true } = {}) {
    try {
      const data = await this._request('/ai/quota', { method: 'GET', timeoutMs: 10000 });
      return data.quota || this.quota;
    } catch (err) {
      if (!silent) throw err;
      return this.quota;
    }
  }

  /**
   * Generate a structured custom workout from natural language and run
   * VeloForge's Layer A physiological block validator on the result.
   */
  async generateWorkout({ prompt, ftp = 250, progressionLevels = {}, pmc = null } = {}) {
    const data = await this._request('/ai/workout', {
      method: 'POST',
      body: {
        prompt,
        ftp,
        progressionLevels,
        pmc: pmc ? { ctl: pmc.ctl, atl: pmc.atl, tsb: pmc.tsb, status: pmc.statusLabel } : null,
      },
    });

    const rawW = data?.workout;
    const checked = validateWorkoutBlocks(rawW?.blocks);
    if (!checked.valid) {
      throw new Error(`Generated workout failed safety validation: ${checked.errors.join(' ')}`);
    }

    return {
      workout: {
        id: null,
        name: rawW.name || 'AI Custom Workout',
        category: rawW.category || 'Custom',
        description: rawW.description || 'Generated by VeloForge AI Coach.',
        blocks: checked.blocks,
      },
      warnings: [...(rawW.warnings || []), ...(checked.warnings || [])],
      quota: data.quota || this.quota,
    };
  }

  /**
   * Ask AI Coach to propose adjustments to the next 10 days of the active training plan.
   * Always anchors "today" and "tomorrow" strictly to the rider's local calendar date (never UTC).
   */
  async adaptWeek({ message, plan, pmc = null, progressionLevels = {}, workouts = [], ftp = 250, todayYmd = null } = {}) {
    const now = new Date();
    const today = todayYmd || formatLocalYmd(now);
    const tomorrow = addDaysYmd(today, 1);
    const horizonEnd = addDaysYmd(today, 10);

    const weekSessions = (plan?.sessions || [])
      .filter((s) => s.date >= today && s.date <= horizonEnd)
      .map((s) => ({
        id: s.id,
        date: s.date,
        dayOfWeek: weekdayName(s.date),
        phase: s.phase,
        isRecoveryWeek: Boolean(s.isRecoveryWeek),
        focus: s.focus,
        targetLevel: s.targetLevel,
        workoutId: s.workoutId,
        workoutName: s.workoutName,
        durationMin: Math.round((s.targetDurationSec || 0) / 60),
        targetTss: s.targetTss || 0,
        status: s.status,
      }));

    const sessionByDate = new Map(weekSessions.map((s) => [s.date, s]));
    const calendar = [];
    for (let i = 0; i <= 10; i++) {
      const d = addDaysYmd(today, i);
      const sess = sessionByDate.get(d) || null;
      calendar.push({
        date: d,
        dayOfWeek: weekdayName(d),
        relative: i === 0 ? 'today' : i === 1 ? 'tomorrow' : `+${i}d`,
        sessionId: sess?.id || null,
        status: sess ? sess.status : 'rest',
      });
    }

    const catalog = buildCompactWorkoutCatalog(workouts, ftp);
    const data = await this._request('/ai/adapt-week', {
      method: 'POST',
      body: {
        message,
        localDateContext: {
          today,
          todayWeekday: weekdayName(today),
          tomorrow,
          tomorrowWeekday: weekdayName(tomorrow),
          calendar,
        },
        planSummary: {
          name: plan?.name || '',
          discipline: plan?.goal?.discipline || 'general',
          eventDate: plan?.goal?.eventDate || null,
          weeklyHoursTarget: plan?.goal?.weeklyHoursTarget || 5,
        },
        weekSessions,
        pmc: pmc ? { ctl: pmc.ctl, atl: pmc.atl, tsb: pmc.tsb, rampRate: pmc.rampRate, status: pmc.statusLabel } : null,
        progressionLevels,
        catalog,
      },
    });

    return {
      adaptation: data.adaptation,
      quota: data.quota || this.quota,
    };
  }

  /**
   * Generate a concise AI Coach post-ride debrief from compact ride summary stats.
   */
  async debriefRide({ ride, workout = null, ftp = 250, pmc = null } = {}) {
    const rideSummary = buildCompactRideSummary(ride, ftp);
    const workoutSummary = workout
      ? {
          name: workout.name,
          category: workout.category || 'Custom',
          level: workout.level || null,
        }
      : null;

    const data = await this._request('/ai/debrief', {
      method: 'POST',
      body: {
        rideSummary,
        workoutSummary,
        pmc: pmc ? { ctl: pmc.ctl, atl: pmc.atl, tsb: pmc.tsb, status: pmc.statusLabel } : null,
      },
    });

    return {
      debrief: data.debrief,
      quota: data.quota || this.quota,
    };
  }

  /**
   * Link a Buy Me a Coffee supporter email that differs from the user's VeloForge sign-in email.
   */
  async linkSupporterEmail(email) {
    return this._request('/ai/supporter-link', {
      method: 'POST',
      body: { email: String(email || '').trim() },
    });
  }
}
