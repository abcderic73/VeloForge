// ============================================================================
// VeloForge Main Application Controller
// ============================================================================

import {
  BUILTIN_WORKOUTS,
  CONTROLLER_ACTIONS,
  DEFAULT_CONTROLLER_BUTTON_MAP,
  DEFAULT_SETTINGS,
  DESKTOP_CONFIG,
} from './config.js';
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
import { IntervalsClient, formatLocalDateYmd } from './integrations/intervals.js';
import { CloudSyncClient, friendlyAuthError } from './integrations/firebaseSync.js';
import {
  getReleases,
  getLatestVersion,
  fetchReleases,
  getGitHubReleasesUrl,
  hasUnreadChangelog,
  markChangelogSeen,
} from './changelog.js';
import {
  FEEDBACK_CATEGORIES,
  getCategoryMeta,
  getGitHubIssuesUrl,
  collectDiagnostics,
  formatDiagnosticsPreview,
  submitFeedback,
} from './integrations/feedback.js';

import { HomeView } from './ui/homeView.js';
import { RideView } from './ui/rideView.js';
import { WorkoutsView } from './ui/workoutsView.js';
import { RoutesView } from './ui/routesView.js';
import { BuilderView } from './ui/builderView.js';
import { HistoryView } from './ui/historyView.js';
import { SensorsView } from './ui/sensorsView.js';
import { SettingsView } from './ui/settingsView.js';

const VIEW_TITLES = {
  home: 'Home',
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
    usedSimulator: false,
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
    this.currentView = 'home';
    this.settings = { ...DEFAULT_SETTINGS };
    this.customWorkouts = [];
    this.customRoutes = [];
    this.rides = [];
    this.ride = createEmptyRide();
    this.lastRouteSpeedKmh = null;
    this.strava = new StravaClient();
    this.intervals = new IntervalsClient();
    this.intervalsPlan = this.intervals.cachedPlan;
    this.intervalsSyncing = false;
    this.intervalsSyncError = null;
    this._lastSyncedUid = null;
    this.cloud = new CloudSyncClient({
      onAuthChange: (user) => this._onCloudAuthChange(user),
      onSyncStateChange: () => {
        this._updateAccountChrome();
        if (this.currentView === 'settings') this.views.settings.render();
      },
    });

    // Rolling 3-minute live buffer (even before hitting Start Ride)
    this.rollingBuffer = [];
    this._recentPower = [];
    this._tickTimer = null;
    this._tickWorker = null;
    this._lastTickWallMs = null;
    this._lastCheckpointSec = 0;
    this._deferredInstallPrompt = null;
    this._onModalClose = null;

    this.devices = new DeviceManager({
      getSettings: () => this.settings,
      onTelemetry: (tel) => this._onTelemetry(tel),
      onStatusChange: (st) => this._onDeviceStatusChange(st),
      onButtonAction: (ev) => this._handleControllerAction(ev),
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
      onGradeChange: (trainerGradePct, state) => {
        if (!this.devices.passiveMode) {
          this.devices.setSimGrade(trainerGradePct, {
            riserGradePct: state?.riserGradePct,
          });
        } else if (this.devices.riser.connected && state?.riserGradePct != null) {
          this.devices.riser.setGrade(state.riserGradePct);
        }
      },
      onComplete: () => {
        this.devices.levelRiser().catch(() => {});
        this.toast('Route complete! Awesome ride — click Finish & Save when ready.', 'success');
      },
    });

    this.views = {
      home: new HomeView(document.getElementById('view-home'), this),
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

    this._initDesktopBridge();
    this._bindGlobalUI();
    this._initPwa();
    this.views.ride.mount();
    this._updateChrome();

    // Relay desktop OAuth callbacks (Strava / Intervals.icu) from system browser back to VeloForge Desktop
    const relayedToDesktop = await this._handleDesktopOAuthRelay();

    // Complete Intervals.icu or Strava OAuth login if returning from authorization
    let didTriggerIntervalsSync = false;
    if (relayedToDesktop) {
      this.navigate('home');
    } else {
      const intervalsCb = await this.intervals.handleOAuthCallback();
      if (intervalsCb.handled) {
        this.navigate('settings');
        if (intervalsCb.connected) {
          this.toast(`Connected to Intervals.icu as ${this.intervals.athleteDisplayName}! Syncing your 7-day plan…`, 'success');
          didTriggerIntervalsSync = true;
          this.syncIntervalsPlan({ silent: false }).catch(() => {});
        } else if (intervalsCb.cancelled) {
          this.toast('Intervals.icu authorization cancelled.', 'info');
        } else if (intervalsCb.error) {
          this.toast(`Intervals.icu login failed: ${intervalsCb.error}`, 'error');
        }
      } else {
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
          this.navigate('home');
        }
      }
    }

    // Background-sync Intervals.icu 7-day planned workouts on app startup
    if (!didTriggerIntervalsSync && this.intervals.isConnected && this.settings.intervalsAutoSync !== false) {
      this.syncIntervalsPlan({ silent: true }).catch(() => {});
    }

    // Initialize Firebase Auth & Cloud Sync in the background (non-blocking for offline PWA startup)
    this.cloud.init();

    // Check for an interrupted ride draft to offer crash/reload recovery
    if (!relayedToDesktop) {
      await this._checkForRecoverableRide();
    }

    // 1Hz background-tab-safe heartbeat loop for ride recording, workout engine, and rolling chart
    this._startHeartbeat();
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

    // Quick simulator buttons
    const toggleSim = () => {
      this.devices.toggleSimulator();
      if (this.currentView === 'home') this.views.home.render();
      if (this.currentView === 'sensors') this.views.sensors.render();
      if (this.currentView === 'ride') this.views.ride.render();
    };
    document.getElementById('btn-quick-sim').addEventListener('click', toggleSim);
    document.getElementById('sidebar-sim-pill').addEventListener('click', toggleSim);

    // Light / Dark theme toggle
    document.getElementById('btn-theme-toggle').addEventListener('click', () => this.toggleTheme());

    // Sidebar Account / Cloud Sync button
    const accountBtn = document.getElementById('sidebar-account-btn');
    if (accountBtn) {
      accountBtn.addEventListener('click', () => {
        if (this.cloud.isSignedIn) this.navigate('settings');
        else this.openAuthModal('signin');
      });
    }

    // Sidebar Feedback button
    const feedbackBtn = document.getElementById('sidebar-feedback-btn');
    if (feedbackBtn) {
      feedbackBtn.addEventListener('click', () => this.openFeedbackModal());
    }

    // Sidebar Version / Changelog button
    const changelogBtn = document.getElementById('btn-changelog');
    if (changelogBtn) {
      changelogBtn.addEventListener('click', () => this.openChangelogModal());
    }
    this._updateVersionChrome();
    // Silently check GitHub Releases for new published highlights (ignores dev/internal commits)
    fetchReleases().then(() => {
      this._updateVersionChrome();
      if (this.currentView === 'settings') this.views.settings.render();
    }).catch(() => {});

    // Modal close
    document.getElementById('modal-close').addEventListener('click', () => this.closeModal());
    document.getElementById('modal-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'modal-backdrop') this.closeModal();
    });

    // Helpful keyboard shortcuts on Ride view
    window.addEventListener('keydown', (e) => {
      const modalOpen = !document.getElementById('modal-backdrop').classList.contains('hidden');
      if (modalOpen) {
        if (e.key === 'Escape') this.closeModal();
        return;
      }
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

    // Guard against accidental refresh/tab close during an active ride & flush autosave draft
    window.addEventListener('beforeunload', (e) => {
      if (this.ride.active && this.ride.elapsedSec >= 5) {
        this._checkpointActiveRide(true);
        e.preventDefault();
        e.returnValue = '';
      }
    });

    // Checkpoint immediately on tab hide; snap clock up-to-date on return
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        if (this.ride.active && this.ride.elapsedSec >= 5) {
          this._checkpointActiveRide(true);
        }
      } else if (document.visibilityState === 'visible') {
        if (this.ride.active && !this.ride.paused) {
          this._onSecondTick();
        }
      }
    });
  }

  /**
   * When VeloForge Desktop initiates Strava or Intervals.icu OAuth in the user's real browser,
   * the provider redirects back to https://veloforge.xyz/?state=vfdesk_<provider>_<port>_<nonce>&code=...
   * This relays the authorization code back to the local desktop listener on 127.0.0.1.
   */
  async _handleDesktopOAuthRelay() {
    if (window.veloforgeDesktop?.isDesktop) return false;
    const params = new URLSearchParams(window.location.search);
    const state = params.get('state') || '';
    const match = state.match(/^vfdesk_(strava|intervals)_(\d{4,5})_([a-f0-9]{16,128})$/i);
    if (!match) return false;

    const provider = match[1].toLowerCase();
    const providerLabel = provider === 'intervals' ? 'Intervals.icu' : 'Strava';
    const port = Number(match[2]);
    const nonce = match[3];

    if (!Number.isInteger(port) || port < 1024 || port > 65535) return false;

    const code = params.get('code') || '';
    const error = params.get('error_description') || params.get('error') || '';

    // Clean OAuth params out of the browser URL right away
    try {
      const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
      window.history.replaceState({}, document.title, cleanUrl);
    } catch {}

    const callbackUrl = `http://127.0.0.1:${port}/callback`;
    const payload = { state: nonce, code, error };

    let sentViaFetch = false;
    try {
      const res = await fetch(callbackUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      sentViaFetch = true;
    } catch {
      // Fallback for browsers/extensions that restrict localhost fetch from HTTPS
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = callbackUrl;
      form.style.display = 'none';
      for (const [k, v] of Object.entries(payload)) {
        if (!v) continue;
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = k;
        input.value = String(v);
        form.appendChild(input);
      }
      document.body.appendChild(form);
      form.submit();
      return true;
    }

    if (sentViaFetch) {
      const ok = Boolean(code && !error);
      this.openModal({
        title: ok ? `✅ ${providerLabel} Connected` : `${providerLabel} Sign-In Not Completed`,
        bodyHtml: `
          <p style="margin:0;font-size:14px;color:var(--text-1);line-height:1.55">
            ${ok
              ? `Your ${providerLabel} authorization has been sent back to <strong>VeloForge Desktop</strong>. You can close this browser tab.`
              : `Authorization was not completed (${String(error).replace(/[&<>"']/g, '')}). Return to VeloForge Desktop to try again.`}
          </p>
        `,
        footerButtons: [
          { label: 'Close Tab', className: 'btn btn-primary', onClick: () => window.close() },
        ],
      });
      if (ok) {
        setTimeout(() => window.close(), 1200);
      }
    }

    return true;
  }

  _initDesktopBridge() {
    const desktop = window.veloforgeDesktop;
    if (!desktop?.isDesktop) return;

    document.documentElement.classList.add('desktop-app');

    // Bridge Chromium Web Bluetooth requestDevice() to an in-app sensor picker modal
    if (navigator.bluetooth && typeof navigator.bluetooth.requestDevice === 'function') {
      const origRequestDevice = navigator.bluetooth.requestDevice.bind(navigator.bluetooth);
      const escHtml = (s = '') =>
        String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

      navigator.bluetooth.requestDevice = (options) => {
        desktop.notifyBluetoothScanStart?.();

        let settled = false;
        let choosing = false;
        let unsubscribe = null;
        let rejectCancel = null;

        const cancelPromise = new Promise((_resolve, reject) => {
          rejectCancel = reject;
        });

        const cleanup = (closeUi = true) => {
          if (unsubscribe) {
            try { unsubscribe(); } catch {}
            unsubscribe = null;
          }
          if (closeUi && !document.getElementById('modal-backdrop')?.classList.contains('hidden')) {
            this._onModalClose = null;
            this.closeModal();
          }
        };

        const cancelScan = () => {
          if (settled) return;
          settled = true;
          desktop.cancelBluetoothScan?.();
          cleanup(false);
          if (rejectCancel) {
            rejectCancel(new DOMException('User cancelled the Bluetooth device chooser.', 'NotFoundError'));
          }
        };

        const renderDevices = (devices = []) => {
          const listEl = document.getElementById('vf-bt-device-list');
          const statusEl = document.getElementById('vf-bt-status-text');
          if (!listEl) return;

          if (choosing) return;

          if (!devices.length) {
            if (statusEl) statusEl.textContent = 'Scanning for nearby Bluetooth sensors…';
            listEl.innerHTML = `
              <div class="bt-device-empty">
                No matching sensors found yet.<br />
                Spin your trainer pedals, wet your HR strap, or tap your Zwift Click button to wake it up.
              </div>
            `;
            return;
          }

          if (statusEl) {
            statusEl.textContent = `Found ${devices.length} Bluetooth ${devices.length === 1 ? 'device' : 'devices'} — click one to connect:`;
          }

          listEl.innerHTML = devices.map((d) => `
            <button type="button" class="bt-device-row" data-bt-id="${escHtml(d.deviceId)}">
              <div>
                <div class="bt-device-name">${escHtml(d.deviceName || 'Unnamed BLE Sensor')}</div>
                <div class="bt-device-id">${escHtml(d.deviceId)}</div>
              </div>
              <span class="bt-device-cta">Connect →</span>
            </button>
          `).join('');

          listEl.querySelectorAll('[data-bt-id]').forEach((btn) => {
            btn.addEventListener('click', () => {
              if (settled || choosing) return;
              choosing = true;
              const id = btn.getAttribute('data-bt-id') || '';
              if (statusEl) statusEl.textContent = 'Connecting to selected sensor…';
              listEl.querySelectorAll('button').forEach((b) => { b.disabled = true; });
              desktop.selectBluetoothDevice?.(id);
            });
          });
        };

        this.openModal({
          title: '📡 Connect Bluetooth Sensor',
          bodyHtml: `
            <div class="bt-picker-status">
              <span class="bt-spinner" aria-hidden="true"></span>
              <span id="vf-bt-status-text">Scanning for nearby Bluetooth sensors…</span>
            </div>
            <div class="bt-device-list" id="vf-bt-device-list">
              <div class="bt-device-empty">
                Searching for compatible BLE devices…<br />
                Make sure Bluetooth is turned on in Windows and your sensor is awake.
              </div>
            </div>
          `,
          footerButtons: [
            { label: 'Cancel', className: 'btn btn-ghost', onClick: () => this.closeModal() },
          ],
          onClose: () => cancelScan(),
        });

        unsubscribe = desktop.onBluetoothDevices?.((devices) => renderDevices(devices)) || null;

        const nativePromise = origRequestDevice(options);
        nativePromise.catch(() => {});

        return Promise.race([nativePromise, cancelPromise]).finally(() => {
          settled = true;
          cleanup(true);
        });
      };
    }
  }

  _initPwa() {
    const ua = navigator.userAgent || '';
    const isDesktopApp = Boolean(window.veloforgeDesktop?.isDesktop);
    const isStandalonePwa =
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.navigator.standalone === true;
    const isIos =
      /iPhone|iPad|iPod/i.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    const isMobileBrowser = (isIos || isAndroid) && !isDesktopApp && !isStandalonePwa;
    const isMacBrowser = /Macintosh|Mac OS X/i.test(ua) && !isIos && !isDesktopApp && !isStandalonePwa;
    const isWindowsBrowser = /Windows/i.test(ua) && !isMobileBrowser && !isDesktopApp && !isStandalonePwa;

    this._pwaInfo = { isDesktopApp, isStandalonePwa, isIos, isAndroid, isMobileBrowser, isMacBrowser, isWindowsBrowser };

    // Register offline Service Worker (works on https:// GitHub Pages and http://localhost)
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let swReloading = false;
      let lastSwCheckAt = Date.now();

      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || swReloading) return;
        if (this.ride.active) {
          this.toast('A new version of VeloForge is ready — refresh after saving your ride to update.', 'info');
          return;
        }
        swReloading = true;
        window.location.reload();
      });

      navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).then((reg) => {
        reg.update().catch(() => {});
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible' && !this.ride.active && Date.now() - lastSwCheckAt > 15 * 60 * 1000) {
            lastSwCheckAt = Date.now();
            reg.update().catch(() => {});
          }
        });
      }).catch((err) => {
        console.warn('[PWA] Service Worker registration skipped:', err);
      });
    }

    const menuWrap = document.getElementById('install-menu');
    const menuBtn = document.getElementById('btn-install-menu');
    const dropdown = document.getElementById('install-dropdown');
    const optWin = document.getElementById('install-opt-windows');
    const optBrowser = document.getElementById('install-opt-browser');
    const badgeWin = document.getElementById('install-badge-windows');
    const badgeBrowser = document.getElementById('install-badge-browser');

    if (!menuWrap || !menuBtn || !dropdown || isDesktopApp || isStandalonePwa) return;

    if (optWin) {
      optWin.href = DESKTOP_CONFIG.windowsInstallerUrl;
    }

    // Order the recommended option first depending on platform
    if (isWindowsBrowser) {
      badgeWin?.classList.remove('hidden');
    } else {
      badgeBrowser?.classList.remove('hidden');
      if (optBrowser && optWin) {
        dropdown.insertBefore(optBrowser, optWin);
      }
      if (isMacBrowser) {
        const iconEl = document.getElementById('install-opt-browser-icon');
        const labelEl = document.getElementById('install-opt-browser-label');
        const subEl = document.getElementById('install-opt-browser-sub');
        if (iconEl) iconEl.textContent = '💻';
        if (labelEl) labelEl.textContent = 'Mac / Browser App';
        if (subEl) subEl.textContent = 'Install via Chrome, Edge, or Brave on macOS';
      }
    }

    menuWrap.classList.remove('hidden');

    const closeDropdown = () => {
      dropdown.classList.add('hidden');
      menuBtn.setAttribute('aria-expanded', 'false');
    };

    const toggleDropdown = () => {
      const opening = dropdown.classList.contains('hidden');
      dropdown.classList.toggle('hidden', !opening);
      menuBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
    };

    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleDropdown();
    });

    optWin?.addEventListener('click', () => {
      closeDropdown();
    });

    optBrowser?.addEventListener('click', () => {
      closeDropdown();
      this.triggerPwaInstall();
    });

    document.addEventListener('click', (e) => {
      if (!menuWrap.contains(e.target)) closeDropdown();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !dropdown.classList.contains('hidden')) {
        closeDropdown();
      }
    });

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this._deferredInstallPrompt = e;
      const subEl = document.getElementById('install-opt-browser-sub');
      if (subEl) subEl.textContent = '1-click install directly from this browser';
      if (this.currentView === 'settings') this.views.settings.render();
    });

    window.addEventListener('appinstalled', () => {
      this._deferredInstallPrompt = null;
      closeDropdown();
      menuWrap.classList.add('hidden');
      if (this._pwaInfo) this._pwaInfo.isStandalonePwa = true;
      if (this.currentView === 'settings') this.views.settings.render();
    });
  }

  async triggerPwaInstall() {
    if (this._deferredInstallPrompt) {
      this._deferredInstallPrompt.prompt();
      const { outcome } = await this._deferredInstallPrompt.userChoice;
      this._deferredInstallPrompt = null;
      if (outcome === 'accepted') {
        document.getElementById('install-menu')?.classList.add('hidden');
        this.toast('VeloForge installed! You can launch it directly from your Home Screen or app launcher.', 'success');
      }
      return;
    }

    const isIos = Boolean(this._pwaInfo?.isIos);
    const isAndroid = Boolean(this._pwaInfo?.isAndroid);
    const isMac = Boolean(this._pwaInfo?.isMacBrowser);
    const bodyHtml = isIos
      ? `
        <div style="display:flex;flex-direction:column;gap:12px;font-size:13.5px;color:var(--text-1);line-height:1.55">
          <p style="margin:0">Install VeloForge directly from Safari — no App Store needed:</p>
          <ol style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:8px">
            <li>Tap the <strong>Share</strong> button (square with an up arrow) in Safari's toolbar.</li>
            <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
            <li>Tap <strong>Add</strong> in the top-right corner.</li>
          </ol>
          <div style="padding:10px 12px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);font-size:12px;color:var(--text-2)">
            <strong>iPhone / iPad Bluetooth tip:</strong> Apple Safari does not support Web Bluetooth yet. To connect BLE trainers and sensors on iOS/iPadOS, open <strong>veloforge.xyz</strong> in the free <strong>Bluefy</strong> browser app.
          </div>
        </div>
      `
      : isAndroid
        ? `
          <div style="display:flex;flex-direction:column;gap:12px;font-size:13.5px;color:var(--text-1);line-height:1.55">
            <p style="margin:0">Install VeloForge directly from your mobile browser — no Play Store needed:</p>
            <ol style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:8px">
              <li>Open <strong>veloforge.xyz</strong> in <strong>Chrome</strong>, <strong>Edge</strong>, or <strong>Brave</strong> (recommended for full Bluetooth trainer support).</li>
              <li>Tap the browser menu button (<strong>⋮</strong>) in the top-right corner.</li>
              <li>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>, then confirm <strong>Install</strong>.</li>
            </ol>
            <div style="padding:10px 12px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);font-size:12px;color:var(--text-2)">
              VeloForge launches fullscreen like a native app, works offline, and updates automatically.
            </div>
          </div>
        `
        : isMac
          ? `
            <div style="display:flex;flex-direction:column;gap:12px;font-size:13.5px;color:var(--text-1);line-height:1.55">
              <p style="margin:0">Install VeloForge as a standalone Mac app using <strong>Chrome</strong>, <strong>Edge</strong>, or <strong>Brave</strong> (recommended for Bluetooth trainer support — macOS Safari does not support Web Bluetooth):</p>
              <ol style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:8px">
                <li>Open <strong>veloforge.xyz</strong> in Chrome, Edge, or Brave.</li>
                <li>Click the <strong>Install VeloForge</strong> icon on the right side of the address bar (or menu <strong>⋮</strong> → <strong>Cast, save, and share</strong> → <strong>Install VeloForge</strong>).</li>
              </ol>
              <div style="padding:10px 12px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);font-size:12px;color:var(--text-2)">
                It will appear in your Applications folder and Dock just like a native Mac app and stay updated automatically.
              </div>
            </div>
          `
          : `
            <div style="display:flex;flex-direction:column;gap:12px;font-size:13.5px;color:var(--text-1);line-height:1.55">
              <p style="margin:0">Install VeloForge as a standalone app right from Chrome, Edge, or Brave:</p>
              <ol style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:8px">
                <li>Look for the <strong>Install VeloForge</strong> icon on the right side of your browser's address bar.</li>
                <li>Or open the browser menu (<strong>⋮</strong>) → <strong>Cast, save, and share</strong> (or <strong>Apps</strong>) → <strong>Install VeloForge</strong>.</li>
              </ol>
              <div style="padding:10px 12px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);font-size:12px;color:var(--text-2)">
                On Windows, you can also use the standalone <strong>Windows Desktop App (.exe)</strong> option from the Install App menu.
              </div>
            </div>
          `;

    this.openModal({
      title: isIos ? '📱 Install VeloForge on iPhone / iPad' : isAndroid ? '📱 Install VeloForge on Android' : isMac ? '💻 Install VeloForge on Mac' : '🌐 Install VeloForge Browser App',
      bodyHtml,
      footerButtons: [
        { label: 'Got It', className: 'btn btn-primary', onClick: () => this.closeModal() },
      ],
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
      this.views.ride.scheduleRender({ redrawCharts: false });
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

  _startHeartbeat() {
    if (this._tickWorker) {
      try { this._tickWorker.terminate(); } catch {}
      this._tickWorker = null;
    }
    if (this._tickTimer) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }

    // Dedicated Web Worker avoids aggressive Chromium background-tab setInterval throttling
    // when riders switch tabs to YouTube/Netflix while recording a workout.
    try {
      if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined') {
        const workerSrc = 'setInterval(function(){ postMessage(1); }, 1000);';
        const blobUrl = URL.createObjectURL(new Blob([workerSrc], { type: 'application/javascript' }));
        const worker = new Worker(blobUrl);
        let revoked = false;
        const revokeBlob = () => {
          if (revoked) return;
          revoked = true;
          try { URL.revokeObjectURL(blobUrl); } catch {}
        };
        setTimeout(revokeBlob, 5000);
        worker.onmessage = () => {
          revokeBlob();
          this._onSecondTick();
        };
        worker.onerror = () => {
          revokeBlob();
          try { worker.terminate(); } catch {}
          this._tickWorker = null;
          if (!this._tickTimer) {
            this._tickTimer = setInterval(() => this._onSecondTick(), 1000);
          }
        };
        this._tickWorker = worker;
        return;
      }
    } catch {
      // Fall back to standard window interval
    }

    this._tickTimer = setInterval(() => this._onSecondTick(), 1000);
  }

  _recordActiveSecond(tel, status) {
    this.ride.elapsedSec += 1;

    // Latch simulated flag if the Virtual Trainer Simulator is active at any point during the ride
    if (
      status.simulatorRunning ||
      tel.powerSource === 'Simulator' ||
      tel.hrSource === 'Simulator' ||
      tel.cadenceSource === 'Simulator'
    ) {
      this.ride.usedSimulator = true;
    }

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

    // Active ride recording with wall-clock drift compensation
    if (this.ride.active && !this.ride.paused) {
      const now = Date.now();
      if (!this._lastTickWallMs) {
        this._lastTickWallMs = now - 1000;
      }
      let deltaSec = Math.floor((now - this._lastTickWallMs) / 1000);
      if (deltaSec > 0) {
        if (deltaSec > 60) {
          // System likely slept/hibernated — advance 1s instead of fabricating ghost data
          deltaSec = 1;
          this._lastTickWallMs = now;
        } else {
          this._lastTickWallMs += deltaSec * 1000;
        }

        for (let step = 0; step < deltaSec; step++) {
          this._recordActiveSecond(tel, status);
        }

        this._updateRecordingBadge();

        // Periodic crash/reload recovery checkpoint every 15 seconds
        if (this.ride.elapsedSec >= 5 && this.ride.elapsedSec - this._lastCheckpointSec >= 15) {
          this._checkpointActiveRide();
        }
      }
    }

    if (this.currentView === 'ride') {
      this.views.ride.render();
    } else if (this.currentView === 'home') {
      this.views.home.updateLive();
    } else if (this.currentView === 'sensors') {
      this.views.sensors.updateLive();
    }
  }

  _buildActiveRideDraft() {
    const r = this.ride;
    const defaultTitle = this.routeEngine.hasRoute
      ? this.routeEngine.route.name
      : this.workoutEngine.hasWorkout
        ? this.workoutEngine.workout.name
        : 'Indoor Free Ride';

    // Omit powerSamples (reconstructed from samples[].p on restore) to halve draft size
    const { powerSamples: _omit, ...rideSnapshot } = r;

    const draft = {
      version: 1,
      savedAt: Date.now(),
      defaultTitle,
      ftpUsed: this.settings.ftp || 250,
      ride: rideSnapshot,
      workoutState: null,
      routeState: null,
    };

    if (this.workoutEngine.hasWorkout) {
      draft.workoutState = {
        workout: this.workoutEngine.workout,
        elapsedSec: this.workoutEngine.elapsedSec,
        biasPct: this.workoutEngine.biasPct,
        ergEnabled: this.workoutEngine.ergEnabled,
      };
    } else if (this.routeEngine.hasRoute) {
      const rt = this.routeEngine.route;
      draft.routeState = {
        routeId: rt.id,
        route: rt.builtin ? null : rt,
        distanceM: this.routeEngine.distanceM,
        elevationGainM: this.routeEngine.elevationGainM,
        currentSpeedMps: this.routeEngine.currentSpeedMps,
        trainerDifficultyPct: this.routeEngine.trainerDifficultyPct,
        loopRoute: this.routeEngine.loopRoute,
        gearboxPreset: this.routeEngine.gearbox.presetId,
        seqIndex: this.routeEngine.gearbox.seqIndex,
        frontIndex: this.routeEngine.gearbox.frontIndex,
        rearIndex: this.routeEngine.gearbox.rearIndex,
      };
    }

    return draft;
  }

  _checkpointActiveRide(force = false) {
    if (!this.ride.active || this.ride.elapsedSec < 5) return;
    if (!force && this.ride.elapsedSec - this._lastCheckpointSec < 15) return;
    this._lastCheckpointSec = this.ride.elapsedSec;
    const draft = this._buildActiveRideDraft();
    db.saveActiveRideDraft(draft).catch((err) => {
      console.warn('[Recovery] Active ride checkpoint failed:', err);
    });
  }

  async _checkForRecoverableRide() {
    if (this.ride.active) return;
    let draft = null;
    try {
      draft = await db.getActiveRideDraft();
    } catch {
      return;
    }
    if (!draft?.ride || (draft.ride.elapsedSec || 0) < 5) {
      if (draft) db.clearActiveRideDraft().catch(() => {});
      return;
    }

    const r = draft.ride;
    const title = draft.defaultTitle || 'Unfinished Ride';
    const savedWhen = draft.savedAt ? new Date(draft.savedAt).toLocaleString() : 'recently';
    const escHtml = (s = '') =>
      String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    this.openModal({
      title: '🛟 Recover Unfinished Ride',
      bodyHtml: `
        <p style="margin:0 0 12px;font-size:13.5px;color:var(--text-1);line-height:1.5">
          VeloForge found an autosaved ride (<strong>${escHtml(title)}</strong>) from <strong>${escHtml(savedWhen)}</strong> that wasn't finished.
        </p>
        <div class="metrics-strip" style="grid-template-columns:repeat(3,1fr)">
          <div class="mini-stat"><div class="mini-stat-label">Duration</div><div class="mini-stat-value">${formatDuration(r.elapsedSec)}</div></div>
          <div class="mini-stat"><div class="mini-stat-label">Avg / NP</div><div class="mini-stat-value">${Math.round(r.avgPower || 0)} / ${Math.round(r.np || 0)}W</div></div>
          <div class="mini-stat"><div class="mini-stat-label">TSS</div><div class="mini-stat-value">${Math.round(r.tss || 0)}</div></div>
        </div>
        <p style="margin:12px 0 0;font-size:12px;color:var(--text-2);line-height:1.45">
          Choose <strong>Resume Ride</strong> to pick up right where you left off (paused until you're ready), or <strong>Save to History</strong> to keep what was recorded.
        </p>
      `,
      footerButtons: [
        {
          label: 'Discard',
          className: 'btn btn-danger',
          onClick: async () => {
            await db.clearActiveRideDraft().catch(() => {});
            this.closeModal();
            this.toast('Discarded unfinished ride draft.', 'info');
          },
        },
        {
          label: '💾 Save to History',
          className: 'btn btn-ghost',
          onClick: async () => {
            this.closeModal();
            await this._saveDraftToHistory(draft);
          },
        },
        {
          label: '▶ Resume Ride',
          className: 'btn btn-success',
          onClick: () => {
            this.closeModal();
            this._restoreRideDraft(draft);
          },
        },
      ],
    });
  }

  _restoreRideDraft(draft) {
    const samples = Array.isArray(draft.ride?.samples) ? draft.ride.samples : [];
    this.ride = {
      ...createEmptyRide(),
      ...draft.ride,
      active: true,
      paused: true,
      samples,
      powerSamples: samples.map((s) => Number(s.p) || 0),
    };
    this._lastTickWallMs = null;
    this._lastCheckpointSec = this.ride.elapsedSec || 0;
    this.lastRouteSpeedKmh = null;

    this.workoutEngine.clear();
    this.routeEngine.clear();

    if (draft.workoutState?.workout) {
      this.workoutEngine.load(draft.workoutState.workout);
      this.workoutEngine.elapsedSec = Math.max(
        0,
        Math.min(Number(draft.workoutState.elapsedSec) || 0, this.workoutEngine.totalDuration)
      );
      this.workoutEngine.biasPct = draft.workoutState.biasPct || 100;
      this.workoutEngine.ergEnabled = draft.workoutState.ergEnabled !== false;
      this.devices.mode = this.workoutEngine.ergEnabled ? 'erg' : this.devices.mode;
    } else if (draft.routeState) {
      const rs = draft.routeState;
      const route = this.getAllRoutes().find((rt) => rt.id === rs.routeId) || rs.route || null;
      if (route) {
        this.routeEngine.load(route, {
          gearboxPreset: rs.gearboxPreset || this.settings.virtualGearPreset || 'zwift-24',
          trainerDifficultyPct: rs.trainerDifficultyPct ?? this.settings.trainerDifficultyPct ?? 50,
        });
        this.routeEngine.distanceM = Math.max(0, Math.min(Number(rs.distanceM) || 0, route.totalDistanceM));
        this.routeEngine.elevationGainM = Number(rs.elevationGainM) || 0;
        this.routeEngine.currentSpeedMps = Number(rs.currentSpeedMps) || 0;
        this.routeEngine.loopRoute = Boolean(rs.loopRoute);
        this.routeEngine._lastElevationM = this.routeEngine.sampleAt(this.routeEngine.distanceM)?.ele ?? null;

        const gb = this.routeEngine.gearbox;
        if (gb.preset.style === 'sequential' && typeof rs.seqIndex === 'number') {
          gb.seqIndex = Math.max(0, Math.min(gb.preset.ratios.length - 1, rs.seqIndex));
        } else if (gb.preset.style === 'sram') {
          if (typeof rs.frontIndex === 'number') {
            gb.frontIndex = Math.max(0, Math.min(gb.preset.chainrings.length - 1, rs.frontIndex));
          }
          if (typeof rs.rearIndex === 'number') {
            gb.rearIndex = Math.max(0, Math.min(gb.preset.cassette.length - 1, rs.rearIndex));
          }
        }
        this.devices.mode = 'sim';
      }
    }

    this._updateRecordingBadge();
    this.navigate('ride');
    this.toast('Recovered unfinished ride (paused) — pair sensors and click Resume when ready.', 'success');
  }

  async _saveDraftToHistory(draft) {
    const r = draft.ride || {};
    const workout = draft.workoutState?.workout || null;
    const saved = {
      id: `ride-${r.startedAt || Date.now()}`,
      title: draft.defaultTitle || 'Recovered Ride',
      startedAt: r.startedAt || draft.savedAt || Date.now(),
      durationSec: Math.max(1, r.elapsedSec || (r.samples?.length || 1)),
      distanceMeters: Number((r.distanceMeters || 0).toFixed(1)),
      avgPower: Math.round(r.avgPower || 0),
      maxPower: Math.round(r.maxPower || 0),
      np: Math.round(r.np || 0),
      ifactor: Number((r.ifactor || 0).toFixed(2)),
      tss: Math.round(r.tss || 0),
      kj: Math.round(r.kj || 0),
      avgHr: Math.round(r.avgHr || 0),
      maxHr: Math.round(r.maxHr || 0),
      avgCadence: Math.round(r.avgCadence || 0),
      avgSpeedKmh: Number((r.avgSpeedKmh || 0).toFixed(1)),
      ftpUsed: draft.ftpUsed || this.settings.ftp,
      workoutId: workout?.id || null,
      intervalsEventId: workout?.source === 'intervals' ? (workout.externalId || null) : null,
      routeId: draft.routeState?.routeId || null,
      elevationGainM: Math.round(r.elevationGainM || 0),
      simulated: Boolean(r.usedSimulator),
      updatedAt: Date.now(),
      samples: Array.isArray(r.samples) ? r.samples : [],
    };

    await db.saveRide(saved);
    await db.clearActiveRideDraft().catch(() => {});
    this.rides = await db.getRides();
    if (this.cloud.isSignedIn) {
      this.cloud.pushRide(saved).catch((err) => console.warn('[CloudSync] Recovered ride push failed:', err));
    }
    this.views.history.selectedRideId = saved.id;
    this.navigate('history');
    this.toast(`Saved recovered ride "${saved.title}" to Ride History!`, 'success');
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
      this.ride.usedSimulator = Boolean(this.devices.simulator.running);
      this._lastTickWallMs = Date.now();
      this._lastCheckpointSec = 0;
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
      this._lastTickWallMs = Date.now();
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
    this._lastTickWallMs = null;
    this._checkpointActiveRide(true);
    this._updateRecordingBadge();
    this.views.ride.render();
  }

  promptFinishRide() {
    this.ride.paused = true;
    this._lastTickWallMs = null;
    this._checkpointActiveRide(true);
    this._updateRecordingBadge();
    this.views.ride.render();

    const defaultTitle = this.routeEngine.hasRoute
      ? this.routeEngine.route.name
      : this.workoutEngine.hasWorkout
        ? this.workoutEngine.workout.name
        : `Indoor Free Ride`;

    const elevGain = Math.round(this.routeEngine.hasRoute ? this.routeEngine.elevationGainM : this.ride.elevationGainM);
    const units = this.settings.units || 'metric';
    const isSimulated = Boolean(this.ride.usedSimulator || this.devices.simulator.running);
    if (isSimulated) this.ride.usedSimulator = true;
    const stravaConnected = this.strava.isConnected;
    const stravaAuto = this.settings.stravaAutoUpload !== false;
    const intervalsConnected = this.intervals.isConnected;
    const intervalsAuto = this.settings.intervalsAutoUpload !== false;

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
        ${isSimulated ? `
          <div style="display:flex;align-items:flex-start;gap:8px;margin-top:14px;padding:10px 12px;border-radius:8px;background:rgba(168,85,247,0.12);border:1px solid rgba(168,85,247,0.35);font-size:12px;color:var(--text-1);line-height:1.45">
            <span style="font-size:15px">🎮</span>
            <div>
              <strong style="color:var(--text-0)">Simulated Ride — Third-Party Uploads Disabled</strong><br/>
              Rides recorded with the Virtual Trainer Simulator are saved locally only and cannot be posted to Strava or Intervals.icu to protect activity metrics and segments.
            </div>
          </div>
        ` : `
          ${stravaConnected ? `
            <label style="display:flex;align-items:center;gap:8px;margin-top:14px;padding:10px 12px;border-radius:8px;background:rgba(252,76,2,0.09);border:1px solid rgba(252,76,2,0.3);font-size:13px;font-weight:600;cursor:pointer">
              <input type="checkbox" id="modal-strava-upload" ${stravaAuto ? 'checked' : ''} style="accent-color:#FC4C02" />
              <span>Upload to Strava (${this.strava.athleteDisplayName.replace(/</g, '&lt;')})</span>
            </label>
          ` : ''}
          ${intervalsConnected ? `
            <label style="display:flex;align-items:center;gap:8px;margin-top:10px;padding:10px 12px;border-radius:8px;background:rgba(16,185,129,0.09);border:1px solid rgba(16,185,129,0.32);font-size:13px;font-weight:600;cursor:pointer">
              <input type="checkbox" id="modal-intervals-upload" ${intervalsAuto ? 'checked' : ''} style="accent-color:#10b981" />
              <span>Upload to Intervals.icu (${this.intervals.athleteDisplayName.replace(/</g, '&lt;')})</span>
            </label>
          ` : ''}
        `}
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
            const uploadToStrava = !isSimulated && Boolean(document.getElementById('modal-strava-upload')?.checked);
            const uploadToIntervals = !isSimulated && Boolean(document.getElementById('modal-intervals-upload')?.checked);
            await this._saveCurrentRide(title, { uploadToStrava, uploadToIntervals });
            this.closeModal();
          },
        },
      ],
    });
  }

  async _saveCurrentRide(title, { uploadToStrava = false, uploadToIntervals = false } = {}) {
    const r = this.ride;
    const activeWorkout = this.workoutEngine.workout;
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
      workoutId: activeWorkout?.id || null,
      intervalsEventId: activeWorkout?.source === 'intervals' ? (activeWorkout.externalId || null) : null,
      routeId: this.routeEngine.route?.id || null,
      elevationGainM: Math.round(this.routeEngine.hasRoute ? this.routeEngine.elevationGainM : r.elevationGainM),
      simulated: Boolean(r.usedSimulator),
      updatedAt: Date.now(),
      samples: r.samples,
    };

    await db.saveRide(saved);
    await db.clearActiveRideDraft().catch(() => {});
    this.rides = await db.getRides();
    if (this.cloud.isSignedIn) {
      this.cloud.pushRide(saved).catch((err) => console.warn('[CloudSync] Ride push failed:', err));
    }
    this._resetRideState();
    this.views.history.selectedRideId = saved.id;
    this.navigate('history');

    const doStrava = uploadToStrava && !saved.simulated && this.strava.isConnected;
    const doIntervals = uploadToIntervals && !saved.simulated && this.intervals.isConnected;

    if (doStrava || doIntervals) {
      const targets = [doStrava ? 'Strava' : null, doIntervals ? 'Intervals.icu' : null].filter(Boolean).join(' & ');
      this.toast(`Saved "${saved.title}" — uploading to ${targets}…`, 'info');
      if (doStrava) {
        this.uploadRideToStrava(saved.id, {
          includeGps: this.settings.stravaIncludeGps !== false,
        }).catch(() => {});
      }
      if (doIntervals) {
        this.uploadRideToIntervals(saved.id, {
          includeGps: this.settings.intervalsIncludeGps !== false,
        }).catch(() => {});
      }
    } else if (saved.simulated) {
      this.toast(`Saved simulated ride "${saved.title}" locally (third-party uploads disabled).`, 'info');
    } else {
      this.toast(`Saved "${saved.title}"! Ready for .FIT or .TCX export.`, 'success');
    }
  }

  async uploadRideToStrava(rideId, { includeGps = true, onStatus = () => {} } = {}) {
    const ride = this.rides.find((r) => r.id === rideId);
    if (!ride) throw new Error('Ride not found.');
    if (ride.simulated) {
      const msg = 'Simulated rides cannot be uploaded to Strava.';
      this.toast(msg, 'error');
      throw new Error(msg);
    }
    try {
      const result = await this.strava.uploadRide(ride, { includeGps, onStatus });
      const updated = {
        ...ride,
        stravaUploadId: result.uploadId || null,
        stravaActivityId: result.activityId || null,
        stravaActivityUrl: result.activityUrl || 'https://www.strava.com/athlete/training',
        stravaUploadedAt: Date.now(),
        updatedAt: Date.now(),
      };
      await db.saveRide(updated);
      this.rides = await db.getRides();
      if (this.cloud.isSignedIn) {
        this.cloud.pushRide(updated).catch((err) => console.warn('[CloudSync] Ride update push failed:', err));
      }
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

  // ---- Intervals.icu Two-Way Sync (7-Day Planned Workouts + .FIT Upload) ----
  getIntervalsPlannedWorkouts() {
    return Array.isArray(this.intervalsPlan?.workouts) ? this.intervalsPlan.workouts : [];
  }

  isIntervalsWorkoutCompleted(workout) {
    if (!workout) return false;
    if (workout.pairedActivityId) return true;
    return (this.rides || []).some((r) => {
      if (r.intervalsEventId && workout.externalId && String(r.intervalsEventId) === String(workout.externalId)) {
        return true;
      }
      if (r.workoutId === workout.id && workout.scheduledDate) {
        return formatLocalDateYmd(new Date(r.startedAt)) === workout.scheduledDate;
      }
      return false;
    });
  }

  getTodaysPlannedWorkouts() {
    const todayYmd = formatLocalDateYmd(new Date());
    return this.getIntervalsPlannedWorkouts()
      .filter((w) => w.scheduledDate === todayYmd)
      .sort((a, b) => Number(this.isIntervalsWorkoutCompleted(a)) - Number(this.isIntervalsWorkoutCompleted(b)));
  }

  async syncIntervalsPlan({ silent = false } = {}) {
    if (!this.intervals.isConnected) return null;
    if (this.intervalsSyncing) return this.intervalsPlan;

    this.intervalsSyncing = true;
    this.intervalsSyncError = null;
    if (this.currentView === 'workouts') this.views.workouts.render();
    if (this.currentView === 'settings') this.views.settings.render();

    try {
      const plan = await this.intervals.syncPlannedWorkouts({
        days: 7,
        fallbackFtp: this.settings.ftp || 250,
      });
      this.intervalsPlan = plan;

      // Optional FTP sync if athlete opted in
      if (this.settings.intervalsSyncFtp && plan.athleteFtp && plan.athleteFtp !== this.settings.ftp) {
        this.settings = { ...this.settings, ftp: plan.athleteFtp, updatedAt: Date.now() };
        await db.saveSettings(this.settings);
        if (this.cloud.isSignedIn) {
          this.cloud.pushSettings(this.settings).catch(() => {});
        }
        this._updateChrome();
        this.toast(`Synced cycling FTP (${plan.athleteFtp} W) from Intervals.icu.`, 'info');
      }

      if (!silent) {
        const count = plan.workouts.length;
        this.toast(
          count > 0
            ? `Synced ${count} planned cycling workout${count === 1 ? '' : 's'} from Intervals.icu!`
            : 'Connected to Intervals.icu — no cycling workouts scheduled in the next 7 days.',
          'success'
        );
      }

      return plan;
    } catch (err) {
      this.intervalsSyncError = err?.message || 'Intervals.icu sync failed.';
      if (!silent) {
        this.toast(`Intervals.icu sync failed: ${this.intervalsSyncError}`, 'error');
      } else {
        console.warn('[Intervals.icu] Background sync failed:', this.intervalsSyncError);
      }
      throw err;
    } finally {
      this.intervalsSyncing = false;
      if (this.currentView === 'home') this.views.home.render();
      if (this.currentView === 'workouts') this.views.workouts.render();
      if (this.currentView === 'ride') this.views.ride.render();
      if (this.currentView === 'settings') this.views.settings.render();
    }
  }

  async uploadRideToIntervals(rideId, { includeGps = true, onStatus = () => {} } = {}) {
    const ride = this.rides.find((r) => r.id === rideId);
    if (!ride) throw new Error('Ride not found.');
    if (ride.simulated) {
      const msg = 'Simulated rides cannot be uploaded to Intervals.icu.';
      this.toast(msg, 'error');
      throw new Error(msg);
    }
    try {
      const result = await this.intervals.uploadRide(ride, { includeGps, onStatus });
      const updated = {
        ...ride,
        intervalsActivityId: result.activityId || null,
        intervalsActivityUrl: result.activityUrl || 'https://intervals.icu/',
        intervalsUploadedAt: Date.now(),
        updatedAt: Date.now(),
      };
      await db.saveRide(updated);
      this.rides = await db.getRides();
      if (this.cloud.isSignedIn) {
        this.cloud.pushRide(updated).catch((err) => console.warn('[CloudSync] Ride update push failed:', err));
      }
      if (this.currentView === 'history') this.views.history.render();
      this.toast(
        result.duplicate
          ? `"${ride.title}" is already on Intervals.icu!`
          : `Uploaded "${ride.title}" to Intervals.icu!`,
        'success'
      );
      // Silently refresh planned workout completion state
      if (this.intervals.isConnected) {
        this.syncIntervalsPlan({ silent: true }).catch(() => {});
      }
      return result;
    } catch (err) {
      this.toast(`Intervals.icu upload failed: ${err.message}`, 'error');
      throw err;
    }
  }

  disconnectIntervals() {
    this.intervals.disconnect();
    this.intervalsPlan = null;
    this.intervalsSyncError = null;
    this.toast('Disconnected from Intervals.icu.', 'info');
    if (this.currentView === 'home') this.views.home.render();
    if (this.currentView === 'workouts') this.views.workouts.render();
    if (this.currentView === 'ride') this.views.ride.render();
    if (this.currentView === 'settings') this.views.settings.render();
  }

  _resetRideState() {
    this.ride = createEmptyRide();
    this.lastRouteSpeedKmh = null;
    this._lastTickWallMs = null;
    this._lastCheckpointSec = 0;
    db.clearActiveRideDraft().catch(() => {});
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
    this.devices.levelRiser().catch(() => {});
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
    const stamped = { ...workout, updatedAt: Date.now() };
    await db.saveWorkout(stamped);
    this.customWorkouts = await db.getWorkouts();
    if (this.cloud.isSignedIn) {
      this.cloud.pushWorkout(stamped).catch((err) => console.warn('[CloudSync] Workout push failed:', err));
    }
  }

  async deleteCustomWorkout(id) {
    const deletedAt = Date.now();
    await db.deleteWorkout(id);
    await db.recordCloudTombstone('workouts', id, deletedAt);
    this.customWorkouts = await db.getWorkouts();
    if (this.cloud.isSignedIn) {
      this.cloud.deleteWorkout(id, deletedAt).catch((err) => console.warn('[CloudSync] Workout delete failed:', err));
    }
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
    const stamped = { ...route, updatedAt: Date.now() };
    await db.saveRoute(stamped);
    this.customRoutes = await db.getRoutes();
    if (this.cloud.isSignedIn) {
      this.cloud.pushRoute(stamped).catch((err) => console.warn('[CloudSync] Route push failed:', err));
    }
  }

  async deleteCustomRoute(id) {
    const deletedAt = Date.now();
    await db.deleteRoute(id);
    await db.recordCloudTombstone('routes', id, deletedAt);
    this.customRoutes = await db.getRoutes();
    if (this.routeEngine.route?.id === id) {
      this.routeEngine.clear();
    }
    if (this.cloud.isSignedIn) {
      this.cloud.deleteRoute(id, deletedAt).catch((err) => console.warn('[CloudSync] Route delete failed:', err));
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

  startFreeRide() {
    if (!this.ride.active) {
      this.clearActiveWorkoutOrRoute();
    }
    this.navigate('ride');
  }

  getRiderFirstName() {
    const explicit = (this.settings.firstName || '').trim();
    if (explicit) return explicit;
    const cloudName = (this.cloud.user?.displayName || '').trim();
    if (cloudName) return cloudName.split(/\s+/)[0];
    const stravaFirst = (this.strava.athlete?.firstname || '').trim();
    if (stravaFirst) return stravaFirst;
    const icuName = (this.intervals.athlete?.name || '').trim();
    if (icuName) return icuName.split(/\s+/)[0];
    return '';
  }

  openEditNameModal() {
    const current = this.settings.firstName || this.getRiderFirstName() || '';
    const escAttr = (s = '') =>
      String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    this.openModal({
      title: 'Personalize Greeting',
      bodyHtml: `
        <form id="name-modal-form" style="display:flex;flex-direction:column;gap:10px">
          <div class="field">
            <label for="modal-first-name">First Name</label>
            <input class="input" id="modal-first-name" type="text" maxlength="40" placeholder="e.g. Alex" value="${escAttr(current)}" autocomplete="given-name" />
            <span class="field-hint">Shown on your Home screen greeting. Leave blank to use Guest mode (or your signed-in account name).</span>
          </div>
        </form>
      `,
      footerButtons: [
        { label: 'Cancel', className: 'btn btn-ghost', onClick: () => this.closeModal() },
        {
          label: 'Save Name',
          className: 'btn btn-primary',
          onClick: async () => {
            const nextName = (document.getElementById('modal-first-name')?.value || '').trim();
            await this.updateSettings({ firstName: nextName });
            this.closeModal();
          },
        },
      ],
    });

    const input = document.getElementById('modal-first-name');
    if (input) {
      input.focus();
      input.select();
    }
    document.getElementById('name-modal-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const nextName = (document.getElementById('modal-first-name')?.value || '').trim();
      await this.updateSettings({ firstName: nextName });
      this.closeModal();
    });
  }

  async setVirtualGearPreset(presetId) {
    this.settings.virtualGearPreset = presetId;
    this.settings.updatedAt = Date.now();
    await db.saveSettings(this.settings);
    if (this.cloud.isSignedIn) this.cloud.pushSettings(this.settings).catch(() => {});
    this.routeEngine.setGearboxPreset(presetId);
    this.toast(`Virtual Gearbox set to ${this.routeEngine.gearbox.preset.name}`, 'info');
    if (this.currentView === 'ride') this.views.ride.render();
  }

  async setTrainerDifficulty(pct) {
    this.settings.trainerDifficultyPct = Math.max(0, Math.min(100, Math.round(pct)));
    this.settings.updatedAt = Date.now();
    await db.saveSettings(this.settings);
    if (this.cloud.isSignedIn) this.cloud.pushSettings(this.settings).catch(() => {});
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

  getControllerButtonMap() {
    return {
      ...DEFAULT_CONTROLLER_BUTTON_MAP,
      ...(this.settings.controllerButtonMap || {}),
    };
  }

  async updateControllerButtonMap(nextMap) {
    const merged = {
      ...DEFAULT_CONTROLLER_BUTTON_MAP,
      ...(nextMap || {}),
    };
    this.settings = {
      ...this.settings,
      controllerButtonMap: merged,
      updatedAt: Date.now(),
    };
    await db.saveSettings(this.settings);
    if (this.cloud.isSignedIn) {
      this.cloud.pushSettings(this.settings).catch(() => {});
    }
  }

  openControllerMappingModal() {
    const map = this.getControllerButtonMap();
    const escHtml = (s = '') =>
      String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const groups = [
      {
        title: 'Left Pod — Arrows & Left Shift Button',
        buttons: [
          { key: 'SHFT_UP_L', label: 'Left Shift Button (0x100)' },
          { key: 'UP',        label: 'Up Arrow (▲)' },
          { key: 'DOWN',      label: 'Down Arrow (▼)' },
          { key: 'LEFT',      label: 'Left Arrow (◀)' },
          { key: 'RIGHT',     label: 'Right Arrow (▶)' },
        ],
      },
      {
        title: 'Right Pod — Letters & Right Shift Button',
        buttons: [
          { key: 'SHFT_UP_R', label: 'Right Shift Button (0x1000)' },
          { key: 'A',         label: 'Button A' },
          { key: 'B',         label: 'Button B' },
          { key: 'Y',         label: 'Button Y' },
          { key: 'Z',         label: 'Button Z' },
        ],
      },
      {
        title: 'Zwift Click v1 & Extra Ride Controls',
        buttons: [
          { key: 'PLUS',      label: 'Click v1 Plus (+)' },
          { key: 'MINUS',     label: 'Click v1 Minus (−)' },
          { key: 'POWERUP_L', label: 'PowerUp Left' },
          { key: 'POWERUP_R', label: 'PowerUp Right' },
        ],
      },
    ];

    const renderRows = (currentMap) => groups.map((g) => `
      <div style="margin-bottom:12px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-2);margin-bottom:6px">${escHtml(g.title)}</div>
        <div style="display:flex;flex-direction:column;gap:6px">
          ${g.buttons.map((b) => `
            <div data-ctrl-row="${escHtml(b.key)}" style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 10px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);transition:border-color 0.15s ease,background 0.15s ease">
              <div style="font-size:12.5px;font-weight:600;color:var(--text-0)">${escHtml(b.label)}</div>
              <select class="select" data-ctrl-btn="${escHtml(b.key)}" style="width:auto;min-width:210px;padding:5px 8px;font-size:12px">
                ${CONTROLLER_ACTIONS.map((a) => `
                  <option value="${escHtml(a.id)}" ${currentMap[b.key] === a.id ? 'selected' : ''}>${escHtml(a.label)}</option>
                `).join('')}
              </select>
            </div>
          `).join('')}
        </div>
      </div>
    `).join('');

    this.openModal({
      title: '🎛️ Zwift Click Button Mapping',
      bodyHtml: `
        <div id="vf-ctrl-map-live" style="margin-bottom:12px;padding:9px 11px;border-radius:8px;background:rgba(56,189,248,0.1);border:1px solid rgba(56,189,248,0.3);font-size:12px;color:var(--text-1)">
          💡 Press any button on your paired Zwift Click to highlight it below. Changes save automatically.
        </div>
        <div style="max-height:55vh;overflow-y:auto;padding-right:4px">
          ${renderRows(map)}
        </div>
      `,
      footerButtons: [
        {
          label: 'Reset Defaults',
          className: 'btn btn-ghost',
          onClick: async () => {
            await this.updateControllerButtonMap({ ...DEFAULT_CONTROLLER_BUTTON_MAP });
            this.toast('Restored default Zwift Click button mapping.', 'info');
            this.openControllerMappingModal();
          },
        },
        {
          label: 'Done',
          className: 'btn btn-primary',
          onClick: () => this.closeModal(),
        },
      ],
    });

    document.querySelectorAll('[data-ctrl-btn]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const key = sel.dataset.ctrlBtn;
        const nextMap = { ...this.getControllerButtonMap(), [key]: sel.value };
        await this.updateControllerButtonMap(nextMap);
      });
    });
  }

  _handleControllerAction({ action, buttonName }) {
    const labelMap = {
      shiftUp: 'Shift Up (+)',
      shiftDown: 'Shift Down (−)',
      frontRing: 'Change Chainring / Skip',
      pause: 'Pause / Resume',
      none: 'Unassigned',
    };

    // If the Button Mapping modal is open, highlight the pressed button live instead of shifting
    const mapLiveEl = document.getElementById('vf-ctrl-map-live');
    if (mapLiveEl && !document.getElementById('modal-backdrop')?.classList.contains('hidden')) {
      mapLiveEl.innerHTML = `🎮 Pressed <strong>${String(buttonName || '').replace(/[<>&]/g, '')}</strong> → <strong>${labelMap[action] || action}</strong>`;
      document.querySelectorAll('[data-ctrl-row]').forEach((row) => {
        const isMatch = row.dataset.ctrlRow === buttonName;
        row.style.borderColor = isMatch ? 'var(--accent)' : 'var(--border)';
        row.style.background = isMatch ? 'rgba(56,189,248,0.14)' : 'var(--bg-0)';
        if (isMatch) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      if (this.currentView === 'sensors') this.views.sensors.updateLive();
      return;
    }

    // When testing on the Sensors page, show instant live feedback without altering trainer targets
    if (this.currentView === 'sensors') {
      this.views.sensors.updateLive();
      this.toast(`🎮 ${buttonName} → ${labelMap[action] || action}`, 'info');
      return;
    }

    if (action === 'none') return;

    if (action === 'shiftUp') {
      if (this.routeEngine.hasRoute) this.shiftGear(1);
      else if (this.workoutEngine.hasWorkout) this.adjustWorkoutBias(2);
      else this.adjustTrainerControl(1);
    } else if (action === 'shiftDown') {
      if (this.routeEngine.hasRoute) this.shiftGear(-1);
      else if (this.workoutEngine.hasWorkout) this.adjustWorkoutBias(-2);
      else this.adjustTrainerControl(-1);
    } else if (action === 'frontRing') {
      if (this.routeEngine.hasRoute) this.toggleFrontRing();
      else if (this.workoutEngine.hasWorkout) this.skipInterval(1);
    } else if (action === 'pause') {
      if (this.ride.active && !this.ride.paused) this.pauseRide();
      else if (this.ride.active && this.ride.paused) this.startOrResumeRide();
    }
  }

  openWorkoutInBuilder(workout) {
    this.views.builder.loadWorkout(workout);
    this.navigate('builder');
  }

  async deleteRide(id) {
    const deletedAt = Date.now();
    await db.deleteRide(id);
    await db.recordCloudTombstone('rides', id, deletedAt);
    this.rides = await db.getRides();
    if (this.cloud.isSignedIn) {
      this.cloud.deleteRide(id, deletedAt).catch((err) => console.warn('[CloudSync] Ride delete failed:', err));
    }
    this.toast('Ride deleted from history.', 'info');
  }

  async togglePassiveDualRecord(enabled) {
    const next = Boolean(enabled);
    this.settings.passiveDualRecord = next;
    this.settings.updatedAt = Date.now();
    await db.saveSettings(this.settings);
    if (this.cloud.isSignedIn) this.cloud.pushSettings(this.settings).catch(() => {});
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
    this.settings.updatedAt = Date.now();
    this.applyTheme(next);
    await db.saveSettings(this.settings);
    if (this.cloud.isSignedIn) this.cloud.pushSettings(this.settings).catch(() => {});
    // Re-render current view so Canvas charts pick up light/dark grid & trace colors immediately
    if (this.views[this.currentView]) this.views[this.currentView].render();
  }

  async updateSettings(nextSettings) {
    this.settings = { ...this.settings, ...nextSettings, updatedAt: Date.now() };
    await db.saveSettings(this.settings);
    if (this.cloud.isSignedIn) {
      this.cloud.pushSettings(this.settings).catch((err) => console.warn('[CloudSync] Settings push failed:', err));
    }
    audioCues.setEnabled(this.settings.audioCues);
    this.devices._recomputeTelemetry();
    this._updateChrome();
    if (this.currentView === 'home') this.views.home.render();
    this.toast('Settings saved!', 'success');
  }

  // ---- Cloud Account & Two-Way Sync ----
  _onCloudAuthChange(user) {
    this._updateAccountChrome();
    if (this.currentView === 'settings') this.views.settings.render();
    if (this.currentView === 'home') this.views.home.render();

    if (user?.uid) {
      if (this._lastSyncedUid !== user.uid) {
        this._lastSyncedUid = user.uid;
        this.syncWithCloud({ silent: true });
      }
    } else {
      this._lastSyncedUid = null;
    }
  }

  async syncWithCloud({ silent = false } = {}) {
    if (!this.cloud.isSignedIn) return;
    try {
      const localTombstones = await db.getCloudTombstones();
      const res = await this.cloud.syncAll({
        localSettings: this.settings,
        localWorkouts: this.customWorkouts,
        localRoutes: this.customRoutes,
        localRides: this.rides,
        localTombstones,
      });
      if (!res) return;

      if (res.settingsToSaveLocal) {
        await db.saveSettings({ ...this.settings, ...res.settingsToSaveLocal });
      }
      for (const w of res.workoutsToSaveLocal) await db.saveWorkout(w);
      for (const r of res.routesToSaveLocal) await db.saveRoute(r);
      for (const ride of res.ridesToSaveLocal) await db.saveRide(ride);

      for (const id of res.workoutsToDeleteLocal || []) await db.deleteWorkout(id);
      for (const id of res.routesToDeleteLocal || []) await db.deleteRoute(id);
      for (const id of res.ridesToDeleteLocal || []) await db.deleteRide(id);

      if (res.mergedTombstones) {
        await db.saveCloudTombstones(res.mergedTombstones);
      }

      if (res.pulledCount > 0) {
        await this.reloadAllFromDb();
        this._updateChrome();
        if (this.views[this.currentView]) this.views[this.currentView].render();
      } else if (this.currentView === 'settings') {
        this.views.settings.render();
      }

      if (!silent) {
        const msg = res.pulledCount || res.pushedCount
          ? `Cloud sync complete — pulled ${res.pulledCount}, uploaded ${res.pushedCount}.`
          : 'Everything is already synced and up to date!';
        this.toast(msg, 'success');
      } else if (res.pulledCount > 0) {
        this.toast(`Synced ${res.pulledCount} item${res.pulledCount === 1 ? '' : 's'} from your VeloForge account!`, 'success');
      }
    } catch (err) {
      if (!silent) {
        this.toast(`Cloud sync error: ${err.message}`, 'error');
      }
    }
  }

  async signOutCloud() {
    await this.cloud.signOut();
    this._updateAccountChrome();
    if (this.currentView === 'settings') this.views.settings.render();
    this.toast('Signed out. Your local data remains saved on this device.', 'info');
  }

  openAuthModal(initialMode = 'signin') {
    let mode = initialMode === 'signup' ? 'signup' : 'signin';

    const renderModal = () => {
      const isSignUp = mode === 'signup';
      this.openModal({
        title: isSignUp ? 'Create Free VeloForge Account' : 'Sign In to VeloForge',
        bodyHtml: `
          <div class="segmented" style="margin-bottom:14px;width:100%;display:grid;grid-template-columns:1fr 1fr">
            <button type="button" id="auth-tab-signin" class="${!isSignUp ? 'active' : ''}">Sign In</button>
            <button type="button" id="auth-tab-signup" class="${isSignUp ? 'active' : ''}">Create Account</button>
          </div>

          <button type="button" class="btn btn-google" id="auth-btn-google" style="width:100%;justify-content:center;margin-bottom:12px">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <path fill="#4285F4" d="M23.5 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.45c-.28 1.49-1.12 2.75-2.38 3.6v2.99h3.85c2.25-2.07 3.58-5.12 3.58-8.78z"/>
              <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.85-2.99c-1.07.72-2.44 1.15-4.08 1.15-3.14 0-5.8-2.12-6.75-4.97H1.27v3.08C3.24 21.29 7.3 24 12 24z"/>
              <path fill="#FBBC05" d="M5.25 14.28A7.22 7.22 0 0 1 4.87 12c0-.79.14-1.56.38-2.28V6.64H1.27A11.98 11.98 0 0 0 0 12c0 1.94.46 3.77 1.27 5.36l3.98-3.08z"/>
              <path fill="#EA4335" d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0 7.3 0 3.24 2.71 1.27 6.64l3.98 3.08C6.2 6.87 8.86 4.75 12 4.75z"/>
            </svg>
            Continue with Google
          </button>

          <div style="display:flex;align-items:center;gap:10px;margin:10px 0;color:var(--text-2);font-size:11px;text-transform:uppercase">
            <span style="flex:1;height:1px;background:var(--border)"></span>
            <span>or with email</span>
            <span style="flex:1;height:1px;background:var(--border)"></span>
          </div>

          <form id="auth-form" style="display:flex;flex-direction:column;gap:10px">
            ${isSignUp ? `
              <div class="field">
                <label for="auth-name">Name (optional)</label>
                <input class="input" id="auth-name" type="text" placeholder="e.g. Alex" autocomplete="name" />
              </div>
            ` : ''}
            <div class="field">
              <label for="auth-email">Email</label>
              <input class="input" id="auth-email" type="email" required placeholder="you@example.com" autocomplete="email" />
            </div>
            <div class="field">
              <label for="auth-pass">Password</label>
              <input class="input" id="auth-pass" type="password" required minlength="6" placeholder="At least 6 characters" autocomplete="${isSignUp ? 'new-password' : 'current-password'}" />
            </div>
            <div id="auth-error" class="hidden" style="font-size:12px;color:#fca5a5;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.35);padding:8px 10px;border-radius:8px"></div>
            <button type="submit" class="btn btn-primary" id="auth-submit" style="width:100%;justify-content:center;margin-top:4px">
              ${isSignUp ? 'Create Account & Sync' : 'Sign In & Sync'}
            </button>
          </form>

          ${!isSignUp ? `
            <div style="text-align:right;margin-top:8px">
              <button type="button" class="btn btn-ghost btn-sm" id="auth-btn-reset" style="border:none;padding:2px 4px;font-size:12px;color:var(--accent)">Forgot password?</button>
            </div>
          ` : ''}

          <p style="font-size:11px;color:var(--text-2);margin:12px 0 0;line-height:1.45">
            Syncs your athlete settings, custom workouts, uploaded GPX routes, and ride history across devices. Existing local data on this device will automatically merge into your account.
          </p>
        `,
        footerButtons: [
          { label: 'Continue as Guest', className: 'btn btn-ghost', onClick: () => this.closeModal() },
        ],
        onClose: () => {
          window.veloforgeDesktop?.cancelGoogleSignIn?.();
        },
      });

      const showErr = (msg) => {
        const el = document.getElementById('auth-error');
        if (!el) return;
        el.textContent = msg;
        el.classList.remove('hidden');
      };

      document.getElementById('auth-tab-signin')?.addEventListener('click', () => { mode = 'signin'; renderModal(); });
      document.getElementById('auth-tab-signup')?.addEventListener('click', () => { mode = 'signup'; renderModal(); });

      document.getElementById('auth-btn-google')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        const origHtml = btn.innerHTML;
        btn.disabled = true;
        if (window.veloforgeDesktop?.isDesktop) {
          btn.textContent = 'Continue in your browser…';
        }
        try {
          const res = await this.cloud.signInWithGoogle();
          if (res) {
            this._onModalClose = null;
            this.closeModal();
            this.toast(`Signed in as ${this.cloud.displayName}! Syncing your data…`, 'success');
          }
        } catch (err) {
          btn.disabled = false;
          btn.innerHTML = origHtml;
          showErr(friendlyAuthError(err));
        }
      });

      document.getElementById('auth-btn-reset')?.addEventListener('click', async () => {
        const email = document.getElementById('auth-email')?.value?.trim();
        if (!email) {
          showErr('Enter your email address above first, then click Forgot password.');
          return;
        }
        try {
          await this.cloud.sendPasswordReset(email);
          this.toast(`Password reset link sent to ${email}!`, 'success');
        } catch (err) {
          showErr(friendlyAuthError(err));
        }
      });

      document.getElementById('auth-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const email = document.getElementById('auth-email')?.value?.trim() || '';
        const pass = document.getElementById('auth-pass')?.value || '';
        const name = document.getElementById('auth-name')?.value?.trim() || '';
        const submitBtn = document.getElementById('auth-submit');
        submitBtn.disabled = true;
        submitBtn.textContent = isSignUp ? 'Creating account…' : 'Signing in…';
        try {
          if (isSignUp) {
            await this.cloud.signUpWithEmail(email, pass, name);
            this.closeModal();
            this.toast('Account created! Syncing your data to the cloud…', 'success');
          } else {
            await this.cloud.signInWithEmail(email, pass);
            this.closeModal();
            this.toast(`Welcome back, ${this.cloud.displayName}!`, 'success');
          }
        } catch (err) {
          submitBtn.disabled = false;
          submitBtn.textContent = isSignUp ? 'Create Account & Sync' : 'Sign In & Sync';
          showErr(friendlyAuthError(err));
        }
      });
    };

    renderModal();
  }

  openFeedbackModal(initialCategory = 'bug') {
    let category = getCategoryMeta(initialCategory).id;
    let draftTitle = '';
    let draftDesc = '';
    let draftEmail = this.cloud.isSignedIn ? (this.cloud.user?.email || '') : '';
    let draftName = this.cloud.isSignedIn ? (this.cloud.user?.displayName || '') : '';
    let includeDiag = getCategoryMeta(category).defaultDiagnostics;
    let showDiagPreview = false;

    const escAttr = (s = '') =>
      String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const renderSuccess = (res) => {
      this.openModal({
        title: 'Feedback Sent — Thank You!',
        bodyHtml: `
          <div style="display:flex;flex-direction:column;gap:12px">
            <div style="display:flex;align-items:center;gap:10px;padding:12px;border-radius:10px;background:rgba(34,197,94,0.12);border:1px solid rgba(34,197,94,0.35)">
              <span style="font-size:22px">✅</span>
              <div>
                <div style="font-weight:700;color:var(--text-0)">Report received!</div>
                <div style="font-size:12px;color:var(--text-1);margin-top:2px">
                  Your feedback has been saved and will automatically appear in our GitHub issue tracker shortly.
                </div>
              </div>
            </div>

            <a class="btn btn-ghost" href="${getGitHubIssuesUrl()}" target="_blank" rel="noopener" style="justify-content:center;text-decoration:none">
              View VeloForge Issues on GitHub ↗
            </a>
          </div>
        `,
        footerButtons: [
          { label: 'Send Another', className: 'btn btn-ghost', onClick: () => this.openFeedbackModal(category) },
          { label: 'Done', className: 'btn btn-primary', onClick: () => this.closeModal() },
        ],
      });
    };

    const renderForm = () => {
      const meta = getCategoryMeta(category);
      const diag = collectDiagnostics(this, {
        includeBleLogs: category === 'bug' || category === 'sensor',
      });

      this.openModal({
        title: 'Send Feedback to VeloForge',
        bodyHtml: `
          <form id="fb-form" style="display:flex;flex-direction:column;gap:11px">
            <div>
              <div style="font-size:12px;font-weight:600;color:var(--text-1);margin-bottom:6px">What kind of feedback is this?</div>
              <div class="feedback-cat-grid">
                ${FEEDBACK_CATEGORIES.map((c) => `
                  <button type="button" class="feedback-cat-btn ${c.id === category ? 'active' : ''}" data-fb-cat="${c.id}">
                    <span>${c.icon}</span>
                    <span>${c.label}</span>
                  </button>
                `).join('')}
              </div>
            </div>

            <div class="field">
              <label for="fb-title">Summary</label>
              <input class="input" id="fb-title" type="text" required minlength="3" maxlength="160"
                placeholder="${escAttr(meta.titlePlaceholder)}" value="${escAttr(draftTitle)}" />
            </div>

            <div class="field">
              <label for="fb-desc">Details</label>
              <textarea class="textarea" id="fb-desc" rows="4" required minlength="5" maxlength="4000"
                placeholder="${escAttr(meta.descPlaceholder)}">${escAttr(draftDesc)}</textarea>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
              <div class="field">
                <label for="fb-name">Your Name <span style="font-weight:400;color:var(--text-2)">(optional)</span></label>
                <input class="input" id="fb-name" type="text" maxlength="80" placeholder="Anonymous Rider" value="${escAttr(draftName)}" />
              </div>
              <div class="field">
                <label for="fb-email">Reply Email <span style="font-weight:400;color:var(--text-2)">(optional, private)</span></label>
                <input class="input" id="fb-email" type="email" maxlength="160" placeholder="you@example.com" value="${escAttr(draftEmail)}" />
              </div>
            </div>
            <div class="field-hint" style="margin-top:-6px">
              No GitHub account needed. Reports post to our <a href="${getGitHubIssuesUrl()}" target="_blank" rel="noopener" style="color:var(--accent)">GitHub Issues</a>; your email stays private in Firebase and is never posted publicly.
            </div>

            <!-- Anti-spam honeypot (hidden from humans) -->
            <input type="text" id="fb-website" tabindex="-1" autocomplete="off" aria-hidden="true"
              style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0" />

            <div style="padding:9px 11px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border)">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                <label style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600;cursor:pointer;color:var(--text-1)">
                  <input type="checkbox" id="fb-diag" ${includeDiag ? 'checked' : ''} style="accent-color:var(--accent);cursor:pointer" />
                  Include browser &amp; sensor diagnostics${category === 'bug' || category === 'sensor' ? ' (+ recent BLE log)' : ''}
                </label>
                <button type="button" class="btn btn-ghost btn-sm" id="fb-toggle-preview" style="border:none;padding:2px 6px;font-size:11px;color:var(--accent)">
                  ${showDiagPreview ? 'Hide preview' : 'Preview'}
                </button>
              </div>
              <pre id="fb-diag-preview" class="feedback-diag-preview ${showDiagPreview ? '' : 'hidden'}">${escAttr(formatDiagnosticsPreview(diag))}</pre>
            </div>

            <div id="fb-error" class="hidden" style="font-size:12px;color:#fca5a5;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.35);padding:9px 11px;border-radius:8px;line-height:1.45"></div>

            <button type="submit" class="btn btn-primary" id="fb-submit" style="width:100%;justify-content:center;margin-top:2px">
              🚀 Submit ${meta.label}
            </button>
          </form>
        `,
        footerButtons: [
          { label: 'Cancel', className: 'btn btn-ghost', onClick: () => this.closeModal() },
        ],
      });

      const captureDraft = () => {
        draftTitle = document.getElementById('fb-title')?.value || '';
        draftDesc = document.getElementById('fb-desc')?.value || '';
        draftName = document.getElementById('fb-name')?.value || '';
        draftEmail = document.getElementById('fb-email')?.value || '';
        includeDiag = Boolean(document.getElementById('fb-diag')?.checked);
      };

      document.querySelectorAll('[data-fb-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          captureDraft();
          category = btn.dataset.fbCat;
          includeDiag = getCategoryMeta(category).defaultDiagnostics;
          renderForm();
        });
      });

      document.getElementById('fb-diag')?.addEventListener('change', (e) => {
        includeDiag = e.target.checked;
      });

      document.getElementById('fb-toggle-preview')?.addEventListener('click', () => {
        showDiagPreview = !showDiagPreview;
        const pre = document.getElementById('fb-diag-preview');
        const toggleBtn = document.getElementById('fb-toggle-preview');
        if (pre) pre.classList.toggle('hidden', !showDiagPreview);
        if (toggleBtn) toggleBtn.textContent = showDiagPreview ? 'Hide preview' : 'Preview';
      });

      document.getElementById('fb-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        captureDraft();
        const submitBtn = document.getElementById('fb-submit');
        const errEl = document.getElementById('fb-error');
        if (errEl) errEl.classList.add('hidden');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Submitting…';

        try {
          const freshDiag = collectDiagnostics(this, {
            includeBleLogs: category === 'bug' || category === 'sensor',
          });
          const res = await submitFeedback({
            category,
            title: draftTitle,
            description: draftDesc,
            contactEmail: draftEmail,
            reporterName: draftName,
            includeDiagnostics: includeDiag,
            diagnostics: freshDiag,
            honeypot: document.getElementById('fb-website')?.value || '',
            cloud: this.cloud,
          });
          this.toast('Feedback received — thank you!', 'success');
          renderSuccess(res);
        } catch (err) {
          submitBtn.disabled = false;
          submitBtn.textContent = `🚀 Submit ${getCategoryMeta(category).label}`;
          if (errEl) {
            errEl.innerHTML = `
              <div>${escAttr(err?.message || 'Could not submit feedback right now.')}</div>
              ${err?.fallbackGithubUrl ? `
                <div style="margin-top:6px">
                  <a href="${escAttr(err.fallbackGithubUrl)}" target="_blank" rel="noopener" style="color:#7dd3fc;font-weight:600">
                    Open pre-filled issue on GitHub instead ↗
                  </a>
                </div>
              ` : ''}
            `;
            errEl.classList.remove('hidden');
          }
        }
      });
    };

    renderForm();
  }

  openChangelogModal() {
    let releases = getReleases();

    const escHtml = (s = '') =>
      String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const tagLabel = (type) => {
      if (type === 'new') return 'New';
      if (type === 'fix') return 'Fix';
      return 'Improved';
    };

    const renderModal = (refreshing = false) => {
      const latestVer = releases[0]?.version || getLatestVersion();
      const releasesHtml = releases.map((rel, idx) => `
        <div class="changelog-release">
          <div class="changelog-release-head">
            <div style="display:flex;align-items:center;gap:6px">
              <span class="changelog-ver-pill">v${escHtml(rel.version)}</span>
              ${idx === 0 ? '<span class="changelog-latest-tag">Latest</span>' : ''}
            </div>
            <div style="display:flex;align-items:center;gap:8px">
              <span class="changelog-date">${escHtml(rel.date)}</span>
              ${rel.url ? `<a href="${escHtml(rel.url)}" target="_blank" rel="noopener" style="font-size:11px;color:var(--text-2);text-decoration:none" title="View release on GitHub">↗</a>` : ''}
            </div>
          </div>
          <h4 class="changelog-release-title">${escHtml(rel.title)}</h4>
          <ul class="changelog-items">
            ${(rel.items || []).map((item) => `
              <li>
                <span class="changelog-tag ${escHtml(item.type || 'improved')}">${tagLabel(item.type)}</span>
                <span>${escHtml(item.text)}</span>
              </li>
            `).join('')}
          </ul>
        </div>
      `).join('');

      this.openModal({
        title: `What’s New in VeloForge (v${latestVer})`,
        bodyHtml: `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;font-size:11px;color:var(--text-2)">
            <span>${refreshing ? 'Checking for new releases…' : 'Major updates & rider-facing release highlights'}</span>
            <button type="button" class="btn btn-ghost btn-sm" id="cl-btn-refresh" ${refreshing ? 'disabled' : ''} style="border:none;padding:2px 6px;font-size:11px;color:var(--accent)">↻ Refresh</button>
          </div>
          <div class="changelog-list">${releasesHtml}</div>
        `,
        footerButtons: [
          {
            label: 'All Releases ↗',
            className: 'btn btn-ghost',
            onClick: () => window.open(getGitHubReleasesUrl(), '_blank', 'noopener'),
          },
          {
            label: '💬 Send Feedback',
            className: 'btn btn-ghost',
            onClick: () => this.openFeedbackModal('feature'),
          },
          {
            label: 'Done',
            className: 'btn btn-primary',
            onClick: () => this.closeModal(),
          },
        ],
      });

      document.getElementById('cl-btn-refresh')?.addEventListener('click', () => refresh(true));
    };

    const refresh = async (force = false) => {
      if (force) renderModal(true);
      const res = await fetchReleases({ force });
      releases = res.releases || getReleases();
      markChangelogSeen(releases[0]?.version);
      this._updateVersionChrome();
      if (!document.getElementById('modal-backdrop')?.classList.contains('hidden')) {
        renderModal(false);
      }
    };

    markChangelogSeen(releases[0]?.version);
    this._updateVersionChrome();
    renderModal(false);
    refresh(false);
  }

  _updateVersionChrome() {
    const lbl = document.getElementById('version-chip-label');
    const dot = document.getElementById('version-new-dot');
    if (lbl) lbl.textContent = `v${getLatestVersion()}`;
    if (dot) dot.classList.toggle('hidden', !hasUnreadChangelog());
  }

  _updateAccountChrome() {
    const btn = document.getElementById('sidebar-account-btn');
    const dot = document.getElementById('sidebar-account-dot');
    const lbl = document.getElementById('sidebar-account-label');
    if (!btn || !dot || !lbl) return;
    if (this.cloud.isSignedIn) {
      btn.classList.add('signed-in');
      dot.className = 'dot on';
      lbl.textContent = this.cloud.syncing ? 'Syncing…' : this.cloud.displayName;
      btn.title = `Signed in as ${this.cloud.user.email} — click to manage sync in Settings`;
    } else {
      btn.classList.remove('signed-in');
      dot.className = 'dot';
      lbl.textContent = 'Sign In / Sync';
      btn.title = 'Sign in or create a free account to sync settings, workouts, routes & rides across devices';
    }
  }

  // ---- Chrome, Pills, Modal & Toasts ----
  _onDeviceStatusChange(status) {
    this._updateChrome(status);
    if (this.currentView === 'home') this.views.home.render();
    if (this.currentView === 'ride') this.views.ride.render();
    if (this.currentView === 'sensors') this.views.sensors.render();
  }

  _updateChrome(status = this.devices.getStatus()) {
    document.getElementById('sidebar-ftp-chip').textContent = `FTP: ${this.settings.ftp} W`;
    this._updateAccountChrome();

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
  }

  _updateRecordingBadge() {
    const badge = document.getElementById('topbar-rec-badge');
    const timeEl = document.getElementById('topbar-rec-time');
    badge.classList.toggle('hidden', !this.ride.active);
    if (this.ride.active) {
      timeEl.textContent = `${this.ride.paused ? 'PAUSED ' : ''}${formatDuration(this.ride.elapsedSec)}`;
    }
  }

  openModal({ title, bodyHtml, footerButtons = [], onClose = null }) {
    if (this._onModalClose) {
      const prev = this._onModalClose;
      this._onModalClose = null;
      try { prev(); } catch {}
    }
    this._onModalClose = typeof onClose === 'function' ? onClose : null;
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
    if (this._onModalClose) {
      const cb = this._onModalClose;
      this._onModalClose = null;
      try { cb(); } catch {}
    }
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
