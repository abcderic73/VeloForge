// ============================================================================
// Home Landing View — Personalized Greeting, Ride Mode Cards & Sensor Strip
// ============================================================================

import { formatDuration } from '../utils/metrics.js';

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

    this.container.innerHTML = `
      <div class="home-layout">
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

    this.container.querySelector('#home-btn-edit-name')?.addEventListener('click', () => {
      this.app.openEditNameModal();
    });

    this.container.querySelector('#home-btn-sensors')?.addEventListener('click', () => {
      this.app.navigate('sensors');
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
