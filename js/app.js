// ============================================================================
// VeloForge Main Application Controller
// ============================================================================

import { BUILTIN_WORKOUTS, DEFAULT_SETTINGS } from './config.js';
import { BUILTIN_ROUTES } from './routes/gpxParser.js';
import { RouteEngine } from './routes/routeEngine.js';
import { db } from './storage/db.js';
import { DeviceManager } from './ble/deviceManager.js';
import { WorkoutEngine } from './workouts/engine.js';
import {
  computeNormalizedPower,
  computeIF,
  computeTSS,
  formatDuration,
  formatElevation,
} from './utils/metrics.js';
import { audioCues } from './utils/audio.js';
import { wakeLock } from './utils/wakelock.js';
import { downloadFit } from './export/fit.js';
import { downloadTcx } from './export/tcx.js';
import { StravaClient } from './integrations/strava.js';

import { RideView } from './ui/rideView.js';
import { WorkoutsView } from './ui/workoutsView.js';
import { RoutesView } from './ui/routesView.js';
import { BuilderView } from './ui/builderView.js';
import { HistoryView } from './ui/historyView.js';
import { SensorsView } from './ui/sensorsView.js';
import { SettingsView } from './ui/settingsView.js';

const VIEW_TITLES = {
  ride: 'Ride Dashboard',
  workouts: 'Workout Library',
  routes: 'Route Simulation (GPX)',
  builder: 'Workout Builder',
  history: 'Ride History',
  sensors: 'Sensors & Simulator',
  settings: 'Settings & Zones',
};

function createEmptyRide() {
  return {
    active: false,
    paused: false,
    startedAt: null,
    elapsedSec: 0,
    distanceMeters: 0,
    elevationM: 0,
    elevationGainM: 0,
    hasElevation: false,
    samples: [],        // 1Hz samples: { t, p, hr, cad, spd, d, tgt, ele?, grd? }
    powerSamples: [],   // raw power array for NP
    sumPower: 0,
    maxPower: 0,
    sumHr: 0,
    hrCount: 0,
    maxHr: 0,
    sumCad: 0,
    cadCount: 0,
    kj: 0,
    avgPower: 0,
    avgHr: 0,
    avgCadence: 0,
    avgSpeedKmh: 0,
    np: 0,
    ifactor: 0,
    tss: 0,
  };
}

class VeloForgeApp {
  constructor() {
    this.currentView = 'ride';
    this.settings = { ...DEFAULT_SETTINGS };
    this.customWorkouts = [];
    this.customRoutes = [];
    this.rides = [];
    this.ride = createEmptyRide();
    this.lastRouteSpeedKmh = null;
    this.strava = new StravaClient();

    // Rolling 3-minute live buffer (even before hitting Start Ride)
    this.rollingBuffer = [];
    this._recentPower = [];
    this._tickTimer = null;
    this._deferredInstallPrompt = null;

    this.devices = new DeviceManager({
      getSettings: () => this.settings,
      onTelemetry: (tel) => this._onTelemetry(tel),
      onStatusChange: (st) => this._onDeviceStatusChange(st),
      onToast: (msg, type) => this.toast(msg, type),
    });

    this.workoutEngine = new WorkoutEngine({
      getFtp: () => this.settings.ftp || 250,
      onTargetChange: ({ freeRide, targetWatts }) => {
        if (freeRide) {
          this.devices.setSimGrade(0);
        } else if (targetWatts != null) {
          this.devices.setTargetPower(targetWatts);
        }
      },
      onComplete: () => {
        this.toast('Workout complete! Great job — click Finish & Save when ready.', 'success');
      },
    });

    this.routeEngine = new RouteEngine({
      getSettings: () => this.settings,
      onGradeChange: (trainerGradePct) => {
        if (!this.devices.passiveMode) {
          this.devices.setSimGrade(trainerGradePct);
        }
      },
      onComplete: () => {
        this.toast('Route complete! Awesome ride — click Finish & Save when ready.', 'success');
      },
    });

    this.views = {
      ride: new RideView(document.getElementById('view-ride'), this),
      workouts: new WorkoutsView(document.getElementById('view-workouts'), this),
      routes: new RoutesView(document.getElementById('view-routes'), this),
      builder: new BuilderView(document.getElementById('view-builder'), this),
      history: new HistoryView(document.getElementById('view-history'), this),
      sensors: new SensorsView(document.getElementById('view-sensors'), this),
      settings: new SettingsView(document.getElementById('view-settings'), this),
    };
  }

  async init() {
    await this.reloadAllFromDb();

    // Set sensible initial ERG target (~60% FTP)
    this.devices.targetPower = Math.round((this.settings.ftp || 250) * 0.6);

    this._bindGlobalUI();
    this._initPwa();
    this.views.ride.mount();
    this._updateChrome();

    // Complete Strava OAuth login if returning from Strava authorization
    const stravaCb = await this.strava.handleOAuthCallback();
    if (stravaCb.handled) {
      this.navigate('settings');
      if (stravaCb.connected) {
        this.toast(`Connected to Strava as ${this.strava.athleteDisplayName}! Rides can now auto-upload on Save.`, 'success');
      } else if (stravaCb.cancelled) {
        this.toast('Strava authorization cancelled.', 'info');
      } else if (stravaCb.error) {
        this.toast(`Strava login failed: ${stravaCb.error}`, 'error');
      }
    } else {
      this.navigate('ride');
    }

    // 1Hz heartbeat loop for ride recording, workout engine, and rolling chart
    this._tickTimer = setInterval(() => this._onSecondTick(), 1000);
  }

  async reloadAllFromDb() {
    try {
      const [settings, workouts, rides, routes] = await Promise.all([
        db.getSettings(),
        db.getWorkouts(),
        db.getRides(),
        db.getRoutes(),
      ]);
      this.settings = settings;
      this.customWorkouts = workouts;
      this.rides = rides;
      this.customRoutes = routes;
      audioCues.setEnabled(this.settings.audioCues);
      this.applyTheme(this.settings.theme || localStorage.getItem('veloforge_theme') || 'dark');
      await this.devices.setPassiveMode(Boolean(this.settings.passiveDualRecord));
      this.routeEngine.setGearboxPreset(this.settings.virtualGearPreset || 'zwift-24');
      this.routeEngine.setTrainerDifficulty(this.settings.trainerDifficultyPct ?? 50);
    } catch (err) {
      console.error('IndexedDB load error:', err);
      this.toast('Local storage error — running with default settings.', 'error');
    }
  }

  _bindGlobalUI() {
    // Sidebar navigation
    document.querySelectorAll('.nav-btn[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => this.navigate(btn.dataset.view));
    });

    // Topbar sensor pills jump to sensors view
    document.querySelectorAll('[data-goto="sensors"]').forEach((el) => {
      el.addEventListener('click', () => this.navigate('sensors'));
    });

    // Quick simulator buttons
    const toggleSim = () => {
      this.devices.toggleSimulator();
      if (this.currentView === 'sensors') this.views.sensors.render();
      if (this.currentView === 'ride') this.views.ride.render();
    };
    document.getElementById('btn-quick-sim').addEventListener('click', toggleSim);
    document.getElementById('sidebar-sim-pill').addEventListener('click', toggleSim);

    // Light / Dark theme toggle
    document.getElementById('btn-theme-toggle').addEventListener('click', () => this.toggleTheme());

    // Modal close
    document.getElementById('modal-close').addEventListener('click', () => this.closeModal());
    document.getElementById('modal-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'modal-backdrop') this.closeModal();
    });

    // Helpful keyboard shortcuts on Ride view
    window.addEventListener('keydown', (e) => {
      if (this.currentView !== 'ride') return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (!this.ride.active || this.ride.paused) this.startOrResumeRide();
        else this.pauseRide();
      } else if (this.routeEngine.hasRoute && (e.key === ']' || e.key === 'e' || e.key === 'E' || e.key === '+' || e.key === '=')) {
        e.preventDefault();
        this.shiftGear(1);
      } else if (this.routeEngine.hasRoute && (e.key === '[' || e.key === 'q' || e.key === 'Q' || e.key === '-')) {
        e.preventDefault();
        this.shiftGear(-1);
      } else if (this.routeEngine.hasRoute && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        this.toggleFrontRing();
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        if (this.routeEngine.hasRoute) this.shiftGear(1);
        else if (this.workoutEngine.hasWorkout) this.adjustWorkoutBias(2);
        else this.adjustTrainerControl(1);
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        if (this.routeEngine.hasRoute) this.shiftGear(-1);
        else if (this.workoutEngine.hasWorkout) this.adjustWorkoutBias(-2);
        else this.adjustTrainerControl(-1);
      } else if (e.code === 'ArrowRight' && this.workoutEngine.hasWorkout) {
        e.preventDefault();
        this.skipInterval(1);
      }
    });

    // Re-render charts on window resize
    window.addEventListener('resize', () => {
      if (this.currentView === 'ride') this.views.ride.render();
      else if (this.currentView === 'history') this.views.history.render();
    });
  }

  _initPwa() {
    // Register offline Service Worker (works on https:// GitHub Pages and http://localhost)
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).catch((err) => {
        console.warn('[PWA] Service Worker registration skipped:', err);
      });
    }

    const installBtn = document.getElementById('btn-install-pwa');
    if (!installBtn) return;

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this._deferredInstallPrompt = e;
      installBtn.classList.remove('hidden');
    });

    installBtn.addEventListener('click', async () => {
      if (!this._deferredInstallPrompt) return;
      this._deferredInstallPrompt.prompt();
      const { outcome } = await this._deferredInstallPrompt.userChoice;
      this._deferredInstallPrompt = null;
      installBtn.classList.add('hidden');
      if (outcome === 'accepted') {
        this.toast('VeloForge installed! You can launch it directly from your Desktop or Start Menu.', 'success');
      }
    });

    window.addEventListener('appinstalled', () => {
      this._deferredInstallPrompt = null;
      installBtn.classList.add('hidden');
    });
  }

  navigate(viewName) {
    if (!this.views[viewName]) return;
    this.currentView = viewName;

    document.querySelectorAll('.nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === viewName);
    });
    document.querySelectorAll('.view').forEach((v) => {
      v.classList.toggle('active', v.id === `view-${viewName}`);
    });
    document.getElementById('view-title').textContent = VIEW_TITLES[viewName] || 'VeloForge';

    if (viewName === 'ride') this.views.ride.render();
    else this.views[viewName].render();
  }

  // ---- Telemetry & 1Hz Recording Loop ----
  _onTelemetry(tel) {
    this._recentPower.push({ t: Date.now(), p: tel.power || 0 });
    const cutoff = Date.now() - 11000;
    while (this._recentPower.length > 0 && this._recentPower[0].t < cutoff) {
      this._recentPower.shift();
    }

    if (this.currentView === 'ride') {
      this.views.ride.render();
    } else if (this.currentView === 'sensors') {
      // Avoid full DOM re-render on every packet; update live values smoothly via tick
    }
  }

  getSmoothedPower() {
    const winMs = (this.settings.powerSmoothingSec || 3) * 1000;
    if (winMs <= 1000 || this._recentPower.length === 0) {
      return Math.round(this.devices.telemetry.power || 0);
    }
    const cutoff = Date.now() - winMs;
    let sum = 0;
    let count = 0;
    for (let i = this._recentPower.length - 1; i >= 0; i--) {
      if (this._recentPower[i].t < cutoff) break;
      sum += this._recentPower[i].p;
      count++;
    }
    return count > 0 ? Math.round(sum / count) : Math.round(this.devices.telemetry.power || 0);
  }

  _onSecondTick() {
    const tel = this.devices.telemetry;
    const status = this.devices.getStatus();

    // Update rolling 3-min buffer whenever any sensor or simulator is active
    if (status.hasAnySource || this.ride.active) {
      this.rollingBuffer.push({
        p: tel.power || 0,
        hr: tel.hr || 0,
        cad: tel.cadence || 0,
      });
      if (this.rollingBuffer.length > 200) {
        this.rollingBuffer.shift();
      }
    }

    // Active ride recording
    if (this.ride.active && !this.ride.paused) {
      this.ride.elapsedSec += 1;

      let wState = null;
      let rState = null;
      const p = Math.max(0, Math.round(tel.power || 0));
      const hr = Math.max(0, Math.round(tel.hr || 0));
      const cad = Math.max(0, Math.round(tel.cadence || 0));
      let spd = Math.max(0, tel.speedKmh || 0);

      if (this.workoutEngine.hasWorkout) {
        wState = this.workoutEngine.tickSecond();
      } else if (this.routeEngine.hasRoute) {
        const res = this.routeEngine.tickSecond(p);
        if (res) {
          spd = res.speedKmh;
          rState = res.state;
          this.lastRouteSpeedKmh = spd;
        }
      }

      const stepMeters = spd / 3.6;
      this.ride.distanceMeters += stepMeters;
      if (rState) {
        this.ride.elevationM = rState.elevationM;
        this.ride.elevationGainM = this.routeEngine.elevationGainM;
        this.ride.hasElevation = true;
      } else if (this.devices.mode === 'sim') {
        const gradePct = this.devices.gradePct || 0;
        const deltaEle = stepMeters * Math.sin(Math.atan(gradePct / 100));
        this.ride.elevationM += deltaEle;
        if (deltaEle > 0) {
          this.ride.elevationGainM += deltaEle;
        }
        if (Math.abs(gradePct) > 0 && stepMeters > 0) {
          this.ride.hasElevation = true;
        }
      }
      this.ride.powerSamples.push(p);
      this.ride.sumPower += p;
      if (p > this.ride.maxPower) this.ride.maxPower = p;
      this.ride.kj += p / 1000;

      if (hr > 0) {
        this.ride.sumHr += hr;
        this.ride.hrCount += 1;
        if (hr > this.ride.maxHr) this.ride.maxHr = hr;
      }
      if (cad > 0) {
        this.ride.sumCad += cad;
        this.ride.cadCount += 1;
      }

      const n = this.ride.elapsedSec;
      this.ride.avgPower = this.ride.sumPower / n;
      this.ride.avgHr = this.ride.hrCount > 0 ? this.ride.sumHr / this.ride.hrCount : 0;
      this.ride.avgCadence = this.ride.cadCount > 0 ? this.ride.sumCad / this.ride.cadCount : 0;
      this.ride.avgSpeedKmh = n > 0 ? (this.ride.distanceMeters / n) * 3.6 : 0;
      this.ride.np = computeNormalizedPower(this.ride.powerSamples);
      this.ride.ifactor = computeIF(this.ride.np, this.settings.ftp);
      this.ride.tss = computeTSS(n, this.ride.np, this.settings.ftp);

      const sample = {
        t: n,
        p,
        hr,
        cad,
        spd: Number(spd.toFixed(1)),
        d: Number(this.ride.distanceMeters.toFixed(1)),
        tgt: wState?.targetWatts || (this.devices.mode === 'erg' && !rState ? this.devices.targetPower : 0),
      };
      if (rState) {
        sample.lat = Number(rState.lat.toFixed(6));
        sample.lon = Number(rState.lon.toFixed(6));
        sample.ele = rState.elevationM;
        sample.grd = rState.roadGradePct;
      } else if (this.devices.mode === 'sim' || this.ride.hasElevation) {
        sample.ele = Number(this.ride.elevationM.toFixed(1));
        sample.grd = this.devices.mode === 'sim' ? Number((this.devices.gradePct || 0).toFixed(1)) : 0;
      }
      this.ride.samples.push(sample);

      this._updateRecordingBadge();
    }

    if (this.currentView === 'ride') {
      this.views.ride.render();
    } else if (this.currentView === 'sensors') {
      this.views.sensors.updateLive();
    }
  }

  // ---- Ride Controls ----
  startOrResumeRide() {
    if (!this.devices.getStatus().hasAnySource) {
      this.toast('No sensors connected — pair your trainer/sensors in Sensors, or click Simulator to test.', 'info');
    }

    if (!this.ride.active) {
      this.ride = createEmptyRide();
      this.ride.active = true;
      this.ride.paused = false;
      this.ride.startedAt = Date.now();
      this.lastRouteSpeedKmh = null;
      if (this.routeEngine.hasRoute) {
        this.devices.mode = 'sim';
        this.routeEngine.dispatchEffectiveGrade(true);
      } else if (this.workoutEngine.hasWorkout) {
        this.workoutEngine.ergEnabled = this.devices.mode === 'erg';
        this.workoutEngine.dispatchCurrentTarget(true);
      } else if (this.devices.mode === 'erg') {
        this.devices.setTargetPower(this.devices.targetPower);
      } else if (this.devices.mode === 'resistance') {
        this.devices.setResistancePct(this.devices.resistancePct);
      } else if (this.devices.mode === 'sim') {
        this.devices.setSimGrade(this.devices.gradePct);
      }
      this.toast('Ride started!', 'success');
    } else if (this.ride.paused) {
      this.ride.paused = false;
      if (this.routeEngine.hasRoute) {
        this.routeEngine.dispatchEffectiveGrade(true);
      } else if (this.workoutEngine.hasWorkout && this.devices.mode === 'erg') {
        this.workoutEngine.dispatchCurrentTarget(true);
      }
      this.toast('Ride resumed.', 'info');
    }

    if (this.settings.wakeLock) {
      wakeLock.acquire();
    }

    this._updateRecordingBadge();
    this.views.ride.render();
  }

  pauseRide() {
    if (!this.ride.active) return;
    this.ride.paused = true;
    this._updateRecordingBadge();
    this.views.ride.render();
  }

  promptFinishRide() {
    this.ride.paused = true;
    this._updateRecordingBadge();
    this.views.ride.render();

    const defaultTitle = this.routeEngine.hasRoute
      ? this.routeEngine.route.name
      : this.workoutEngine.hasWorkout
        ? this.workoutEngine.workout.name
        : `Indoor Free Ride`;

    const elevGain = Math.round(this.routeEngine.hasRoute ? this.routeEngine.elevationGainM : this.ride.elevationGainM);
    const units = this.settings.units || 'metric';
    const stravaConnected = this.strava.isConnected;
    const stravaAuto = this.settings.stravaAutoUpload !== false;

    this.openModal({
      title: 'Finish & Save Ride',
      bodyHtml: `
        <div class="field" style="margin-bottom:14px">
          <label for="modal-ride-title">Ride Title</label>
          <input class="input" id="modal-ride-title" value="${defaultTitle.replace(/"/g, '&quot;')}" />
        </div>
        <div class="metrics-strip" style="grid-template-columns:repeat(${elevGain > 0 ? 4 : 3},1fr)">
          <div class="mini-stat"><div class="mini-stat-label">Duration</div><div class="mini-stat-value">${formatDuration(this.ride.elapsedSec)}</div></div>
          <div class="mini-stat"><div class="mini-stat-label">Avg / NP</div><div class="mini-stat-value">${Math.round(this.ride.avgPower)} / ${Math.round(this.ride.np)}W</div></div>
          <div class="mini-stat"><div class="mini-stat-label">TSS</div><div class="mini-stat-value">${Math.round(this.ride.tss)}</div></div>
          ${elevGain > 0 ? `<div class="mini-stat"><div class="mini-stat-label">Climbed</div><div class="mini-stat-value">+${formatElevation(elevGain, units)}</div></div>` : ''}
        </div>
        ${stravaConnected ? `
          <label style="display:flex;align-items:center;gap:8px;margin-top:14px;padding:10px 12px;border-radius:8px;background:rgba(252,76,2,0.09);border:1px solid rgba(252,76,2,0.3);font-size:13px;font-weight:600;cursor:pointer">
            <input type="checkbox" id="modal-strava-upload" ${stravaAuto ? 'checked' : ''} style="accent-color:#FC4C02" />
            <span>Upload to Strava (${this.strava.athleteDisplayName.replace(/</g, '&lt;')})</span>
          </label>
        ` : ''}
        <p style="font-size:12px;color:var(--text-2);margin-top:12px">
          Saving stores this ride in your local Ride History where you can review zones and export <code>.fit</code> or <code>.tcx</code> files.
        </p>
      `,
      footerButtons: [
        {
          label: 'Resume Riding',
          className: 'btn btn-ghost',
          onClick: () => {
            this.closeModal();
            this.startOrResumeRide();
          },
        },
        {
          label: 'Discard',
          className: 'btn btn-danger',
          onClick: () => {
            this.closeModal();
            this._resetRideState();
            this.toast('Ride discarded.', 'info');
          },
        },
        {
          label: '💾 Save Ride',
          className: 'btn btn-success',
          onClick: async () => {
            const title = document.getElementById('modal-ride-title')?.value?.trim() || defaultTitle;
            const uploadToStrava = Boolean(document.getElementById('modal-strava-upload')?.checked);
            await this._saveCurrentRide(title, { uploadToStrava });
            this.closeModal();
          },
        },
      ],
    });
  }

  async _saveCurrentRide(title, { uploadToStrava = false } = {}) {
    const r = this.ride;
    const saved = {
      id: `ride-${Date.now()}`,
      title,
      startedAt: r.startedAt || Date.now(),
      durationSec: Math.max(1, r.elapsedSec),
      distanceMeters: Number(r.distanceMeters.toFixed(1)),
      avgPower: Math.round(r.avgPower),
      maxPower: Math.round(r.maxPower),
      np: Math.round(r.np),
      ifactor: Number(r.ifactor.toFixed(2)),
      tss: Math.round(r.tss),
      kj: Math.round(r.kj),
      avgHr: Math.round(r.avgHr),
      maxHr: Math.round(r.maxHr),
      avgCadence: Math.round(r.avgCadence),
      avgSpeedKmh: Number(r.avgSpeedKmh.toFixed(1)),
      ftpUsed: this.settings.ftp,
      workoutId: this.workoutEngine.workout?.id || null,
      routeId: this.routeEngine.route?.id || null,
      elevationGainM: Math.round(this.routeEngine.hasRoute ? this.routeEngine.elevationGainM : r.elevationGainM),
      samples: r.samples,
    };

    await db.saveRide(saved);
    this.rides = await db.getRides();
    this._resetRideState();
    this.views.history.selectedRideId = saved.id;
    this.navigate('history');

    if (uploadToStrava && this.strava.isConnected) {
      this.toast(`Saved "${saved.title}" — uploading to Strava…`, 'info');
      this.uploadRideToStrava(saved.id, {
        includeGps: this.settings.stravaIncludeGps !== false,
      }).catch(() => {});
    } else {
      this.toast(`Saved "${saved.title}"! Ready for .FIT or .TCX export.`, 'success');
    }
  }

  async uploadRideToStrava(rideId, { includeGps = true, onStatus = () => {} } = {}) {
    const ride = this.rides.find((r) => r.id === rideId);
    if (!ride) throw new Error('Ride not found.');
    try {
      const result = await this.strava.uploadRide(ride, { includeGps, onStatus });
      const updated = {
        ...ride,
        stravaUploadId: result.uploadId || null,
        stravaActivityId: result.activityId || null,
        stravaActivityUrl: result.activityUrl || 'https://www.strava.com/athlete/training',
        stravaUploadedAt: Date.now(),
      };
      await db.saveRide(updated);
      this.rides = await db.getRides();
      if (this.currentView === 'history') this.views.history.render();
      this.toast(
        result.duplicate
          ? `"${ride.title}" is already on Strava!`
          : `Uploaded "${ride.title}" to Strava!`,
        'success'
      );
      return result;
    } catch (err) {
      this.toast(`Strava upload failed: ${err.message}`, 'error');
      throw err;
    }
  }

  async disconnectStrava() {
    await this.strava.disconnect();
    this.toast('Disconnected from Strava.', 'info');
  }

  _resetRideState() {
    this.ride = createEmptyRide();
    this.lastRouteSpeedKmh = null;
    this.strava = new StravaClient();
    if (this.workoutEngine.hasWorkout) {
      this.workoutEngine.load(this.workoutEngine.workout);
    }
    if (this.routeEngine.hasRoute) {
      this.routeEngine.load(this.routeEngine.route, {
        gearboxPreset: this.settings.virtualGearPreset,
        trainerDifficultyPct: this.settings.trainerDifficultyPct,
      });
    }
    wakeLock.release();
    this._updateRecordingBadge();
    this.views.ride.render();
  }

  // ---- Trainer Mode & Workout Controls ----
  setTrainerMode(mode) {
    this.devices.mode = mode;
    this.workoutEngine.ergEnabled = mode === 'erg';
    if (mode === 'erg') {
      if (this.workoutEngine.hasWorkout) {
        this.workoutEngine.dispatchCurrentTarget(true);
      } else {
        this.devices.setTargetPower(this.devices.targetPower);
      }
    } else if (mode === 'resistance') {
      this.devices.setResistancePct(this.devices.resistancePct);
    } else if (mode === 'sim') {
      this.devices.setSimGrade(this.devices.gradePct);
    }
    this.views.ride.render();
  }

  adjustTrainerControl(stepMult) {
    if (this.devices.mode === 'erg') {
      const delta = stepMult === 2 ? 20 : stepMult === -2 ? -20 : stepMult * 5;
      this.devices.setTargetPower(Math.max(40, Math.min(1200, this.devices.targetPower + delta)));
    } else if (this.devices.mode === 'resistance') {
      const delta = stepMult === 2 ? 10 : stepMult === -2 ? -10 : stepMult * 2;
      this.devices.setResistancePct(this.devices.resistancePct + delta);
    } else {
      const delta = stepMult === 2 ? 2.0 : stepMult === -2 ? -2.0 : stepMult * 0.5;
      this.devices.setSimGrade(this.devices.gradePct + delta);
    }
    this.views.ride.render();
  }

  adjustWorkoutBias(deltaPct) {
    this.workoutEngine.adjustBias(deltaPct);
    this.views.ride.render();
  }

  skipInterval(dir) {
    this.workoutEngine.skipInterval(dir);
    this.views.ride.render();
  }

  // ---- Workouts & Settings Management ----
  getAllWorkouts() {
    return [...this.customWorkouts, ...BUILTIN_WORKOUTS];
  }

  async saveCustomWorkout(workout) {
    await db.saveWorkout(workout);
    this.customWorkouts = await db.getWorkouts();
  }

  async deleteCustomWorkout(id) {
    await db.deleteWorkout(id);
    this.customWorkouts = await db.getWorkouts();
    this.toast('Workout deleted.', 'info');
  }

  loadWorkoutAndGoToRide(workout) {
    if (this.ride.active) {
      this.toast('Finish or discard your active ride before loading a different workout.', 'error');
      return;
    }
    this.routeEngine.clear();
    this.workoutEngine.load(workout);
    this.devices.mode = 'erg';
    this.workoutEngine.ergEnabled = true;
    const state = this.workoutEngine.getCurrentState();
    if (state?.targetWatts) {
      this.devices.setTargetPower(state.targetWatts);
    }
    this.navigate('ride');
    this.toast(`Loaded "${workout.name}" — hit Start Ride when ready!`, 'success');
  }

  // ---- GPX Route Simulation & Virtual Shifting Management ----
  getAllRoutes() {
    return [...this.customRoutes, ...BUILTIN_ROUTES];
  }

  async saveCustomRoute(route) {
    await db.saveRoute(route);
    this.customRoutes = await db.getRoutes();
  }

  async deleteCustomRoute(id) {
    await db.deleteRoute(id);
    this.customRoutes = await db.getRoutes();
    if (this.routeEngine.route?.id === id) {
      this.routeEngine.clear();
    }
    this.toast('Route deleted.', 'info');
  }

  loadRouteAndGoToRide(route) {
    if (this.ride.active) {
      this.toast('Finish or discard your active ride before switching routes.', 'error');
      return;
    }
    this.workoutEngine.clear();
    this.routeEngine.load(route, {
      gearboxPreset: this.settings.virtualGearPreset || 'zwift-24',
      trainerDifficultyPct: this.settings.trainerDifficultyPct ?? 50,
    });
    this.devices.mode = 'sim';
    this.routeEngine.dispatchEffectiveGrade(true);
    this.navigate('ride');
    this.toast(`Loaded route "${route.name}" with ${this.routeEngine.gearbox.preset.shortName} shifting!`, 'success');
  }

  clearActiveWorkoutOrRoute() {
    if (this.ride.active) return;
    this.workoutEngine.clear();
    this.routeEngine.clear();
    this.lastRouteSpeedKmh = null;
    this.views.ride.render();
  }

  async setVirtualGearPreset(presetId) {
    this.settings.virtualGearPreset = presetId;
    await db.saveSettings(this.settings);
    this.routeEngine.setGearboxPreset(presetId);
    this.toast(`Virtual Gearbox set to ${this.routeEngine.gearbox.preset.name}`, 'info');
    if (this.currentView === 'ride') this.views.ride.render();
  }

  async setTrainerDifficulty(pct) {
    this.settings.trainerDifficultyPct = Math.max(0, Math.min(100, Math.round(pct)));
    await db.saveSettings(this.settings);
    this.routeEngine.setTrainerDifficulty(this.settings.trainerDifficultyPct);
    if (this.currentView === 'ride') this.views.ride.render();
  }

  shiftGear(direction) {
    if (!this.routeEngine.hasRoute) return;
    if (direction > 0) this.routeEngine.shiftUp();
    else this.routeEngine.shiftDown();
    if (this.currentView === 'ride') this.views.ride.render();
  }

  toggleFrontRing() {
    if (!this.routeEngine.hasRoute) return;
    this.routeEngine.toggleFrontRing();
    if (this.currentView === 'ride') this.views.ride.render();
  }

  openWorkoutInBuilder(workout) {
    this.views.builder.loadWorkout(workout);
    this.navigate('builder');
  }

  async deleteRide(id) {
    await db.deleteRide(id);
    this.rides = await db.getRides();
    this.toast('Ride deleted from history.', 'info');
  }

  async togglePassiveDualRecord(enabled) {
    const next = Boolean(enabled);
    this.settings.passiveDualRecord = next;
    await db.saveSettings(this.settings);
    await this.devices.setPassiveMode(next);
    this.toast(
      next
        ? 'Passive Dual-Record Mode ON — read-only telemetry (safe alongside Zwift).'
        : 'Passive Dual-Record Mode OFF — VeloForge can now control your trainer.',
      'info'
    );
    if (this.currentView === 'ride') this.views.ride.render();
    if (this.currentView === 'sensors') this.views.sensors.render();
  }

  applyTheme(theme = 'dark') {
    const mode = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = mode;
    try { localStorage.setItem('veloforge_theme', mode); } catch {}
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', mode === 'light' ? '#f8fafc' : '#0b0f17');
    const btn = document.getElementById('btn-theme-toggle');
    if (btn) btn.textContent = mode === 'light' ? '🌙 Dark' : '☀️ Light';
  }

  async toggleTheme() {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    this.settings.theme = next;
    this.applyTheme(next);
    await db.saveSettings(this.settings);
    // Re-render current view so Canvas charts pick up light/dark grid & trace colors immediately
    if (this.views[this.currentView]) this.views[this.currentView].render();
  }

  async updateSettings(nextSettings) {
    this.settings = { ...this.settings, ...nextSettings };
    await db.saveSettings(this.settings);
    audioCues.setEnabled(this.settings.audioCues);
    this.devices._recomputeTelemetry();
    this._updateChrome();
    this.toast('Settings saved!', 'success');
  }

  // ---- Chrome, Pills, Modal & Toasts ----
  _onDeviceStatusChange(status) {
    this._updateChrome(status);
    if (this.currentView === 'ride') this.views.ride.render();
  }

  _updateChrome(status = this.devices.getStatus()) {
    document.getElementById('sidebar-ftp-chip').textContent = `FTP: ${this.settings.ftp} W`;

    const countEl = document.getElementById('nav-sensor-count');
    countEl.textContent = status.connectedCount;
    countEl.classList.toggle('connected', status.connectedCount > 0);

    const simPill = document.getElementById('sidebar-sim-pill');
    const simDot = document.getElementById('sidebar-sim-dot');
    const simLabel = document.getElementById('sidebar-sim-label');
    const quickSim = document.getElementById('btn-quick-sim');

    simPill.classList.toggle('active', status.simulatorRunning);
    simDot.className = `dot ${status.simulatorRunning ? 'sim' : ''}`;
    simLabel.textContent = status.simulatorRunning ? 'Simulator Running' : 'Simulator Off';
    quickSim.textContent = status.simulatorRunning ? '🎮 Stop Sim' : '🎮 Simulator';

    const setPill = (id, s) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.toggle('connected', s.connected);
      el.classList.toggle('simulated', !s.connected && s.simulated);
    };
    setPill('pill-trainer', status.trainer);
    setPill('pill-hr', status.hr);
    setPill('pill-power', status.power);
    setPill('pill-csc', status.csc);
  }

  _updateRecordingBadge() {
    const badge = document.getElementById('topbar-rec-badge');
    const timeEl = document.getElementById('topbar-rec-time');
    badge.classList.toggle('hidden', !this.ride.active);
    if (this.ride.active) {
      timeEl.textContent = `${this.ride.paused ? 'PAUSED ' : ''}${formatDuration(this.ride.elapsedSec)}`;
    }
  }

  openModal({ title, bodyHtml, footerButtons = [] }) {
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').innerHTML = bodyHtml;
    const footer = document.getElementById('modal-footer');
    footer.innerHTML = '';
    for (const btnDef of footerButtons) {
      const btn = document.createElement('button');
      btn.className = btnDef.className || 'btn';
      btn.textContent = btnDef.label;
      btn.addEventListener('click', btnDef.onClick);
      footer.appendChild(btn);
    }
    document.getElementById('modal-backdrop').classList.remove('hidden');
  }

  closeModal() {
    document.getElementById('modal-backdrop').classList.add('hidden');
  }

  toast(message, type = 'info') {
    const stack = document.getElementById('toast-stack');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 3600);
  }
}

// Boot application
const app = new VeloForgeApp();
window.__veloforge = app; // handy for console debugging
app.init();

// Keep exports reachable if ever invoked externally
export { downloadFit, downloadTcx };
