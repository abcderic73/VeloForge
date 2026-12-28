// ============================================================================
// Home Landing View — Personalized Greeting, Ride Mode Cards & Sensor Strip
// ============================================================================

import {
  formatDuration,
  formatDurationLong,
  formatDistance,
  distUnit,
  summarizeWorkoutSegments,
} from '../utils/metrics.js';
import { DESKTOP_CONFIG } from '../config.js';
import { expandWorkoutBlocks } from '../workouts/parser.js';

const SENSOR_ITEMS = [
  { key: 'trainer', label: 'Trainer', title: 'Smart Trainer' },
  { key: 'hr',      label: 'HR',      title: 'Heart Rate Monitor' },
  { key: 'power',   label: 'PWR',     title: 'Power Meter' },
  { key: 'csc',     label: 'CSC',     title: 'Speed / Cadence' },
  { key: 'shifter', label: 'Click',   title: 'Zwift Click Virtual Shifter' },
  { key: 'riser',   label: 'Riser',   title: 'Standalone Grade Riser (FTMS)' },
];

function getTimeOfDayGreeting(now = new Date()) {
  const hour = now.getHours();
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  return 'Good evening';
}

export class HomeView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
  }

  render() {
    const firstName = this.app.getRiderFirstName();
    const status = this.app.devices.getStatus();
    const totalWorkouts = this.app.getAllWorkouts().length;
    const totalRoutes = this.app.getAllRoutes().length;
    const ftp = this.app.settings.ftp || 250;
    const ride = this.app.ride;
    const salutation = getTimeOfDayGreeting();

    const greetingHeading = firstName
      ? `${salutation}, <span class="home-name">${esc(firstName)}</span>!`
      : `${salutation}!`;

    const activeRideLabel = this.app.routeEngine.hasRoute
      ? this.app.routeEngine.route.name
      : this.app.workoutEngine.hasWorkout
        ? this.app.workoutEngine.workout.name
        : 'Free Ride';

    const sensorSummary = status.connectedCount > 0
      ? `${status.connectedCount} connected`
      : status.simulatorRunning
        ? 'Simulator active'
        : 'None connected';

    // Today's Planned Workout (respects user-selected planSource: auto | veloforge | intervals | off)
    const todayEntry = !ride.active ? this.app.getActiveTodaysPlannedWorkout() : null;
    const todayPlanned = todayEntry?.workout || null;
    const todayStats = todayPlanned
      ? summarizeWorkoutSegments(expandWorkoutBlocks(todayPlanned.blocks), ftp)
      : null;
    const isVfPlanToday = todayEntry?.source === 'veloforge';
    const pmcCurrent = this.app.getPmcData(30)?.current || null;

    const weekly = this.app.getWeeklySummary();
    const units = this.app.settings.units || 'metric';
    const sourceLabels = ['VeloForge'];
    if (this.app.strava.isConnected && !this.app.externalNeedsReconnect?.strava) sourceLabels.push('Strava');
    if (this.app.intervals.isConnected && !this.app.externalNeedsReconnect?.intervals) sourceLabels.push('Intervals.icu');
    const reconnectNeeded = [
      this.app.externalNeedsReconnect?.strava ? 'Strava' : null,
      this.app.externalNeedsReconnect?.intervals ? 'Intervals.icu' : null,
    ].filter(Boolean);
    const desktopUpdate = this.app.desktopUpdateInfo?.hasUpdate && !this.app._desktopUpdateDismissed
      ? this.app.desktopUpdateInfo
      : null;

    this.container.innerHTML = `
      <div class="home-layout">
        ${desktopUpdate ? `
          <div class="alert alert-info" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
            <div>
              <strong>🖥️ VeloForge Desktop v${esc(desktopUpdate.latestVersion)} Available</strong>
              <span style="margin-left:6px;opacity:0.9">A newer Windows desktop installer is out (currently running v${esc(desktopUpdate.currentVersion)}).</span>
            </div>
            <div style="display:flex;gap:8px;align-items:center">
              <a class="btn btn-primary btn-sm" id="home-btn-download-exe" href="${DESKTOP_CONFIG.windowsInstallerUrl}" style="text-decoration:none">⬇ Download .exe</a>
              <button type="button" class="btn btn-ghost btn-sm" id="home-btn-dismiss-update">Dismiss</button>
            </div>
          </div>
        ` : ''}

        ${ride.active ? `
          <div class="home-active-ride">
            <div class="home-active-ride-info">
              <span class="rec-dot"></span>
              <div>
                <div class="home-active-ride-title">
                  ${ride.paused ? 'Ride Paused' : 'Ride in Progress'} — ${esc(activeRideLabel)}
                </div>
                <div class="home-active-ride-sub mono" id="home-active-elapsed">
                  ${formatDuration(ride.elapsedSec)} elapsed
                </div>
              </div>
            </div>
            <button type="button" class="btn btn-success btn-sm" id="home-btn-resume-ride">
              Return to Ride →
            </button>
          </div>
        ` : ''}

        <header class="home-hero">
          <div class="home-greeting-row">
            <h2 class="home-greeting">${greetingHeading}</h2>
            <button
              type="button"
              class="home-name-btn"
              id="home-btn-edit-name"
              title="${firstName ? 'Change your display name' : 'Add your first name'}"
            >
              ${firstName ? '✎' : '+ Add name'}
            </button>
          </div>
          <p class="home-prompt">What would you like to do today?</p>
        </header>

        ${todayPlanned && todayStats ? `
          <section class="today-planned-banner ${isVfPlanToday ? 'source-veloforge' : ''}" aria-label="Today's planned workout">
            <div class="today-planned-main">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                ${isVfPlanToday
                  ? `<span class="vf-mark vf-mark-sm" aria-hidden="true">VF</span>
                     <span class="badge" style="background:rgba(56,189,248,0.18);color:var(--accent);font-size:11px">Today’s Adaptive Plan</span>`
                  : `<span class="intervals-mark intervals-mark-sm" aria-hidden="true">ICU</span>
                     <span class="badge" style="background:rgba(16,185,129,0.18);color:#10b981;font-size:11px">Today’s Planned Workout</span>`}
                <span style="font-size:12px;color:var(--text-2)" class="mono">
                  ${formatDurationLong(todayStats.duration)} • ${todayStats.tss} TSS • IF ${todayStats.ifactor.toFixed(2)}
                </span>
              </div>
              <h3 class="today-planned-title">${esc(todayPlanned.name)}</h3>
              ${todayEntry?.notes ? `<p class="today-planned-notes">${esc(todayEntry.notes.slice(0, 160))}${todayEntry.notes.length > 160 ? '…' : ''}</p>` : ''}
            </div>
            <div class="today-planned-actions">
              <button type="button" class="btn ${isVfPlanToday ? 'btn-primary' : 'btn-intervals'} btn-sm" id="home-btn-ride-today">⚡ Ride Today’s Workout</button>
              <button type="button" class="btn btn-ghost btn-sm" id="home-btn-view-plan">${isVfPlanToday ? 'Training Plan →' : '7-Day Plan →'}</button>
            </div>
          </section>
        ` : ''}

        <div class="home-cards-grid">
          <button type="button" class="home-action-card home-card-workouts" data-home-action="workouts">
            <div class="home-card-top">
              <span class="home-card-icon" aria-hidden="true">📊</span>
              <span class="home-card-arrow" aria-hidden="true">→</span>
            </div>
            <div class="home-card-body">
              <h3 class="home-card-title">Workouts</h3>
              <p class="home-card-desc">Structured ERG interval sessions scaled automatically to your FTP.</p>
            </div>
            <div class="home-card-meta">
              <span>${totalWorkouts} workouts</span>
              <span>•</span>
              <span class="mono">FTP ${ftp} W</span>
            </div>
          </button>

          <button type="button" class="home-action-card home-card-routes" data-home-action="routes">
            <div class="home-card-top">
              <span class="home-card-icon" aria-hidden="true">🗺️</span>
              <span class="home-card-arrow" aria-hidden="true">→</span>
            </div>
            <div class="home-card-body">
              <h3 class="home-card-title">Route Sim</h3>
              <p class="home-card-desc">Ride real-world climbs &amp; custom GPX courses with grade &amp; virtual shifting.</p>
            </div>
            <div class="home-card-meta">
              <span>${totalRoutes} routes</span>
              <span>•</span>
              <span>GPX &amp; Virtual Gears</span>
            </div>
          </button>

          <button type="button" class="home-action-card home-card-freeride" data-home-action="freeride">
            <div class="home-card-top">
              <span class="home-card-icon" aria-hidden="true">⚡</span>
              <span class="home-card-arrow" aria-hidden="true">→</span>
            </div>
            <div class="home-card-body">
              <h3 class="home-card-title">Free Ride</h3>
              <p class="home-card-desc">Jump straight on the pedals in ERG, Resistance, or Sim Grade mode.</p>
            </div>
            <div class="home-card-meta">
              <span>Open session</span>
              <span>•</span>
              <span>Instant start</span>
            </div>
          </button>
        </div>

        <section class="home-weekly-card card" aria-label="Last 7 days training summary">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span style="font-size:13px;font-weight:700;color:var(--text-0)">📈 Last 7 Days</span>
              <span class="badge" style="font-size:10.5px;background:rgba(56,189,248,0.14);color:var(--accent)">${esc(sourceLabels.join(' + '))}</span>
              ${weekly.outdoorCount > 0 ? `<span style="font-size:11.5px;color:var(--text-2)">${weekly.indoorCount} indoor • ${weekly.outdoorCount} outdoor</span>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              ${pmcCurrent ? `
                <button type="button" class="btn btn-ghost btn-sm" id="home-btn-open-plan" style="font-size:11.5px;padding:3px 9px" title="Open Adaptive Training Plan & Fitness (PMC)">
                  📅 Fitness ${pmcCurrent.ctl.toFixed(0)} • Form ${pmcCurrent.tsb > 0 ? '+' : ''}${pmcCurrent.tsb.toFixed(0)} →
                </button>
              ` : ''}
              ${reconnectNeeded.length ? `
                <button type="button" class="btn btn-ghost btn-sm" id="home-btn-reconnect-ext" style="font-size:11px;padding:3px 8px;color:#facc15" title="Reconnect to grant read permission for outdoor rides">
                  Reconnect ${esc(reconnectNeeded.join(' / '))} for outdoor rides →
                </button>
              ` : ''}
              ${(this.app.strava.isConnected || this.app.intervals.isConnected) ? `
                <button type="button" class="btn btn-ghost btn-sm" id="home-btn-refresh-weekly" style="font-size:11px;padding:3px 8px" ${this.app.externalSyncing ? 'disabled' : ''}>
                  ${this.app.externalSyncing ? 'Syncing…' : '↻ Sync'}
                </button>
              ` : ''}
            </div>
          </div>
          <div class="metrics-strip" style="grid-template-columns:repeat(4,1fr)">
            <div class="mini-stat">
              <div class="mini-stat-label">Rides</div>
              <div class="mini-stat-value">${weekly.rideCount}</div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-label">Time</div>
              <div class="mini-stat-value">${weekly.durationSec > 0 ? formatDurationLong(weekly.durationSec) : '0m'}</div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-label">Distance</div>
              <div class="mini-stat-value">${formatDistance(weekly.distanceMeters, units)} ${distUnit(units)}</div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-label">Weekly TSS</div>
              <div class="mini-stat-value">${weekly.tss}</div>
            </div>
          </div>
        </section>

        <section class="home-sensor-strip" aria-label="Sensor status">
          <div class="home-sensor-strip-head">
            <span class="home-sensor-strip-title">📡 Sensors</span>
            <span class="home-sensor-strip-count ${status.connectedCount > 0 ? 'connected' : status.simulatorRunning ? 'simulated' : ''}">
              ${esc(sensorSummary)}
            </span>
          </div>

          <div class="sensor-pills home-sensor-pills">
            ${SENSOR_ITEMS.map((item) => {
              const s = status[item.key] || { connected: false, simulated: false };
              const cls = s.connected ? 'connected' : s.simulated ? 'simulated' : '';
              return `
                <button
                  type="button"
                  class="mini-sensor-pill ${cls}"
                  data-home-sensor="${item.key}"
                  title="${esc(item.title)} — click to manage sensors"
                >
                  <span class="dot"></span>
                  <span>${esc(item.label)}</span>
                </button>
              `;
            }).join('')}
          </div>

          <button type="button" class="btn btn-ghost btn-sm home-sensor-manage" id="home-btn-sensors">
            Manage →
          </button>
        </section>
      </div>
    `;

    this.container.querySelector('[data-home-action="workouts"]')?.addEventListener('click', () => {
      this.app.navigate('workouts');
    });

    this.container.querySelector('[data-home-action="routes"]')?.addEventListener('click', () => {
      this.app.navigate('routes');
    });

    this.container.querySelector('[data-home-action="freeride"]')?.addEventListener('click', () => {
      this.app.startFreeRide();
    });

    this.container.querySelector('#home-btn-resume-ride')?.addEventListener('click', () => {
      this.app.navigate('ride');
    });

    this.container.querySelector('#home-btn-ride-today')?.addEventListener('click', () => {
      if (!todayEntry) return;
      if (todayEntry.source === 'veloforge' && todayEntry.plan && todayEntry.session) {
        this.app.startPlannedSession(todayEntry.plan, todayEntry.session.id);
      } else if (todayPlanned) {
        this.app.loadWorkoutAndGoToRide(todayPlanned);
      }
    });

    this.container.querySelector('#home-btn-view-plan')?.addEventListener('click', () => {
      this.app.navigate(isVfPlanToday ? 'plan' : 'workouts');
    });

    this.container.querySelector('#home-btn-open-plan')?.addEventListener('click', () => {
      this.app.navigate('plan');
    });

    this.container.querySelector('#home-btn-edit-name')?.addEventListener('click', () => {
      this.app.openEditNameModal();
    });

    this.container.querySelector('#home-btn-sensors')?.addEventListener('click', () => {
      this.app.navigate('sensors');
    });

    this.container.querySelector('#home-btn-refresh-weekly')?.addEventListener('click', () => {
      this.app.syncExternalActivities({ force: true, silent: false });
    });

    this.container.querySelector('#home-btn-reconnect-ext')?.addEventListener('click', () => {
      this.app.navigate('settings');
    });

    this.container.querySelector('#home-btn-download-exe')?.addEventListener('click', (e) => {
      e.preventDefault();
      this.app.openWindowsDownloadModal();
    });

    this.container.querySelector('#home-btn-dismiss-update')?.addEventListener('click', () => {
      this.app._desktopUpdateDismissed = true;
      this.render();
    });

    this.container.querySelectorAll('[data-home-sensor]').forEach((btn) => {
      btn.addEventListener('click', () => this.app.navigate('sensors'));
    });
  }

  updateLive() {
    if (!this.app.ride.active) return;
    const el = this.container.querySelector('#home-active-elapsed');
    if (el) {
      el.textContent = `${formatDuration(this.app.ride.elapsedSec)} elapsed`;
    }
  }
}

function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}
