// ============================================================================
// Strava OAuth & Automatic .FIT Activity Upload Integration
// Tokens are stored strictly in the rider's own browser (localStorage).
// OAuth token exchange/refresh & multipart upload proxy through Cloudflare Worker
// so the Strava client_secret never touches client-side code.
// ============================================================================

import { STRAVA_CONFIG } from '../config.js';
import { buildFitBytes } from '../export/fit.js';

const STORAGE_KEY = 'veloforge_strava_auth';
const STATE_KEY = 'veloforge_strava_oauth_state';

function workerEndpoint(path) {
  return `${STRAVA_CONFIG.workerUrl.replace(/\/+$/, '')}${path}`;
}

export class StravaClient {
  constructor() {
    this._auth = this._loadAuth();
  }

  _loadAuth() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed?.refreshToken || !parsed?.accessToken) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  _saveAuth(auth) {
    this._auth = auth;
    try {
      if (auth) localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
      else localStorage.removeItem(STORAGE_KEY);
    } catch (err) {
      console.warn('[Strava] Could not persist auth state:', err);
    }
  }

  get isConfigured() {
    return Boolean(STRAVA_CONFIG.clientId && STRAVA_CONFIG.workerUrl);
  }

  get isConnected() {
    return Boolean(this._auth?.refreshToken);
  }

  get athlete() {
    return this._auth?.athlete || null;
  }

  get athleteDisplayName() {
    const a = this.athlete;
    if (!a) return 'Strava Athlete';
    const full = `${a.firstname || ''} ${a.lastname || ''}`.trim();
    return full || a.username || `Athlete #${a.id || ''}`;
  }

  /**
   * Redirect browser to Strava OAuth consent screen.
   * Inside VeloForge Desktop (Electron), opens the user's real system browser
   * (so Google/Apple sign-in on Strava works seamlessly) and returns the result.
   */
  async beginOAuth() {
    if (!this.isConfigured) {
      throw new Error('Strava API is not configured.');
    }
    const redirectUri = `${window.location.origin}${window.location.pathname}`;

    if (window.veloforgeDesktop?.startExternalOAuth) {
      const params = new URLSearchParams({
        client_id: String(STRAVA_CONFIG.clientId),
        response_type: 'code',
        redirect_uri: redirectUri,
        approval_prompt: 'auto',
        scope: STRAVA_CONFIG.scope || 'read,activity:write',
        state: '__VF_STATE__',
      });
      const authorizeUrlTemplate = `https://www.strava.com/oauth/authorize?${params.toString()}`;
      const res = await window.veloforgeDesktop.startExternalOAuth({
        provider: 'strava',
        authorizeUrlTemplate,
      });
      if (res?.error) {
        return { handled: true, cancelled: res.error === 'access_denied', error: res.error };
      }
      if (!res?.code) {
        return { handled: true, error: 'Strava did not return an authorization code.' };
      }
      return this.exchangeCode(res.code);
    }

    const state = `vf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    try {
      sessionStorage.setItem(STATE_KEY, state);
    } catch {}

    const params = new URLSearchParams({
      client_id: String(STRAVA_CONFIG.clientId),
      response_type: 'code',
      redirect_uri: redirectUri,
      approval_prompt: 'auto',
      scope: STRAVA_CONFIG.scope || 'read,activity:write',
      state,
    });
    window.location.href = `https://www.strava.com/oauth/authorize?${params.toString()}`;
    return { handled: false, redirected: true };
  }

  /**
   * Check current URL for Strava OAuth callback (?code=... or ?error=...),
   * clean URL query params, and exchange the code via our Cloudflare Worker.
   */
  async handleOAuthCallback() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const error = params.get('error');
    const state = params.get('state');

    if (!code && !error) {
      return { handled: false };
    }

    // Clean OAuth params out of the browser URL right away
    try {
      const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
      window.history.replaceState({}, document.title, cleanUrl);
    } catch {}

    let expectedState = null;
    try {
      expectedState = sessionStorage.getItem(STATE_KEY);
      sessionStorage.removeItem(STATE_KEY);
    } catch {}

    if (error) {
      return { handled: true, cancelled: error === 'access_denied', error };
    }

    if (expectedState && state && expectedState !== state) {
      return { handled: true, error: 'OAuth state mismatch — please try connecting again.' };
    }

    return this.exchangeCode(code);
  }

  async exchangeCode(code) {
    try {
      const res = await fetch(workerEndpoint('/exchange'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.access_token || !data.refresh_token) {
        const msg = data.message || data.error || `Strava login failed (HTTP ${res.status})`;
        return { handled: true, error: msg };
      }

      const athlete = data.athlete
        ? {
            id: data.athlete.id,
            firstname: data.athlete.firstname || '',
            lastname: data.athlete.lastname || '',
            username: data.athlete.username || '',
            profile: data.athlete.profile_medium || data.athlete.profile || '',
          }
        : null;

      this._saveAuth({
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: Number(data.expires_at) || Math.floor(Date.now() / 1000) + 18000,
        athlete,
        connectedAt: Date.now(),
      });

      return { handled: true, connected: true, athlete };
    } catch (err) {
      return { handled: true, error: err.message || 'Network error exchanging Strava token.' };
    }
  }

  /**
   * Return a valid Strava access token, automatically refreshing if expired or within 2 min of expiry.
   */
  async getValidAccessToken() {
    if (!this._auth?.refreshToken) {
      throw new Error('Not connected to Strava.');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (this._auth.accessToken && this._auth.expiresAt && nowSec < this._auth.expiresAt - 120) {
      return this._auth.accessToken;
    }

    const res = await fetch(workerEndpoint('/refresh'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: this._auth.refreshToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      if (res.status === 400 || res.status === 401) {
        this._saveAuth(null);
        throw new Error('Strava authorization expired — please reconnect in Settings.');
      }
      throw new Error(data.message || data.error || `Strava token refresh failed (HTTP ${res.status})`);
    }

    this._saveAuth({
      ...this._auth,
      accessToken: data.access_token,
      refreshToken: data.refresh_token || this._auth.refreshToken,
      expiresAt: Number(data.expires_at) || nowSec + 18000,
    });
    return this._auth.accessToken;
  }

  /**
   * Disconnect local tokens and best-effort deauthorize on Strava.
   */
  async disconnect() {
    const token = this._auth?.accessToken;
    this._saveAuth(null);
    if (token) {
      try {
        await fetch(workerEndpoint('/deauthorize'), {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {}
    }
  }

  /**
   * Encode a saved VeloForge ride as binary .FIT and upload it to Strava,
   * polling until Strava finishes processing and returns an activity_id.
   */
  async uploadRide(ride, { includeGps = true, onStatus = () => {} } = {}) {
    if (!ride) throw new Error('No ride data to upload.');
    if (ride.simulated) {
      throw new Error('Simulated rides cannot be uploaded to Strava.');
    }
    onStatus('Authorizing…');
    const accessToken = await this.getValidAccessToken();

    const rideHasGps = (ride.samples || []).some((s) => s.lat != null && s.lon != null);
    const exportGps = Boolean(includeGps && rideHasGps);
    const fitBytes = buildFitBytes(ride, { includeGps: exportGps });

    const summaryParts = [];
    if (ride.avgPower) summaryParts.push(`Avg ${Math.round(ride.avgPower)}W`);
    if (ride.np) summaryParts.push(`NP ${Math.round(ride.np)}W`);
    if (ride.tss) summaryParts.push(`TSS ${Math.round(ride.tss)}`);
    if (ride.elevationGainM > 0) summaryParts.push(`+${Math.round(ride.elevationGainM)}m`);
    const desc = `Recorded with VeloForge${summaryParts.length ? ` • ${summaryParts.join(' • ')}` : ''}`;

    const form = new FormData();
    const safeId = String(ride.id || Date.now()).replace(/[^a-z0-9-_]/gi, '_');
    form.append('file', new Blob([fitBytes], { type: 'application/octet-stream' }), `veloforge_${safeId}.fit`);
    form.append('data_type', 'fit');
    form.append('name', ride.title || 'VeloForge Ride');
    form.append('description', desc);
    // For GPS virtual rides, FIT sub_sport=58 (virtual_activity) already tags it properly;
    // for non-GPS rides, trainer=1 ensures Strava marks it as an Indoor Ride.
    form.append('trainer', exportGps ? '0' : '1');
    form.append('external_id', safeId);

    onStatus('Uploading .FIT…');
    const upRes = await fetch(workerEndpoint('/upload'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      body: form,
    });
    const upData = await upRes.json().catch(() => ({}));
    if (!upRes.ok) {
      const errMsg = upData.error || upData.message || `Strava upload failed (HTTP ${upRes.status})`;
      throw new Error(errMsg);
    }

    if (upData.error) {
      throw new Error(upData.error);
    }

    const uploadId = upData.id_str || String(upData.id || '');
    if (upData.activity_id) {
      return {
        uploadId,
        activityId: String(upData.activity_id),
        activityUrl: `https://www.strava.com/activities/${upData.activity_id}`,
        status: upData.status || 'Your activity is ready.',
      };
    }

    // Poll Strava upload processing (usually completes in 2–6 seconds)
    if (uploadId) {
      onStatus('Processing on Strava…');
      for (let attempt = 0; attempt < 12; attempt++) {
        await sleep(1500);
        const pollRes = await fetch(workerEndpoint(`/upload/${uploadId}`), {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const poll = await pollRes.json().catch(() => ({}));
        if (poll.error) {
          // If Strava says it's a duplicate of an existing activity, extract the activity ID cleanly
          const dupMatch = String(poll.error).match(/duplicate of activity\s+(\d+)/i);
          if (dupMatch) {
            return {
              uploadId,
              activityId: dupMatch[1],
              activityUrl: `https://www.strava.com/activities/${dupMatch[1]}`,
              status: 'Already uploaded to Strava.',
              duplicate: true,
            };
          }
          throw new Error(poll.error);
        }
        if (poll.activity_id) {
          return {
            uploadId,
            activityId: String(poll.activity_id),
            activityUrl: `https://www.strava.com/activities/${poll.activity_id}`,
            status: poll.status || 'Your activity is ready.',
          };
        }
      }
    }

    // Still processing asynchronously on Strava — upload itself succeeded
    return {
      uploadId,
      activityId: null,
      activityUrl: 'https://www.strava.com/athlete/training',
      status: 'Uploaded — Strava is finishing processing.',
    };
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
