// ============================================================================
// Athlete Profile, Training Zones & Backup Settings View
// ============================================================================

import { POWER_ZONES, HR_ZONES, DESKTOP_CONFIG, AI_COACH_CONFIG } from '../config.js';
import { db } from '../storage/db.js';
import { getGitHubIssuesUrl } from '../integrations/feedback.js';
import { getReleases, getLatestVersion } from '../changelog.js';
import { downloadBlob } from '../utils/download.js';
import { isNativeAndroidApp, formatQuotaResetCountdown } from '../integrations/aiCoach.js';

export class SettingsView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
  }

  render() {
    const s = this.app.settings;
    const ftp = s.ftp || 250;
    const maxHr = s.maxHr || 190;
    const cloud = this.app.cloud;
    const isAndroid = isNativeAndroidApp();
    const aiQuota = this.app.aiCoach?.quota;
    const aiIsUnlimited = Boolean(aiQuota?.unlimited);
    const aiLimit = aiQuota?.limit ?? AI_COACH_CONFIG.freeDailyLimit;
    const aiUsed = aiQuota?.used ?? 0;
    const aiIsSupporter = aiQuota?.tier === 'supporter';
    const lastSyncText = cloud.lastSyncedAt
      ? `Last synced ${new Date(cloud.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : 'Auto-syncs when online';

    this.container.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:16px">
        <!-- VeloForge Cloud Account & Sync -->
        <div class="card">
          <div class="card-header" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title">☁️ VeloForge Account &amp; Cloud Sync</h3>
              <div class="card-sub">
                ${cloud.isSignedIn
                  ? `Signed in as <strong>${esc(cloud.user.email || cloud.displayName)}</strong> • ${esc(lastSyncText)}`
                  : 'Sync your athlete settings, custom workouts, uploaded GPX routes, and ride history across all your devices.'}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              ${cloud.isSignedIn ? `
                <button class="btn btn-primary btn-sm" id="set-btn-cloud-sync" ${cloud.syncing ? 'disabled' : ''}>
                  ${cloud.syncing ? 'Syncing…' : '🔄 Sync Now'}
                </button>
                <button class="btn btn-ghost btn-sm" id="set-btn-cloud-signout">Sign Out</button>
                <button class="btn btn-danger btn-sm" id="set-btn-cloud-delete">Delete Account</button>
              ` : `
                <button class="btn btn-primary btn-sm" id="set-btn-cloud-signin">Sign In</button>
                <button class="btn btn-ghost btn-sm" id="set-btn-cloud-signup">Create Free Account</button>
              `}
            </div>
          </div>
          ${cloud.isSignedIn ? `
            <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--text-1);margin-top:2px">
              <span>⚙️ Profile &amp; Zones</span>
              <span>📅 <strong>${(this.app.trainingPlans || []).length}</strong> Training Plans</span>
              <span>📊 <strong>${this.app.customWorkouts.length}</strong> Custom Workouts</span>
              <span>🗺️ <strong>${this.app.customRoutes.length}</strong> Uploaded Routes</span>
              <span>📁 <strong>${this.app.rides.length}</strong> Saved Rides</span>
            </div>
            <div class="settings-ai-quota-row">
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12.5px">
                  <strong>🤖 AI Coach Tier:</strong>
                  <span class="badge" style="background:${aiIsUnlimited ? 'rgba(34,197,94,0.18);color:#22c55e' : aiIsSupporter ? 'rgba(245,158,11,0.18);color:#f59e0b' : 'rgba(56,189,248,0.16);color:var(--accent)'};font-size:11px">
                    ${aiIsUnlimited ? '★ Owner (∞ Unlimited)' : aiIsSupporter ? (isAndroid ? '★ Supporter (50/day)' : '☕ Supporter (50/day)') : 'Free (10/day)'}
                  </span>
                  <span class="mono" style="font-size:12px;color:var(--text-1)">
                    ${aiIsUnlimited ? `${aiUsed} used today` : aiQuota ? `${aiUsed} / ${aiLimit} used today` : `${aiLimit} actions/day`}
                  </span>
                  ${!aiIsUnlimited && aiQuota?.resetsAt ? `<span style="font-size:11.5px;color:var(--text-2)">• resets in ${esc(formatQuotaResetCountdown(aiQuota.resetsAt))}</span>` : ''}
                </div>
                ${isAndroid ? `
                  <div style="font-size:11.5px;color:var(--text-2);margin-top:3px">Account tiers sync automatically from your VeloForge account on the web or desktop app.</div>
                ` : ''}
              </div>
              ${!isAndroid && !aiIsUnlimited ? `
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                  ${!aiIsSupporter ? `<a class="btn btn-coffee btn-sm" href="${AI_COACH_CONFIG.supporterUrl}" target="_blank" rel="noopener">☕ Unlock 50/day</a>` : ''}
                  <button type="button" class="btn btn-ghost btn-sm" id="set-btn-link-bmc">Link BMC Email</button>
                </div>
              ` : ''}
            </div>
          ` : `
            <div style="font-size:12px;color:var(--text-2);margin-top:2px">
              Currently in <strong>Guest Mode</strong> (saved locally in this browser). Signing in automatically merges your existing local data into your account.
            </div>
          `}
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Athlete Profile & Preferences</h3>
              <div class="card-sub">Saved locally in your browser via IndexedDB.</div>
            </div>
            <button class="btn btn-primary" id="set-btn-save">💾 Save Settings</button>
          </div>

          <div class="form-grid">
            <div class="field">
              <label for="set-first-name">First Name</label>
              <input class="input" type="text" id="set-first-name" maxlength="40" placeholder="e.g. Alex" value="${esc(s.firstName || '')}" autocomplete="given-name" />
              <span class="field-hint">Used for your Home screen greeting (optional).</span>
            </div>
            <div class="field">
              <label for="set-ftp">Functional Threshold Power (FTP, Watts)</label>
              <input class="input mono" type="number" id="set-ftp" min="50" max="600" value="${s.ftp}" />
              <span class="field-hint">Scales all workout targets, zones, IF, and TSS.</span>
            </div>
            <div class="field">
              <label for="set-weight">Rider Weight (kg)</label>
              <input class="input mono" type="number" step="0.5" id="set-weight" min="35" max="200" value="${s.weightKg}" />
              <span class="field-hint">Used for W/kg and virtual speed physics.</span>
            </div>
            <div class="field">
              <label for="set-maxhr">Max Heart Rate (bpm)</label>
              <input class="input mono" type="number" id="set-maxhr" min="120" max="230" value="${s.maxHr}" />
            </div>
            <div class="field">
              <label for="set-resthr">Resting Heart Rate (bpm)</label>
              <input class="input mono" type="number" id="set-resthr" min="30" max="110" value="${s.restingHr}" />
            </div>
            <div class="field">
              <label for="set-wheel">Wheel Circumference (mm)</label>
              <input class="input mono" type="number" id="set-wheel" min="1500" max="2500" value="${s.wheelCircumferenceMm}" />
              <span class="field-hint">700x25c ≈ 2105 mm, 700x28c ≈ 2136 mm</span>
            </div>
            <div class="field">
              <label for="set-smooth">Power Display Smoothing</label>
              <select class="select" id="set-smooth">
                <option value="1" ${Number(s.powerSmoothingSec) === 1 ? 'selected' : ''}>1s (Instant)</option>
                <option value="3" ${Number(s.powerSmoothingSec) === 3 ? 'selected' : ''}>3s Average (Recommended)</option>
                <option value="5" ${Number(s.powerSmoothingSec) === 5 ? 'selected' : ''}>5s Average</option>
                <option value="10" ${Number(s.powerSmoothingSec) === 10 ? 'selected' : ''}>10s Average</option>
              </select>
            </div>
            <div class="field">
              <label for="set-units">Display Units</label>
              <select class="select" id="set-units">
                <option value="metric" ${s.units === 'metric' ? 'selected' : ''}>Metric (km/h, km)</option>
                <option value="imperial" ${s.units === 'imperial' ? 'selected' : ''}>Imperial (mph, mi)</option>
              </select>
            </div>
            <div class="field">
              <label for="set-speed-source">Speed &amp; Distance Calculation</label>
              <select class="select" id="set-speed-source">
                <option value="virtual" ${(s.speedSource || 'virtual') === 'virtual' ? 'selected' : ''}>Virtual Speed — Power-Based (Recommended)</option>
                <option value="sensor" ${s.speedSource === 'sensor' ? 'selected' : ''}>Trainer / Wheel Sensor (Raw Flywheel)</option>
              </select>
              <span class="field-hint">Power-based speed works consistently with Zwift Cog single-gear setups and traditional cassettes alike.</span>
            </div>
            <div class="field">
              <label for="set-plan-source">Today’s Planned Workout Source</label>
              <select class="select" id="set-plan-source">
                <option value="auto" ${(s.planSource || 'auto') === 'auto' ? 'selected' : ''}>Auto (VeloForge Plan first, else Intervals.icu)</option>
                <option value="veloforge" ${s.planSource === 'veloforge' ? 'selected' : ''}>VeloForge Adaptive Plan Only</option>
                <option value="intervals" ${s.planSource === 'intervals' ? 'selected' : ''}>Intervals.icu Plan Only</option>
                <option value="off" ${s.planSource === 'off' ? 'selected' : ''}>Hidden (Off)</option>
              </select>
              <span class="field-hint">Controls which calendar drives the Today’s Planned Workout banner on Home &amp; Ride Dashboard.</span>
            </div>
            <div class="field">
              <label>Ride Helpers</label>
              <label style="display:flex;align-items:center;gap:8px;font-weight:500;margin-top:4px;cursor:pointer">
                <input type="checkbox" id="set-audio" ${s.audioCues ? 'checked' : ''} />
                Interval countdown audio cues
              </label>
              <label style="display:flex;align-items:center;gap:8px;font-weight:500;margin-top:6px;cursor:pointer">
                <input type="checkbox" id="set-wakelock" ${s.wakeLock ? 'checked' : ''} />
                Keep screen awake during rides (Wake Lock)
              </label>
              <label style="display:flex;align-items:center;gap:8px;font-weight:500;margin-top:6px;cursor:pointer">
                <input type="checkbox" id="set-auto-focus" ${s.autoRideFocus !== false ? 'checked' : ''} />
                Full-screen Ride Cockpit on Start Ride (hides sidebar &amp; enlarges metrics)
              </label>
              <label style="display:flex;align-items:center;gap:8px;font-weight:500;margin-top:6px;cursor:pointer">
                <input type="checkbox" id="set-auto-pause" ${s.autoPause ? 'checked' : ''} />
                Auto-pause when stopped pedaling for 5s (auto-resumes on pedal stroke)
              </label>
              <label style="display:flex;align-items:center;gap:8px;font-weight:500;margin-top:6px;cursor:pointer">
                <input type="checkbox" id="set-power-match" ${s.powerMatch ? 'checked' : ''} />
                PowerMatch (adjust FTMS trainer ERG target to match standalone Power Meter)
              </label>
            </div>
          </div>
        </div>

        <!-- Strava Integration -->
        <div class="card">
          <div class="card-header" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title" style="display:flex;align-items:center;gap:8px">
                <span class="strava-mark" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                    <path d="M15.387 17.944l-2.089-4.116h-3.065L15.387 24l5.15-10.172h-3.066m-7.008-5.599l2.836 5.598h4.172L10.463 0l-7 13.828h4.169"/>
                  </svg>
                </span>
                Strava Auto-Sync
              </h3>
              <div class="card-sub">Connect your Strava account to automatically upload recorded rides &amp; workouts as <code>.FIT</code> activities.</div>
            </div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              ${this.app.strava.isConnected ? `
                <span class="strava-connected-pill">
                  <span class="dot" style="background:#22c55e"></span>
                  Connected as <strong>${esc(this.app.strava.athleteDisplayName)}</strong>
                </span>
                <button class="btn btn-ghost btn-sm" id="set-btn-strava-disconnect">Disconnect</button>
              ` : `
                <button class="btn btn-strava" id="set-btn-strava-connect">
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
                    <path d="M15.387 17.944l-2.089-4.116h-3.065L15.387 24l5.15-10.172h-3.066m-7.008-5.599l2.836 5.598h4.172L10.463 0l-7 13.828h4.169"/>
                  </svg>
                  Connect with Strava
                </button>
              `}
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px">
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500;cursor:pointer">
              <input type="checkbox" id="set-strava-auto" ${s.stravaAutoUpload !== false ? 'checked' : ''} style="accent-color:#FC4C02" />
              Automatically upload to Strava whenever I click <strong>Save Ride</strong>
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500;cursor:pointer">
              <input type="checkbox" id="set-strava-gps" ${s.stravaIncludeGps !== false ? 'checked' : ''} style="accent-color:#FC4C02" />
              Include Virtual Ride GPS map &amp; elevation when uploading simulated routes
            </label>
            <div style="font-size:11px;color:var(--text-2);margin-top:4px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px">
              <span>Your Strava tokens are stored privately in your own browser only (never uploaded to a VeloForge database).</span>
              <span style="font-weight:700;color:#FC4C02">Powered by Strava</span>
            </div>
          </div>
        </div>

        <!-- Intervals.icu Integration -->
        <div class="card">
          <div class="card-header" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title" style="display:flex;align-items:center;gap:8px">
                <span class="intervals-mark" aria-hidden="true">ICU</span>
                Intervals.icu Two-Way Sync
              </h3>
              <div class="card-sub">
                ${this.app.intervals.isConnected
                  ? `Automatically pulls your next 7 days of planned cycling workouts &amp; uploads completed <code>.FIT</code> rides back.${this.app.intervals.lastSyncedAt ? ` Last synced ${new Date(this.app.intervals.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : ''}`
                  : 'Connect your Intervals.icu account (OAuth 2.0 PKCE) to auto-sync your coach’s 7-day workout plan and upload finished rides.'}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              ${this.app.intervals.isConnected ? `
                <span class="intervals-connected-pill">
                  <span class="dot" style="background:#10b981"></span>
                  Connected as <strong>${esc(this.app.intervals.athleteDisplayName)}</strong>
                </span>
                <button class="btn btn-primary btn-sm" id="set-btn-intervals-sync" ${this.app.intervalsSyncing ? 'disabled' : ''}>
                  ${this.app.intervalsSyncing ? 'Syncing…' : '🔄 Sync Plan'}
                </button>
                <button class="btn btn-ghost btn-sm" id="set-btn-intervals-disconnect">Disconnect</button>
              ` : `
                <button class="btn btn-intervals" id="set-btn-intervals-connect">
                  Connect with Intervals.icu
                </button>
              `}
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px">
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500;cursor:pointer">
              <input type="checkbox" id="set-intervals-autosync" ${s.intervalsAutoSync !== false ? 'checked' : ''} style="accent-color:#10b981" />
              Auto-sync upcoming <strong>7 days</strong> of planned cycling workouts when VeloForge opens
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500;cursor:pointer">
              <input type="checkbox" id="set-intervals-today" ${s.intervalsShowTodayBanner !== false ? 'checked' : ''} style="accent-color:#10b981" />
              Show <strong>Today’s Planned Workout</strong> banner on Home &amp; Ride Dashboard
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500;cursor:pointer">
              <input type="checkbox" id="set-intervals-autoupload" ${s.intervalsAutoUpload !== false ? 'checked' : ''} style="accent-color:#10b981" />
              Automatically upload completed rides (<code>.FIT</code>) to Intervals.icu on <strong>Save Ride</strong>
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500;cursor:pointer">
              <input type="checkbox" id="set-intervals-gps" ${s.intervalsIncludeGps !== false ? 'checked' : ''} style="accent-color:#10b981" />
              Include Virtual Ride GPS map &amp; elevation when uploading simulated routes
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500;cursor:pointer">
              <input type="checkbox" id="set-intervals-ftp" ${s.intervalsSyncFtp ? 'checked' : ''} style="accent-color:#10b981" />
              Sync VeloForge FTP from Intervals.icu cycling FTP${this.app.intervals.remoteFtp ? ` (<span class="mono">${this.app.intervals.remoteFtp} W</span>)` : ''}
            </label>
            ${this.app.intervalsSyncError ? `
              <div style="font-size:12px;color:var(--danger);margin-top:2px">Last sync error: ${esc(this.app.intervalsSyncError)}</div>
            ` : ''}
            <div style="font-size:11px;color:var(--text-2);margin-top:4px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px">
              <span>Uses direct OAuth 2.0 PKCE from your browser — your Intervals.icu token stays strictly in localStorage.</span>
              <span style="font-weight:700;color:#10b981">Intervals.icu</span>
            </div>
          </div>
        </div>

        <!-- Power & HR Zones Reference -->
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px">
          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Coggan Power Zones (FTP: ${ftp} W)</h3>
            </div>
            <table class="zone-table">
              <thead><tr><th>Zone</th><th>Name</th><th>% FTP</th><th>Watts</th></tr></thead>
              <tbody>
                ${POWER_ZONES.map((z) => {
                  const lo = z.minPct === 0 ? 0 : Math.round((ftp * z.minPct) / 100);
                  const hi = z.maxPct > 500 ? '∞' : Math.round((ftp * z.maxPct) / 100);
                  return `
                    <tr>
                      <td><span class="zone-pill" style="background:${z.color}">${z.key}</span></td>
                      <td>${z.name}</td>
                      <td class="mono">${z.maxPct > 500 ? `>${z.minPct - 1}%` : `${z.minPct}–${z.maxPct}%`}</td>
                      <td class="mono">${hi === '∞' ? `>${lo} W` : `${lo}–${hi} W`}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>

          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Heart Rate Zones (Max: ${maxHr} bpm)</h3>
            </div>
            <table class="zone-table">
              <thead><tr><th>Zone</th><th>Name</th><th>% Max HR</th><th>BPM</th></tr></thead>
              <tbody>
                ${HR_ZONES.map((z) => {
                  const lo = Math.round((maxHr * z.minPct) / 100);
                  const hi = Math.round((maxHr * z.maxPct) / 100);
                  return `
                    <tr>
                      <td><span class="zone-pill" style="background:${z.color}">${z.key}</span></td>
                      <td>${z.name}</td>
                      <td class="mono">${z.minPct}–${z.maxPct}%</td>
                      <td class="mono">${lo}–${hi} bpm</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <!-- Local Backup / Restore -->
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Local Data Backup</h3>
              <div class="card-sub">Export or restore your settings, custom workouts, and ride history as JSON.</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn btn-ghost btn-sm" id="set-btn-export">⬇ Export JSON Backup</button>
              <button class="btn btn-ghost btn-sm" id="set-btn-import">⬆ Restore Backup</button>
              <input type="file" id="set-file-import" accept=".json" class="hidden" />
            </div>
          </div>
        </div>

        <!-- Desktop App Shell Status / Update -->
        ${window.veloforgeDesktop?.isDesktop ? `
        <div class="card" style="${this.app.desktopUpdateInfo?.hasUpdate ? 'border-color:rgba(56,189,248,0.55);background:rgba(56,189,248,0.06)' : ''}">
          <div class="card-header" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title">🖥️ VeloForge Desktop Shell <span class="badge" style="margin-left:6px;font-family:var(--font-mono)">v${esc(window.veloforgeDesktop.appVersion || '1.0.2')}</span></h3>
              <div class="card-sub">
                ${this.app.desktopUpdateInfo?.hasUpdate
                  ? `A newer Windows Desktop shell (<strong>v${esc(this.app.desktopUpdateInfo.latestVersion)}</strong>) is available with updated Bluetooth/OAuth shell improvements.`
                  : 'Web updates load automatically from veloforge.xyz. Your Windows desktop shell is up to date.'}
              </div>
            </div>
            ${this.app.desktopUpdateInfo?.hasUpdate ? `
              <a class="btn btn-primary btn-sm" id="set-btn-download-desktop-update" href="${DESKTOP_CONFIG.windowsInstallerUrl}" style="text-decoration:none">
                ⬇ Download v${esc(this.app.desktopUpdateInfo.latestVersion)} (.exe)
              </a>
            ` : ''}
          </div>
        </div>
        ` : ''}

        <!-- Native Mobile App Status (Capacitor Android / iOS) -->
        ${window.veloforgeMobile?.isNative ? `
        <div class="card">
          <div class="card-header" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title">📱 VeloForge Native App <span class="badge" style="margin-left:6px;background:rgba(34,197,94,0.16);color:#22c55e;font-family:var(--font-mono)">v${esc(window.veloforgeMobile.appVersion || getLatestVersion())}</span></h3>
              <div class="card-sub">Running as a standalone native ${window.veloforgeMobile.platform === 'ios' ? 'iOS' : 'Android'} app with direct Bluetooth hardware access.</div>
            </div>
          </div>
        </div>
        ` : ''}

        <!-- Standalone Mobile/Tablet App Status (TWA / Browser PWA) -->
        ${!window.veloforgeDesktop?.isDesktop && !window.veloforgeMobile?.isNative && this.app._pwaInfo?.isStandalonePwa ? `
        <div class="card">
          <div class="card-header" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title">📱 VeloForge App <span class="badge" style="margin-left:6px;background:rgba(34,197,94,0.16);color:#22c55e;font-family:var(--font-mono)">v${getLatestVersion()}</span></h3>
              <div class="card-sub">Running in standalone app mode — updates load automatically whenever you're online.</div>
            </div>
          </div>
        </div>
        ` : ''}

        <!-- Desktop & Mobile App Install (web browsers only) -->
        ${!window.veloforgeDesktop?.isDesktop && !window.veloforgeMobile?.isNative && !this.app._pwaInfo?.isStandalonePwa ? `
        <div class="card">
          <div class="card-header" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title">🖥️ VeloForge Desktop &amp; Mobile App</h3>
              <div class="card-sub">Install VeloForge standalone on Windows (.exe) or add it to your phone/tablet home screen directly from your browser — no app store required.</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-ghost btn-sm" id="set-btn-install-mobile">
                📱 Install Browser / Mobile App
              </button>
              <button type="button" class="btn btn-ghost btn-sm" id="set-btn-android-beta">
                ▶ Android Beta (Google Play)
              </button>
              <a class="btn btn-primary btn-sm" id="set-btn-download-windows" href="${DESKTOP_CONFIG.windowsInstallerUrl}" style="text-decoration:none">
                ⬇ Windows Installer (.exe)
              </a>
            </div>
          </div>
        </div>
        ` : ''}

        <!-- What's New & Changelog -->
        <div class="card">
          <div class="card-header" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title">✨ What’s New &amp; Changelog <span class="badge" style="margin-left:6px;background:rgba(56,189,248,0.16);color:var(--accent);font-family:var(--font-mono)">v${getLatestVersion()}</span></h3>
              <div class="card-sub">Latest release (${getReleases()[0]?.date || ''}): ${esc(getReleases()[0]?.title || '')}</div>
            </div>
            <button class="btn btn-ghost btn-sm" id="set-btn-changelog">📋 View Changelog</button>
          </div>
        </div>

        <!-- Feedback & Bug Reports -->
        <div class="card">
          <div class="card-header" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title">💬 Feedback &amp; Bug Reports</h3>
              <div class="card-sub">Found a bug, sensor pairing quirk, or feature idea? Send it straight to our GitHub issue tracker — no GitHub account required.</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn btn-primary btn-sm" id="set-btn-feedback">💬 Send Feedback</button>
              <a class="btn btn-ghost btn-sm" href="${getGitHubIssuesUrl()}" target="_blank" rel="noopener">View Issues on GitHub ↗</a>
            </div>
          </div>
        </div>

        ${!isAndroid ? `
        <!-- Support VeloForge (Web & Desktop only; hidden inside Google Play Android app) -->
        <div class="card">
          <div class="card-header" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title">☕ Support VeloForge</h3>
              <div class="card-sub">VeloForge is 100% free with no subscriptions or ads. Supporting unlocks 50 daily AI Coach actions (30 days per coffee or ongoing with membership).</div>
            </div>
            <a class="btn btn-coffee btn-sm" href="${AI_COACH_CONFIG.supporterUrl}" target="_blank" rel="noopener">
              ☕ Buy Me a Coffee
            </a>
          </div>
        </div>
        ` : ''}

        <!-- Privacy & Legal -->
        <div class="card">
          <div class="card-header" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title">🔒 Privacy Policy</h3>
              <div class="card-sub">Learn how VeloForge handles local IndexedDB storage, optional Firebase Cloud Sync, Strava, and Intervals.icu OAuth tokens.</div>
            </div>
            <a class="btn btn-ghost btn-sm" href="privacy.html" target="_blank" rel="noopener">View Privacy Policy ↗</a>
          </div>
        </div>
      </div>
    `;

    this.container.querySelector('#set-btn-cloud-signin')?.addEventListener('click', () => {
      this.app.openAuthModal('signin');
    });
    this.container.querySelector('#set-btn-cloud-signup')?.addEventListener('click', () => {
      this.app.openAuthModal('signup');
    });
    this.container.querySelector('#set-btn-cloud-sync')?.addEventListener('click', async () => {
      await this.app.syncWithCloud({ silent: false });
    });
    this.container.querySelector('#set-btn-cloud-signout')?.addEventListener('click', async () => {
      await this.app.signOutCloud();
    });
    this.container.querySelector('#set-btn-cloud-delete')?.addEventListener('click', () => {
      this.app.openDeleteAccountModal();
    });
    this.container.querySelector('#set-btn-link-bmc')?.addEventListener('click', () => {
      this.app.openLinkSupporterModal();
    });

    this.container.querySelector('#set-btn-save').addEventListener('click', async () => {
      const next = {
        firstName: (this.container.querySelector('#set-first-name')?.value || '').trim(),
        ftp: Math.max(50, Number(this.container.querySelector('#set-ftp').value) || 250),
        weightKg: Math.max(35, Number(this.container.querySelector('#set-weight').value) || 75),
        maxHr: Math.max(120, Number(this.container.querySelector('#set-maxhr').value) || 190),
        restingHr: Math.max(30, Number(this.container.querySelector('#set-resthr').value) || 55),
        wheelCircumferenceMm: Math.max(1500, Number(this.container.querySelector('#set-wheel').value) || 2105),
        powerSmoothingSec: Number(this.container.querySelector('#set-smooth').value) || 3,
        units: this.container.querySelector('#set-units').value,
        speedSource: this.container.querySelector('#set-speed-source').value,
        planSource: this.container.querySelector('#set-plan-source').value,
        stravaAutoUpload: this.container.querySelector('#set-strava-auto').checked,
        stravaIncludeGps: this.container.querySelector('#set-strava-gps').checked,
        intervalsAutoSync: this.container.querySelector('#set-intervals-autosync').checked,
        intervalsShowTodayBanner: this.container.querySelector('#set-intervals-today').checked,
        intervalsAutoUpload: this.container.querySelector('#set-intervals-autoupload').checked,
        intervalsIncludeGps: this.container.querySelector('#set-intervals-gps').checked,
        intervalsSyncFtp: this.container.querySelector('#set-intervals-ftp').checked,
        audioCues: this.container.querySelector('#set-audio').checked,
        wakeLock: this.container.querySelector('#set-wakelock').checked,
        autoRideFocus: this.container.querySelector('#set-auto-focus').checked,
        autoPause: this.container.querySelector('#set-auto-pause').checked,
        powerMatch: this.container.querySelector('#set-power-match').checked,
      };
      await this.app.updateSettings(next);
      this.render();
    });

    const stravaConnectBtn = this.container.querySelector('#set-btn-strava-connect');
    if (stravaConnectBtn) {
      stravaConnectBtn.addEventListener('click', async () => {
        const origText = stravaConnectBtn.textContent;
        if (window.veloforgeDesktop?.startExternalOAuth || window.veloforgeMobile?.startExternalOAuth) {
          stravaConnectBtn.disabled = true;
          stravaConnectBtn.textContent = 'Continue in your browser…';
        }
        try {
          const res = await this.app.strava.beginOAuth();
          if (res?.handled) {
            if (res.connected) {
              this.app.toast(`Connected to Strava as ${this.app.strava.athleteDisplayName}! Rides can now auto-upload on Save.`, 'success');
              this.render();
              return;
            } else if (res.cancelled) {
              this.app.toast('Strava authorization cancelled.', 'info');
            } else if (res.error) {
              this.app.toast(`Strava login failed: ${res.error}`, 'error');
            }
          }
        } catch (err) {
          this.app.toast(err.message, 'error');
        } finally {
          stravaConnectBtn.disabled = false;
          stravaConnectBtn.textContent = origText;
        }
      });
    }

    const stravaDisconnectBtn = this.container.querySelector('#set-btn-strava-disconnect');
    if (stravaDisconnectBtn) {
      stravaDisconnectBtn.addEventListener('click', async () => {
        await this.app.disconnectStrava();
        this.render();
      });
    }

    const stravaAutoChk = this.container.querySelector('#set-strava-auto');
    if (stravaAutoChk) {
      stravaAutoChk.addEventListener('change', async () => {
        await this.app.updateSettings({ stravaAutoUpload: stravaAutoChk.checked });
      });
    }

    const stravaGpsChk = this.container.querySelector('#set-strava-gps');
    if (stravaGpsChk) {
      stravaGpsChk.addEventListener('change', async () => {
        await this.app.updateSettings({ stravaIncludeGps: stravaGpsChk.checked });
      });
    }

    const intervalsConnectBtn = this.container.querySelector('#set-btn-intervals-connect');
    intervalsConnectBtn?.addEventListener('click', async () => {
      const origText = intervalsConnectBtn.textContent;
      if (window.veloforgeDesktop?.startExternalOAuth || window.veloforgeMobile?.startExternalOAuth) {
        intervalsConnectBtn.disabled = true;
        intervalsConnectBtn.textContent = 'Continue in your browser…';
      }
      try {
        const res = await this.app.intervals.beginOAuth();
        if (res?.handled) {
          if (res.connected) {
            this.app.toast(`Connected to Intervals.icu as ${this.app.intervals.athleteDisplayName}! Syncing your 7-day plan…`, 'success');
            this.render();
            this.app.syncIntervalsPlan({ silent: false }).catch(() => {});
            return;
          } else if (res.cancelled) {
            this.app.toast('Intervals.icu authorization cancelled.', 'info');
          } else if (res.error) {
            this.app.toast(`Intervals.icu login failed: ${res.error}`, 'error');
          }
        }
      } catch (err) {
        this.app.toast(err.message, 'error');
      } finally {
        intervalsConnectBtn.disabled = false;
        intervalsConnectBtn.textContent = origText;
      }
    });

    this.container.querySelector('#set-btn-intervals-sync')?.addEventListener('click', async () => {
      await this.app.syncIntervalsPlan({ silent: false }).catch(() => {});
    });

    this.container.querySelector('#set-btn-intervals-disconnect')?.addEventListener('click', () => {
      this.app.disconnectIntervals();
    });

    this.container.querySelector('#set-intervals-autosync')?.addEventListener('change', async (ev) => {
      await this.app.updateSettings({ intervalsAutoSync: ev.target.checked });
    });

    this.container.querySelector('#set-intervals-today')?.addEventListener('change', async (ev) => {
      await this.app.updateSettings({ intervalsShowTodayBanner: ev.target.checked });
    });

    this.container.querySelector('#set-intervals-autoupload')?.addEventListener('change', async (ev) => {
      await this.app.updateSettings({ intervalsAutoUpload: ev.target.checked });
    });

    this.container.querySelector('#set-intervals-gps')?.addEventListener('change', async (ev) => {
      await this.app.updateSettings({ intervalsIncludeGps: ev.target.checked });
    });

    this.container.querySelector('#set-intervals-ftp')?.addEventListener('change', async (ev) => {
      await this.app.updateSettings({ intervalsSyncFtp: ev.target.checked });
      if (ev.target.checked && this.app.intervals.isConnected) {
        await this.app.syncIntervalsPlan({ silent: true }).catch(() => {});
      }
    });

    this.container.querySelector('#set-btn-install-mobile')?.addEventListener('click', () => {
      this.app.triggerPwaInstall();
    });

    this.container.querySelector('#set-btn-android-beta')?.addEventListener('click', () => {
      this.app.openAndroidBetaModal();
    });

    this.container.querySelectorAll('#set-btn-download-windows, #set-btn-download-desktop-update').forEach((link) => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        this.app.openWindowsDownloadModal();
      });
    });

    this.container.querySelector('#set-btn-changelog')?.addEventListener('click', () => {
      this.app.openChangelogModal();
    });

    this.container.querySelector('#set-btn-feedback')?.addEventListener('click', () => {
      this.app.openFeedbackModal();
    });

    this.container.querySelector('#set-btn-export').addEventListener('click', async () => {
      const backup = await db.exportBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const filename = `veloforge-backup-${new Date().toISOString().slice(0, 10)}.json`;
      await downloadBlob(blob, filename);
      this.app.toast('Exported full JSON backup.', 'success');
    });

    const importFile = this.container.querySelector('#set-file-import');
    this.container.querySelector('#set-btn-import').addEventListener('click', () => importFile.click());
    importFile.addEventListener('change', async () => {
      const file = importFile.files?.[0];
      if (!file) return;
      try {
        const json = JSON.parse(await file.text());
        await db.importBackup(json);
        await this.app.reloadAllFromDb();
        this.app.toast('Backup restored successfully!', 'success');
        this.render();
      } catch (err) {
        this.app.toast(`Restore failed: ${err.message}`, 'error');
      } finally {
        importFile.value = '';
      }
    });
  }
}

function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
