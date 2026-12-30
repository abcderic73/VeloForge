// ============================================================================
// Intervals.icu OAuth 2.0 (Public Client + PKCE S256) & Two-Way Workout Sync
// - Pulls upcoming 7-day planned cycling workouts (workout_doc JSON & .zwo fallback)
// - Optionally reads cycling FTP from athlete sport settings
// - Uploads completed rides as binary .FIT files directly to Intervals.icu
// Tokens are stored strictly in the rider's own browser (localStorage).
// ============================================================================

import { INTERVALS_CONFIG } from '../config.js';
import { parseWorkoutFile } from '../workouts/parser.js';
import { buildFitBytes } from '../export/fit.js';

const AUTH_STORAGE_KEY = 'veloforge_intervals_auth';
const PLAN_CACHE_KEY = 'veloforge_intervals_plan_cache_v1';
const LEGACY_RECENT_CACHE_KEY = 'veloforge_intervals_recent_v1';
const RECENT_CACHE_KEY = 'veloforge_intervals_history_v2';
const RECENT_CACHE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_HISTORY_DAYS = 735;
const OAUTH_PENDING_KEY = 'veloforge_intervals_oauth_pending';
const OAUTH_TTL_MS = 15 * 60 * 1000;

const CYCLING_TYPES = new Set([
  'Ride',
  'VirtualRide',
  'MountainBikeRide',
  'GravelRide',
  'EBikeRide',
  'EMountainBikeRide',
  'Handcycle',
  'Velomobile',
  'IndoorCycling',
]);

// Midpoint %FTP approximations when an Intervals.icu step targets a Coggan power zone
const ZONE_MID_FRAC = {
  1: 0.50,
  2: 0.65,
  3: 0.83,
  4: 0.98,
  5: 1.13,
  6: 1.30,
  7: 1.60,
};

function apiUrl(path) {
  return `${INTERVALS_CONFIG.baseUrl.replace(/\/+$/, '')}${path}`;
}

/**
 * Format a Date object as local YYYY-MM-DD (never UTC-shifted).
 */
export function formatLocalDateYmd(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addLocalDays(baseDate, offsetDays) {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + offsetDays);
  return d;
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Utf8(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

async function generatePkcePair() {
  const verifierBytes = new Uint8Array(48);
  crypto.getRandomValues(verifierBytes);
  const verifier = base64UrlEncode(verifierBytes);
  const encoded = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge };
}

function getRedirectUri() {
  return window.veloforgeMobile?.oauthRedirectUri || `${window.location.origin}${window.location.pathname}`;
}

export class IntervalsClient {
  constructor() {
    this._auth = this._loadAuth();
    this._plan = this._loadPlanCache();
  }

  _loadAuth() {
    try {
      const raw = localStorage.getItem(AUTH_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed?.accessToken) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  _saveAuth(auth) {
    this._auth = auth;
    try {
      if (auth) localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(auth));
      else localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch (err) {
      console.warn('[Intervals.icu] Could not persist auth state:', err);
    }
  }

  _loadPlanCache() {
    try {
      const raw = localStorage.getItem(PLAN_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.workouts)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  _savePlanCache(plan) {
    this._plan = plan;
    try {
      if (plan) localStorage.setItem(PLAN_CACHE_KEY, JSON.stringify(plan));
      else localStorage.removeItem(PLAN_CACHE_KEY);
    } catch (err) {
      console.warn('[Intervals.icu] Could not persist plan cache:', err);
    }
  }

  _savePendingOAuth(data) {
    const raw = JSON.stringify({ ...data, createdAt: Date.now() });
    try { sessionStorage.setItem(OAUTH_PENDING_KEY, raw); } catch {}
    try { localStorage.setItem(OAUTH_PENDING_KEY, raw); } catch {}
  }

  _loadPendingOAuth() {
    let raw = null;
    try { raw = sessionStorage.getItem(OAUTH_PENDING_KEY); } catch {}
    if (!raw) {
      try { raw = localStorage.getItem(OAUTH_PENDING_KEY); } catch {}
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed?.createdAt || Date.now() - parsed.createdAt > OAUTH_TTL_MS) {
        this._clearPendingOAuth();
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  _clearPendingOAuth() {
    try { sessionStorage.removeItem(OAUTH_PENDING_KEY); } catch {}
    try { localStorage.removeItem(OAUTH_PENDING_KEY); } catch {}
  }

  get isConfigured() {
    return Boolean(INTERVALS_CONFIG?.clientId);
  }

  get isConnected() {
    return Boolean(this._auth?.accessToken);
  }

  get athlete() {
    return this._auth?.athlete || null;
  }

  get athleteDisplayName() {
    const a = this.athlete;
    if (!a) return 'Intervals.icu Athlete';
    if (a.name) return a.name;
    return a.id ? `Athlete ${a.id}` : 'Intervals.icu Athlete';
  }

  get cachedPlan() {
    return this._plan;
  }

  get lastSyncedAt() {
    return this._plan?.syncedAt || null;
  }

  get remoteFtp() {
    return this._plan?.athleteFtp || this._auth?.athlete?.ftp || null;
  }

  /**
   * Redirect browser to Intervals.icu OAuth 2.0 consent screen using PKCE (S256).
   * Inside VeloForge Desktop (Electron), opens the user's real system browser
   * and exchanges the returned code + PKCE verifier right inside the app.
   */
  async beginOAuth() {
    if (!this.isConfigured) {
      throw new Error('Intervals.icu client ID is not configured.');
    }
    if (!window.crypto?.subtle) {
      throw new Error('Web Crypto (HTTPS or localhost) is required for Intervals.icu PKCE login.');
    }

    const redirectUri = getRedirectUri();
    const { verifier, challenge } = await generatePkcePair();

    const externalOAuth = window.veloforgeDesktop?.startExternalOAuth || window.veloforgeMobile?.startExternalOAuth;
    if (externalOAuth) {
      const params = new URLSearchParams({
        client_id: String(INTERVALS_CONFIG.clientId),
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: INTERVALS_CONFIG.scope || 'CALENDAR:READ,ACTIVITY:WRITE,SETTINGS:READ',
        state: '__VF_STATE__',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      });
      const authorizeUrlTemplate = `${apiUrl('/oauth/authorize')}?${params.toString()}`;
      const res = await externalOAuth({
        provider: 'intervals',
        authorizeUrlTemplate,
      });
      if (res?.error) {
        return { handled: true, cancelled: res.error === 'access_denied', error: res.error };
      }
      if (!res?.code) {
        return { handled: true, error: 'Intervals.icu did not return an authorization code.' };
      }
      return this.exchangeCode(res.code, verifier, redirectUri);
    }

    const state = `icu_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    this._savePendingOAuth({ state, verifier, redirectUri });

    const params = new URLSearchParams({
      client_id: String(INTERVALS_CONFIG.clientId),
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: INTERVALS_CONFIG.scope || 'CALENDAR:READ,ACTIVITY:WRITE,SETTINGS:READ',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });

    window.location.href = `${apiUrl('/oauth/authorize')}?${params.toString()}`;
    return { handled: false, redirected: true };
  }

  /**
   * Inspect URL for an Intervals.icu OAuth callback (?code=...&state=icu_...).
   * Ignores Strava callbacks (state starting with vf_) so both OAuth integrations coexist cleanly.
   */
  async handleOAuthCallback() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const error = params.get('error');
    const state = params.get('state') || '';

    if (!code && !error) {
      return { handled: false };
    }

    const pending = this._loadPendingOAuth();
    const isIntervalsState = state.startsWith('icu_');
    const isStravaState = state.startsWith('vf_');

    // Only claim callbacks belonging to Intervals.icu
    if (isStravaState || (!isIntervalsState && !pending)) {
      return { handled: false };
    }

    // Clean OAuth params out of the browser URL right away
    try {
      const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
      window.history.replaceState({}, document.title, cleanUrl);
    } catch {}

    this._clearPendingOAuth();

    if (error) {
      return {
        handled: true,
        cancelled: error === 'access_denied',
        error: params.get('error_description') || error,
      };
    }

    if (!pending?.verifier) {
      return {
        handled: true,
        error: 'OAuth session expired before returning — please click Connect with Intervals.icu again.',
      };
    }

    if (pending.state && state && pending.state !== state) {
      return { handled: true, error: 'OAuth state mismatch — please try connecting again.' };
    }

    return this.exchangeCode(code, pending.verifier, pending.redirectUri || getRedirectUri());
  }

  async exchangeCode(code, verifier, redirectUri = getRedirectUri()) {
    try {
      const body = new URLSearchParams({
        client_id: String(INTERVALS_CONFIG.clientId),
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      });

      const res = await fetch(apiUrl('/api/oauth/token'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.access_token) {
        const msg = data.error_description || data.error || data.message || `Intervals.icu login failed (HTTP ${res.status})`;
        return { handled: true, error: msg };
      }

      const athlete = data.athlete
        ? {
            id: String(data.athlete.id || ''),
            name: String(data.athlete.name || '').trim(),
          }
        : null;

      this._saveAuth({
        accessToken: data.access_token,
        scope: data.scope || INTERVALS_CONFIG.scope,
        athlete,
        connectedAt: Date.now(),
      });

      return { handled: true, connected: true, athlete };
    } catch (err) {
      return {
        handled: true,
        error: err?.message || 'Network error completing Intervals.icu OAuth.',
      };
    }
  }

  disconnect() {
    this._saveAuth(null);
    this._savePlanCache(null);
    this._clearPendingOAuth();
    try { localStorage.removeItem(RECENT_CACHE_KEY); } catch {}
    try { localStorage.removeItem(LEGACY_RECENT_CACHE_KEY); } catch {}
  }

  getCachedRecentActivities() {
    try {
      const raw = localStorage.getItem(RECENT_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed?.activities) ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * Fetch completed cycling activities from Intervals.icu over the last `days` days
   * (for weekly/monthly/yearly totals & PMC fitness trends). Requires ACTIVITY:READ scope.
   */
  async fetchRecentActivities({ days = DEFAULT_HISTORY_DAYS, force = false } = {}) {
    if (!this.isConnected) return { activities: [], fromCache: false };
    const windowDays = Math.max(1, Math.round(Number(days) || DEFAULT_HISTORY_DAYS));
    const cached = this.getCachedRecentActivities();
    const cacheCoversWindow = Boolean(cached && (cached.windowDays || 0) >= windowDays);
    if (!force && cacheCoversWindow && Date.now() - cached.fetchedAt < RECENT_CACHE_TTL_MS) {
      return { activities: cached.activities, fromCache: true };
    }

    try {
      const today = new Date();
      const oldest = formatLocalDateYmd(addLocalDays(today, -windowDays));
      const newest = formatLocalDateYmd(today);
      const qs = new URLSearchParams({ oldest, newest });
      const res = await this._apiFetch(`/api/v1/athlete/0/activities?${qs.toString()}`);

      if (!res.ok) {
        return { activities: cached?.activities || [], error: `HTTP ${res.status}` };
      }

      const raw = await res.json().catch(() => []);
      const list = Array.isArray(raw) ? raw : [];
      const activities = [];
      for (const a of list) {
        if (!a) continue;
        const type = String(a.type || '').trim();
        if (!CYCLING_TYPES.has(type)) continue;
        const startedAt = Date.parse(a.start_date || a.start_date_local || '');
        if (!Number.isFinite(startedAt)) continue;
        const durationSec = Math.max(0, Math.round(Number(a.moving_time || a.elapsed_time || 0)));
        const distanceMeters = Math.max(0, Math.round(Number(a.distance || 0)));
        const elevationGainM = Math.max(0, Math.round(Number(a.total_elevation_gain || 0)));
        const tss = Math.max(0, Math.round(Number(a.icu_training_load || 0)));
        const npWatts = Math.round(Number(a.icu_weighted_avg_watts || a.icu_average_watts || 0));
        const avgPower = Math.round(Number(a.icu_average_watts || 0));
        activities.push({
          source: 'intervals',
          externalId: String(a.id),
          intervalsActivityId: String(a.id),
          stravaActivityId: a.strava_id ? String(a.strava_id) : null,
          externalRef: String(a.external_id || ''),
          title: String(a.name || 'Intervals.icu Ride'),
          startedAt,
          durationSec,
          distanceMeters,
          elevationGainM,
          npWatts,
          avgPower,
          tss,
          isIndoor: Boolean(a.trainer || type === 'VirtualRide' || type === 'IndoorCycling'),
        });
      }

      activities.sort((a, b) => b.startedAt - a.startedAt);
      try {
        localStorage.setItem(RECENT_CACHE_KEY, JSON.stringify({
          fetchedAt: Date.now(),
          windowDays,
          activities,
        }));
      } catch {}
      return { activities, fromCache: false };
    } catch (err) {
      const msg = String(err?.message || '');
      if (/denied access|permission scope|403/i.test(msg)) {
        return { activities: [], needsReconnect: true };
      }
      return { activities: cached?.activities || [], error: msg || 'Offline' };
    }
  }

  async _apiFetch(path, options = {}) {
    if (!this._auth?.accessToken) {
      throw new Error('Not connected to Intervals.icu.');
    }
    const headers = {
      Authorization: `Bearer ${this._auth.accessToken}`,
      ...(options.headers || {}),
    };
    const res = await fetch(apiUrl(path), { ...options, headers });
    if (res.status === 401) {
      this._saveAuth(null);
      throw new Error('Intervals.icu authorization expired or was revoked — please reconnect in Settings.');
    }
    if (res.status === 403) {
      throw new Error('Intervals.icu denied access for this permission scope — try reconnecting in Settings.');
    }
    return res;
  }

  /**
   * Fetch athlete profile & cycling FTP from Intervals.icu sportSettings.
   */
  async fetchAthleteProfile() {
    try {
      const res = await this._apiFetch('/api/v1/athlete/0');
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (!data) return null;

      const cyclingFtp = extractCyclingFtp(data);
      const nextAthlete = {
        id: String(data.id || this._auth?.athlete?.id || ''),
        name: String(data.name || this._auth?.athlete?.name || '').trim(),
        ftp: cyclingFtp || this._auth?.athlete?.ftp || null,
      };
      if (this._auth) {
        this._saveAuth({ ...this._auth, athlete: nextAthlete });
      }
      return { ...data, cyclingFtp };
    } catch (err) {
      console.warn('[Intervals.icu] Profile fetch skipped:', err?.message || err);
      return null;
    }
  }

  /**
   * Fetch planned cycling workouts for the next `days` days (default 7: today + next 6 days).
   * Parses native workout_doc JSON first, falling back to .zwo base64 XML when provided.
   */
  async syncPlannedWorkouts({ days = INTERVALS_CONFIG.syncDays || 7, fallbackFtp = 250 } = {}) {
    if (!this.isConnected) {
      throw new Error('Not connected to Intervals.icu.');
    }

    const today = new Date();
    const oldest = formatLocalDateYmd(today);
    const newest = formatLocalDateYmd(addLocalDays(today, Math.max(1, days) - 1));

    const qs = new URLSearchParams({
      oldest,
      newest,
      category: 'WORKOUT',
      ext: 'zwo',
      resolve: 'true',
    });

    const [eventsRes, profile] = await Promise.all([
      this._apiFetch(`/api/v1/athlete/0/events?${qs.toString()}`),
      this.fetchAthleteProfile(),
    ]);

    const eventsData = await eventsRes.json().catch(() => null);
    if (!eventsRes.ok || !Array.isArray(eventsData)) {
      const msg = eventsData?.error || eventsData?.message || `Intervals.icu sync failed (HTTP ${eventsRes.status})`;
      throw new Error(msg);
    }

    const athleteFtp = profile?.cyclingFtp || this._auth?.athlete?.ftp || null;
    const effectiveFtp = athleteFtp || fallbackFtp || 250;

    const workouts = [];
    for (const ev of eventsData) {
      if (!isCyclingEvent(ev)) continue;
      const converted = convertIntervalsEventToWorkout(ev, effectiveFtp);
      if (converted) workouts.push(converted);
    }

    // Sort chronologically by scheduled date, then by event ID
    workouts.sort((a, b) =>
      String(a.scheduledDate || '').localeCompare(String(b.scheduledDate || ''))
      || String(a.externalId || '').localeCompare(String(b.externalId || ''))
    );

    const plan = {
      oldest,
      newest,
      days,
      syncedAt: Date.now(),
      athleteFtp: athleteFtp || workouts.find((w) => w.intervalsFtp)?.intervalsFtp || null,
      workouts,
    };

    this._savePlanCache(plan);
    return plan;
  }

  /**
   * Encode a saved VeloForge ride as binary .FIT and upload it to Intervals.icu.
   */
  async uploadRide(ride, { includeGps = true, onStatus = () => {} } = {}) {
    if (!ride) throw new Error('No ride data to upload.');
    if (ride.simulated) {
      throw new Error('Simulated rides cannot be uploaded to Intervals.icu.');
    }
    if (!this.isConnected) {
      throw new Error('Not connected to Intervals.icu.');
    }

    onStatus('Building .FIT…');
    const rideHasGps = (ride.samples || []).some((s) => s.lat != null && s.lon != null);
    const exportGps = Boolean(includeGps && rideHasGps);
    const fitBytes = buildFitBytes(ride, { includeGps: exportGps });

    const summaryParts = [];
    if (ride.avgPower) summaryParts.push(`Avg ${Math.round(ride.avgPower)}W`);
    if (ride.np) summaryParts.push(`NP ${Math.round(ride.np)}W`);
    if (ride.tss) summaryParts.push(`TSS ${Math.round(ride.tss)}`);
    if (ride.elevationGainM > 0) summaryParts.push(`+${Math.round(ride.elevationGainM)}m`);
    const desc = `Recorded with VeloForge${summaryParts.length ? ` • ${summaryParts.join(' • ')}` : ''}`;

    const safeId = String(ride.id || Date.now()).replace(/[^a-z0-9-_]/gi, '_');
    const qs = new URLSearchParams({
      name: ride.title || 'VeloForge Ride',
      description: desc,
      external_id: safeId,
    });

    const form = new FormData();
    form.append('file', new Blob([fitBytes], { type: 'application/octet-stream' }), `veloforge_${safeId}.fit`);

    onStatus('Uploading to Intervals.icu…');
    const res = await this._apiFetch(`/api/v1/athlete/0/activities?${qs.toString()}`, {
      method: 'POST',
      body: form,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error || data?.message || `Intervals.icu upload failed (HTTP ${res.status})`;
      throw new Error(msg);
    }

    // Response may be an array ([{ id, icu_athlete_id }]) or a single object ({ id })
    const item = Array.isArray(data) ? data[0] : data;
    const activityId = item?.id != null ? String(item.id) : null;
    const activityUrl = activityId
      ? `${apiUrl('/activities')}/${encodeURIComponent(activityId)}`
      : `${apiUrl('/')}`;

    return {
      activityId,
      activityUrl,
      duplicate: res.status === 200 && !activityId,
    };
  }
}

// ============================================================================
// Event & workout_doc Conversion Helpers
// ============================================================================

function extractCyclingFtp(athleteData) {
  const list = Array.isArray(athleteData?.sportSettings) ? athleteData.sportSettings : [];
  for (const s of list) {
    const types = Array.isArray(s?.types) ? s.types : [];
    if (types.some((t) => t === 'Ride' || t === 'VirtualRide')) {
      const ftp = Number(s.ftp || s.indoor_ftp);
      if (Number.isFinite(ftp) && ftp >= 50 && ftp <= 700) return Math.round(ftp);
    }
  }
  const fallback = Number(athleteData?.icu_ftp || athleteData?.ftp);
  return Number.isFinite(fallback) && fallback >= 50 && fallback <= 700 ? Math.round(fallback) : null;
}

function isCyclingEvent(ev) {
  if (!ev) return false;
  if (ev.category && ev.category !== 'WORKOUT') return false;
  const type = String(ev.type || '').trim();
  if (!type) return Boolean(ev.workout_doc || ev.workout_file_base64);
  return CYCLING_TYPES.has(type);
}

export function convertIntervalsEventToWorkout(ev, fallbackFtp = 250) {
  const scheduledDate = String(ev.start_date_local || '').slice(0, 10) || formatLocalDateYmd();
  const workoutFtp = Number(ev.workout_doc?.ftp) || fallbackFtp || 250;
  const name = String(ev.name || 'Planned Cycling Workout').trim();
  const coachNotes = String(ev.description || '').trim();

  let blocks = [];
  let hasStructuredSteps = false;

  // 1. Prefer Intervals.icu native workout_doc JSON (preserves ramps, repeats, cues, cadence)
  if (ev.workout_doc && Array.isArray(ev.workout_doc.steps) && ev.workout_doc.steps.length > 0) {
    blocks = convertWorkoutDocSteps(ev.workout_doc.steps, workoutFtp);
    if (blocks.length > 0) hasStructuredSteps = true;
  }

  // 2. Fallback to .zwo base64 file returned by ext=zwo
  if (blocks.length === 0 && ev.workout_file_base64) {
    try {
      const xmlText = decodeBase64Utf8(ev.workout_file_base64);
      const parsed = parseWorkoutFile(ev.workout_filename || `${name}.zwo`, xmlText, workoutFtp);
      if (parsed?.blocks?.length > 0) {
        blocks = parsed.blocks;
        hasStructuredSteps = true;
      }
    } catch (err) {
      console.warn(`[Intervals.icu] Failed decoding .zwo for "${name}":`, err);
    }
  }

  // 3. Fallback for unstructured planned rides (e.g., coach wrote duration + notes without interval syntax)
  if (blocks.length === 0) {
    const durSec = Math.max(300, Math.round(Number(ev.moving_time || ev.workout_doc?.duration || 3600)));
    blocks = [{
      type: 'freeride',
      duration: durSec,
      label: 'Coach Free Ride',
      message: coachNotes ? coachNotes.slice(0, 140) : 'Unstructured planned session from Intervals.icu.',
    }];
  }

  return {
    id: `intervals-ev-${ev.id}`,
    externalId: String(ev.id),
    source: 'intervals',
    scheduledDate,
    name,
    author: 'Intervals.icu',
    category: 'Intervals.icu',
    description: coachNotes || 'Planned workout synced from Intervals.icu.',
    coachNotes,
    rawIntervalsText: coachNotes,
    sportType: ev.type || 'Ride',
    plannedLoad: Number.isFinite(Number(ev.icu_training_load)) ? Math.round(Number(ev.icu_training_load)) : null,
    pairedActivityId: ev.paired_activity_id != null ? String(ev.paired_activity_id) : null,
    intervalsFtp: Number(ev.workout_doc?.ftp) || null,
    hasStructuredSteps,
    builtin: false,
    blocks,
  };
}

/**
 * Recursively convert Intervals.icu workout_doc.steps into VeloForge workout blocks.
 */
function convertWorkoutDocSteps(steps, ftp) {
  const out = [];
  if (!Array.isArray(steps)) return out;

  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;

    // Repeated nested steps
    if (Array.isArray(step.steps) && step.steps.length > 0) {
      const reps = Math.max(1, Math.round(Number(step.reps) || 1));

      // Detect clean 2-step steady on/off interval pair -> compact VeloForge 'intervals' block
      if (reps > 1 && step.steps.length === 2) {
        const sOn = step.steps[0];
        const sOff = step.steps[1];
        const bOn = singleStepToBlock(sOn, ftp);
        const bOff = singleStepToBlock(sOff, ftp);
        if (bOn?.type === 'steady' && bOff?.type === 'steady') {
          out.push({
            type: 'intervals',
            repeat: reps,
            onDuration: bOn.duration,
            offDuration: bOff.duration,
            onPower: bOn.power,
            offPower: bOff.power,
            cadenceTarget: bOn.cadenceTarget || null,
            label: cleanLabel(step.text || bOn.label || 'Intervals'),
            message: bOn.message || cleanLabel(step.text || ''),
          });
          continue;
        }
      }

      // General nested repetition -> unroll cleanly
      for (let i = 0; i < reps; i++) {
        const inner = convertWorkoutDocSteps(step.steps, ftp);
        for (const b of inner) {
          out.push({
            ...b,
            label: reps > 1 ? `${b.label} (${i + 1}/${reps})` : b.label,
            message: i === 0 ? (b.message || cleanLabel(step.text || '')) : '',
          });
        }
      }
      continue;
    }

    const block = singleStepToBlock(step, ftp);
    if (block) out.push(block);
  }

  return out;
}

function singleStepToBlock(step, ftp) {
  const duration = Math.round(Number(step.duration) || 0);
  if (duration < 5) return null;

  const text = cleanLabel(step.text || '');
  const cadenceTarget = extractCadenceTarget(step.cadence);

  if (step.freeride || step.freeRide || step.power?.units === 'freeride') {
    return {
      type: 'freeride',
      duration,
      label: text || 'Free Ride',
      message: text || 'Ride at your own pace (ERG paused).',
    };
  }

  const powerRange = extractPowerFractions(step, ftp);
  if (!powerRange) {
    // Heart-rate-only or open step -> freeride block with coach cue
    return {
      type: 'freeride',
      duration,
      label: text || 'Open Effort',
      message: text || 'Follow target effort (no power target specified).',
    };
  }

  const { startFrac, endFrac, isRamp } = powerRange;
  const clampedStart = clampFrac(startFrac);
  const clampedEnd = clampFrac(endFrac);

  if (isRamp && Math.abs(clampedStart - clampedEnd) >= 0.01) {
    const type = step.warmup
      ? 'warmup'
      : step.cooldown
        ? 'cooldown'
        : clampedEnd < clampedStart
          ? 'cooldown'
          : 'ramp';
    return {
      type,
      duration,
      powerLow: clampedStart,
      powerHigh: clampedEnd,
      cadenceTarget,
      label: text || (type === 'warmup' ? 'Warmup' : type === 'cooldown' ? 'Cooldown' : 'Ramp'),
      message: text,
    };
  }

  return {
    type: 'steady',
    duration,
    power: Number(((clampedStart + clampedEnd) / 2).toFixed(3)),
    cadenceTarget,
    label: text || (step.warmup ? 'Warmup' : step.cooldown ? 'Cooldown' : 'Steady State'),
    message: text,
  };
}

function extractPowerFractions(step, ftp) {
  const safeFtp = Math.max(50, Number(ftp) || 250);
  const raw = step.power;
  const resolved = step._power;

  // 1. Explicit power target with units
  if (raw && typeof raw === 'object') {
    const units = String(raw.units || '').toLowerCase();
    const isRamp = Boolean(step.ramp || step.warmup || step.cooldown || (raw.start != null && raw.end != null && Math.abs(raw.start - raw.end) > 8));

    if (units === '%ftp' || units === '%mmp') {
      if (Number.isFinite(Number(raw.start)) && Number.isFinite(Number(raw.end))) {
        return {
          startFrac: Number(raw.start) / 100,
          endFrac: Number(raw.end) / 100,
          isRamp: Boolean(step.ramp || (step.ramp !== false && (step.warmup || step.cooldown))),
        };
      }
      if (Number.isFinite(Number(raw.value))) {
        const f = Number(raw.value) / 100;
        return { startFrac: f, endFrac: f, isRamp: false };
      }
    }

    if (units === 'w' || units === 'watts') {
      if (Number.isFinite(Number(raw.start)) && Number.isFinite(Number(raw.end))) {
        return {
          startFrac: Number(raw.start) / safeFtp,
          endFrac: Number(raw.end) / safeFtp,
          isRamp: Boolean(step.ramp || (step.ramp !== false && (step.warmup || step.cooldown))),
        };
      }
      if (Number.isFinite(Number(raw.value))) {
        const f = Number(raw.value) / safeFtp;
        return { startFrac: f, endFrac: f, isRamp: false };
      }
    }

    if (units === 'power_zone' || units === 'zone') {
      // Prefer Intervals.icu resolved watts if available
      if (resolved && Number.isFinite(Number(resolved.start)) && Number.isFinite(Number(resolved.end))) {
        const mid = (Number(resolved.start) + Number(resolved.end)) / 2 / safeFtp;
        return { startFrac: mid, endFrac: mid, isRamp: false };
      }
      const z = Math.round(Number(raw.value || raw.start || 2));
      const f = ZONE_MID_FRAC[z] || 0.65;
      return { startFrac: f, endFrac: f, isRamp: false };
    }

    // Fallback when units omitted but start/end/value exist
    if (Number.isFinite(Number(raw.value))) {
      const v = Number(raw.value);
      const f = v > 3 ? v / 100 : v;
      return { startFrac: f, endFrac: f, isRamp: false };
    }
    if (Number.isFinite(Number(raw.start)) && Number.isFinite(Number(raw.end))) {
      const s = Number(raw.start);
      const e = Number(raw.end);
      return {
        startFrac: s > 3 ? s / 100 : s,
        endFrac: e > 3 ? e / 100 : e,
        isRamp,
      };
    }
  }

  // 2. Fallback to Intervals.icu resolved watt values (_power)
  if (resolved && typeof resolved === 'object') {
    if (Number.isFinite(Number(resolved.value))) {
      const f = Number(resolved.value) / safeFtp;
      return { startFrac: f, endFrac: f, isRamp: false };
    }
    if (Number.isFinite(Number(resolved.start)) && Number.isFinite(Number(resolved.end))) {
      const isRamp = Boolean(step.ramp || step.warmup || step.cooldown);
      if (isRamp) {
        return {
          startFrac: Number(resolved.start) / safeFtp,
          endFrac: Number(resolved.end) / safeFtp,
          isRamp: true,
        };
      }
      const mid = (Number(resolved.start) + Number(resolved.end)) / 2 / safeFtp;
      return { startFrac: mid, endFrac: mid, isRamp: false };
    }
  }

  return null;
}

function extractCadenceTarget(cad) {
  if (!cad) return null;
  if (typeof cad === 'number' && Number.isFinite(cad) && cad > 30) return Math.round(cad);
  if (typeof cad === 'object') {
    if (Number.isFinite(Number(cad.value)) && Number(cad.value) > 30) return Math.round(Number(cad.value));
    if (Number.isFinite(Number(cad.start)) && Number.isFinite(Number(cad.end))) {
      return Math.round((Number(cad.start) + Number(cad.end)) / 2);
    }
  }
  return null;
}

function clampFrac(f) {
  if (!Number.isFinite(f)) return 0.65;
  return Number(Math.max(0.25, Math.min(2.5, f)).toFixed(3));
}

function cleanLabel(str = '') {
  return String(str).replace(/\s+/g, ' ').trim().slice(0, 120);
}
