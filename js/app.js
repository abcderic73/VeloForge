// ============================================================================
// VeloForge Main Application Controller
// ============================================================================

import {
  BUILTIN_WORKOUTS,
  DEFAULT_CONTROLLER_BUTTON_MAP,
  DEFAULT_SETTINGS,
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
  estimateFtpFromRide,
  computeWeeklySummary,
  formatDuration,
  formatElevation,
} from './utils/metrics.js';
import { audioCues } from './utils/audio.js';
import { wakeLock } from './utils/wakelock.js';
import { downloadFit } from './export/fit.js';
import { downloadTcx } from './export/tcx.js';
import { StravaClient } from './integrations/strava.js';
import { IntervalsClient, formatLocalDateYmd } from './integrations/intervals.js';
import { CloudSyncClient } from './integrations/firebaseSync.js';
import { AiCoachClient } from './integrations/aiCoach.js';
import {
  getLatestVersion,
  fetchReleases,
  hasUnreadChangelog,
} from './changelog.js';
import { handleDesktopOAuthRelay, initDesktopBridge, checkDesktopUpdate } from './desktopBridge.js';
import { initMobileBridge } from './mobileBridge.js';
import { initPwa, triggerPwaInstall, openAndroidBetaModal } from './pwa.js';
import {
  openEditNameModal,
  openControllerMappingModal,
  openAuthModal,
  openFeedbackModal,
  openChangelogModal,
  openEditRideModal,
  openWindowsDownloadModal,
  openDeleteAccountModal,
} from './ui/modals.js';
import { MiniHudController } from './ui/miniHud.js';

import { HomeView } from './ui/homeView.js';
import { RideView } from './ui/rideView.js';
import { PlanView } from './ui/planView.js';
import { WorkoutsView } from './ui/workoutsView.js';
import { RoutesView } from './ui/routesView.js';
import { BuilderView } from './ui/builderView.js';
import { HistoryView } from './ui/historyView.js';
import { SensorsView } from './ui/sensorsView.js';
import { SettingsView } from './ui/settingsView.js';
import { computePmcSeries, computeRideCompliance } from './training/pmc.js';
import {
  normalizeProgressionLevels,
  seedProgressionLevelsFromRides,
  updateProgressionLevels,
  getWorkoutSummaryFast,
} from './training/progression.js';
import {
  generateTrainingPlan,
  adaptPlanAfterRide,
  adaptSingleSession,
} from './training/planEngine.js';

const BOOT_SPLASH_STARTED_AT = typeof performance !== 'undefined' ? performance.now() : Date.now();
const BOOT_SPLASH_MIN_MS = 2400;
const BOOT_SPLASH_REDUCED_MOTION_MS = 600;
const BOOT_SPLASH_FADE_MS = 480;

const VIEW_TITLES = {
  home: 'Home',
  ride: 'Ride Dashboard',
  plan: 'Adaptive Training Plan',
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
    lapBreaks: [],      // [{ sec, trigger: 'workout'|'manual', label }]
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
    this.trainingPlans = [];
    this.trainingProfile = null;
    this.activePlanSessionId = null;
    this.ride = createEmptyRide();
    this.lastRouteSpeedKmh = null;
    this.strava = new StravaClient();
    this.intervals = new IntervalsClient();
    this.intervalsPlan = this.intervals.cachedPlan;
    this.intervalsSyncing = false;
    this.intervalsSyncError = null;
    this.externalActivities = [];
    this.externalNeedsReconnect = { strava: false, intervals: false };
    this.stravaHistoryTruncated = false;
    this.externalSyncing = false;
    this.desktopUpdateInfo = null;
    this._desktopUpdateDismissed = false;
    this._zeroEffortSec = 0;
    this._autoPaused = false;
    this._lastSyncedUid = null;
    this.cloud = new CloudSyncClient({
      onAuthChange: (user) => this._onCloudAuthChange(user),
      onSyncStateChange: () => {
        this._updateAccountChrome();
        if (this.currentView === 'settings') this.views.settings.render();
      },
    });
    this.aiCoach = new AiCoachClient({
      getIdToken: () => this.cloud.getIdToken(),
      getUserUid: () => this.cloud.user?.uid || null,
      onQuotaChange: () => {
        if (['plan', 'builder', 'history', 'settings'].includes(this.currentView)) {
          this.views[this.currentView].render();
        }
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
    this.sidebarCollapsed = (() => {
      try { return localStorage.getItem('veloforge_sidebar_collapsed') === '1'; } catch { return false; }
    })();
    this.rideFocus = false;
    this.cockpitMenuOpen = false;
    this._enteredFullscreenForCockpit = false;
    this._layoutChartTimer = null;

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
      onSegmentChange: ({ nextSegment }) => {
        if (this.ride.active && this.ride.elapsedSec > 0) {
          this.markLap('workout', nextSegment?.label || '', { silent: true });
        }
      },
      onRampEnd: (info) => this._onRampTestEnded(info),
      onComplete: () => {
        this.toast('Workout complete! Great job — click Finish & Save when ready.', 'success');
      },
    });

    this.miniHud = new MiniHudController(this);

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
      plan: new PlanView(document.getElementById('view-plan'), this),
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
    this._initMobileBridge();
    this._bindGlobalUI();
    this._initPwa();
    this.views.ride.mount();
    this._applyLayoutChrome();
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
          this.syncExternalActivities({ force: true, silent: true }).catch(() => {});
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
            this.syncExternalActivities({ force: true, silent: true }).catch(() => {});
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

    // Load cached external activities immediately and background-refresh for 7-day summary
    this._loadCachedExternalActivities();
    if (this.strava.isConnected || this.intervals.isConnected) {
      this.syncExternalActivities({ force: false, silent: true }).catch(() => {});
    }

    // Check if a newer Windows Desktop shell installer is available (non-blocking)
    if (window.veloforgeDesktop?.isDesktop) {
      checkDesktopUpdate().then((info) => {
        this.desktopUpdateInfo = info;
        if (info?.hasUpdate) {
          if (this.currentView === 'home') this.views.home.render();
          if (this.currentView === 'settings') this.views.settings.render();
        }
      }).catch(() => {});
    }

    // Initialize Firebase Auth & Cloud Sync in the background (non-blocking for offline PWA startup)
    this.cloud.init();

    // Dismiss standalone boot splash smoothly once initial view & local data are ready
    this._hideBootSplash();

    // Wire native Android Back gesture support in installed standalone app
    this._initStandaloneBackNav();

    // Check for an interrupted ride draft to offer crash/reload recovery
    if (!relayedToDesktop) {
      await this._checkForRecoverableRide();
    }

    // 1Hz background-tab-safe heartbeat loop for ride recording, workout engine, and rolling chart
    this._startHeartbeat();
  }

  _hideBootSplash() {
    window.veloforgeMobile?.hideSplash?.();
    const splash = document.getElementById('app-splash');
    if (!splash) return;

    const isStandalone =
      Boolean(window.veloforgeDesktop?.isDesktop) ||
      Boolean(window.veloforgeMobile?.isNative) ||
      Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches) ||
      window.navigator.standalone === true;
    if (!isStandalone) {
      splash.remove();
      return;
    }

    const prefersReducedMotion = Boolean(
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    );
    const minDisplayMs = prefersReducedMotion ? BOOT_SPLASH_REDUCED_MOTION_MS : BOOT_SPLASH_MIN_MS;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const remainingMs = Math.max(0, minDisplayMs - (now - BOOT_SPLASH_STARTED_AT));

    const dismiss = () => {
      requestAnimationFrame(() => {
        splash.classList.add('splash-hidden');
        setTimeout(() => splash.remove(), BOOT_SPLASH_FADE_MS);
      });
    };

    if (remainingMs > 0) {
      setTimeout(dismiss, remainingMs);
    } else {
      dismiss();
    }
  }

  _isCompactViewport() {
    return Boolean(window.matchMedia?.('(max-width: 820px)')?.matches);
  }

  _haptic(ms = 10) {
    try {
      if (window.matchMedia?.('(pointer: coarse)')?.matches && typeof navigator.vibrate === 'function') {
        navigator.vibrate(ms);
      }
    } catch {}
  }

  _initStandaloneBackNav() {
    // Native Capacitor handles the Android hardware Back button directly in mobileBridge.js
    if (window.veloforgeMobile?.isNative) return;
    if (!this._pwaInfo?.isStandalonePwa || this._backNavWired) return;
    this._backNavWired = true;
    try {
      history.replaceState({ vfView: this.currentView || 'home' }, '');
    } catch {}

    window.addEventListener('popstate', (ev) => {
      const modalBackdrop = document.getElementById('modal-backdrop');
      if (modalBackdrop && !modalBackdrop.classList.contains('hidden')) {
        this.closeModal();
        try { history.pushState({ vfView: this.currentView }, ''); } catch {}
        return;
      }
      if (this.cockpitMenuOpen) {
        this.closeCockpitMenu();
        try { history.pushState({ vfView: this.currentView }, ''); } catch {}
        return;
      }
      const targetView = ev.state?.vfView || 'home';
      if (targetView !== this.currentView && this.views[targetView]) {
        this.navigate(targetView, { fromPopState: true });
      } else if (this.currentView !== 'home') {
        this.navigate('home', { fromPopState: true });
      }
    });
  }

  async reloadAllFromDb() {
    try {
      const [settings, workouts, rides, routes, plans, trainingProfile] = await Promise.all([
        db.getSettings(),
        db.getWorkouts(),
        db.getRides(),
        db.getRoutes(),
        db.getPlans(),
        db.getTrainingProfile(),
      ]);
      this.settings = settings;
      this.customWorkouts = workouts;
      this.rides = rides;
      this.customRoutes = routes;
      this.trainingPlans = plans || [];
      this.trainingProfile = trainingProfile
        ? {
            ...trainingProfile,
            progressionLevels: normalizeProgressionLevels(trainingProfile.progressionLevels),
          }
        : {
            progressionLevels: seedProgressionLevelsFromRides(
              rides || [],
              [...(workouts || []), ...BUILTIN_WORKOUTS],
              { ftp: settings?.ftp || 250 }
            ),
            updatedAt: 0,
          };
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
      btn.addEventListener('click', () => {
        this._haptic(8);
        this.navigate(btn.dataset.view);
      });
    });

    // Mobile bottom navigation bar (phones & compact portrait screens <= 820px)
    document.querySelectorAll('.mobile-nav-btn[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._haptic(10);
        this.navigate(btn.dataset.view);
      });
    });

    // Quick simulator buttons
    const toggleSim = () => {
      this._haptic(10);
      this.devices.toggleSimulator();
      if (this._isCompactViewport() && this.cockpitMenuOpen) this.closeCockpitMenu();
      if (this.currentView === 'home') this.views.home.render();
      if (this.currentView === 'sensors') this.views.sensors.render();
      if (this.currentView === 'ride') this.views.ride.render();
    };
    document.getElementById('btn-quick-sim').addEventListener('click', toggleSim);
    document.getElementById('sidebar-sim-pill').addEventListener('click', toggleSim);

    // Light / Dark theme toggle
    document.getElementById('btn-theme-toggle').addEventListener('click', () => this.toggleTheme());

    // Collapsible Sidebar / Ride Cockpit / Mobile slide-over menu toggle
    document.getElementById('btn-sidebar-toggle')?.addEventListener('click', () => this.toggleSidebar());
    document.getElementById('sidebar-backdrop')?.addEventListener('click', () => this.closeCockpitMenu());
    window.matchMedia?.('(max-width: 820px)')?.addEventListener?.('change', () => {
      if (!this._isCompactViewport() && !this.rideFocus) this.cockpitMenuOpen = false;
      this._applyLayoutChrome();
    });

    // Keep unified Cockpit + Fullscreen state in sync if user presses Esc to exit browser fullscreen
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && this._enteredFullscreenForCockpit) {
        this._enteredFullscreenForCockpit = false;
        if (this.rideFocus) {
          this.rideFocus = false;
          this.cockpitMenuOpen = false;
          this._applyLayoutChrome();
          return;
        }
      }
      if (this.currentView === 'ride') this.views.ride.render({ forceCharts: true });
    });

    // Sidebar Account / Cloud Sync button
    const accountBtn = document.getElementById('sidebar-account-btn');
    if (accountBtn) {
      accountBtn.addEventListener('click', () => {
        if (this._isCompactViewport() && this.cockpitMenuOpen) this.closeCockpitMenu();
        if (this.cloud.isSignedIn) this.navigate('settings');
        else this.openAuthModal('signin');
      });
    }

    // Sidebar Feedback button
    const feedbackBtn = document.getElementById('sidebar-feedback-btn');
    if (feedbackBtn) {
      feedbackBtn.addEventListener('click', () => {
        if (this._isCompactViewport() && this.cockpitMenuOpen) this.closeCockpitMenu();
        this.openFeedbackModal();
      });
    }

    // Sidebar Version / Changelog button
    const changelogBtn = document.getElementById('btn-changelog');
    if (changelogBtn) {
      changelogBtn.addEventListener('click', () => {
        if (this._isCompactViewport() && this.cockpitMenuOpen) this.closeCockpitMenu();
        this.openChangelogModal();
      });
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
      if (e.key === 'Escape' && this.cockpitMenuOpen) {
        e.preventDefault();
        this.closeCockpitMenu();
        return;
      }
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        this.toggleSidebar();
        return;
      }
      if (this.currentView !== 'ride') return;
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
      } else if ((e.key === 'l' || e.key === 'L') && this.ride.active) {
        e.preventDefault();
        this.markLap('manual');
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

  async _handleDesktopOAuthRelay() {
    return handleDesktopOAuthRelay(this);
  }

  _initDesktopBridge() {
    initDesktopBridge(this);
  }

  _initMobileBridge() {
    try {
      initMobileBridge(this);
    } catch (err) {
      console.warn('[MobileBridge] Init error:', err);
    }
  }

  _initPwa() {
    initPwa(this);
  }

  async triggerPwaInstall() {
    return triggerPwaInstall(this);
  }

  openAndroidBetaModal() {
    openAndroidBetaModal(this);
  }

  _applyLayoutChrome() {
    const shell = document.getElementById('app-shell');
    const toggleBtn = document.getElementById('btn-sidebar-toggle');
    const focusActive = Boolean(this.rideFocus && this.currentView === 'ride');
    const compactDrawer = this._isCompactViewport();
    const useDrawer = focusActive || compactDrawer;
    const drawerOpen = Boolean(useDrawer && this.cockpitMenuOpen);
    const railActive = Boolean(this.sidebarCollapsed && !useDrawer);

    if (shell) {
      shell.classList.toggle('ride-focus', focusActive);
      shell.classList.toggle('menu-open', drawerOpen);
      shell.classList.toggle('sidebar-collapsed', railActive);
    }

    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', String(useDrawer ? drawerOpen : !railActive));
      toggleBtn.title = useDrawer
        ? (drawerOpen ? 'Close navigation menu' : 'Open navigation menu')
        : railActive
          ? 'Expand sidebar (B)'
          : 'Collapse sidebar to icon rail (B)';
    }

    // Re-measure HTML5 Canvas charts now and once the smooth sidebar transition settles
    const redraw = () => {
      if (this.currentView === 'ride') this.views.ride.render({ forceCharts: true });
      else if (this.currentView === 'history') this.views.history.render();
    };
    requestAnimationFrame(redraw);
    if (this._layoutChartTimer) clearTimeout(this._layoutChartTimer);
    this._layoutChartTimer = setTimeout(() => {
      this._layoutChartTimer = null;
      redraw();
    }, 270);
  }

  toggleSidebar() {
    // In Ride Cockpit mode or on compact mobile/phone screens, slide the navigation drawer open/closed
    if ((this.rideFocus && this.currentView === 'ride') || this._isCompactViewport()) {
      this._haptic(8);
      this.cockpitMenuOpen = !this.cockpitMenuOpen;
      this._applyLayoutChrome();
      return;
    }
    this.sidebarCollapsed = !this.sidebarCollapsed;
    try {
      localStorage.setItem('veloforge_sidebar_collapsed', this.sidebarCollapsed ? '1' : '0');
    } catch {}
    this._applyLayoutChrome();
  }

  closeCockpitMenu() {
    if (!this.cockpitMenuOpen) return;
    this.cockpitMenuOpen = false;
    this._applyLayoutChrome();
  }

  async setRideFocus(enabled, { fullscreen = false } = {}) {
    const next = Boolean(enabled);
    this.rideFocus = next;
    this.cockpitMenuOpen = false;
    this._applyLayoutChrome();

    if (next && fullscreen) {
      try {
        if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
          await document.documentElement.requestFullscreen();
          this._enteredFullscreenForCockpit = true;
        }
      } catch {
        // Fullscreen may be unavailable or blocked; Cockpit view remains active
      }
    } else if (!next && document.fullscreenElement) {
      this._enteredFullscreenForCockpit = false;
      try {
        await document.exitFullscreen();
      } catch {}
    } else if (!next) {
      this._enteredFullscreenForCockpit = false;
    }
  }

  async toggleCockpitFullscreen() {
    await this.setRideFocus(!this.rideFocus, { fullscreen: !this.rideFocus });
  }

  navigate(viewName, { fromPopState = false } = {}) {
    if (!this.views[viewName]) return;
    const prevView = this.currentView;
    this.currentView = viewName;
    this.cockpitMenuOpen = false;

    if (!fromPopState && this._pwaInfo?.isStandalonePwa && this._backNavWired && prevView !== viewName) {
      try {
        history.pushState({ vfView: viewName }, '');
      } catch {}
    }

    document.querySelectorAll('.nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === viewName);
    });
    document.querySelectorAll('.mobile-nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === viewName);
    });
    document.querySelectorAll('.view').forEach((v) => {
      v.classList.toggle('active', v.id === `view-${viewName}`);
    });
    document.getElementById('view-title').textContent = VIEW_TITLES[viewName] || 'VeloForge';

    this._applyLayoutChrome();

    if (this._isCompactViewport() && prevView !== viewName) {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }

    if (viewName === 'ride') this.views.ride.render({ forceCharts: true });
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
    if (this.miniHud?.isOpen) {
      this.miniHud.update();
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
      const hasPowerSource = Boolean(
        tel.powerSource ||
        status.trainer?.connected ||
        status.power?.connected ||
        status.simulatorRunning
      );
      wState = this.workoutEngine.tickSecond({
        power: p,
        cadence: cad,
        hasPowerSource,
      });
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

    // Active ride Auto-Pause & Auto-Resume (opt-in via Settings -> Ride Helpers)
    if (this.ride.active && this.settings.autoPause) {
      const pLive = Math.round(tel.power || 0);
      const cLive = Math.round(tel.cadence || 0);
      const isRouteCoasting = Boolean(this.routeEngine.hasRoute && this.routeEngine.getCurrentState()?.isCoasting);
      const isRampTestActiveStep = Boolean(this.workoutEngine.isInRampTestPhase);

      if (!this.ride.paused) {
        if (pLive <= 2 && cLive <= 2 && !isRouteCoasting && !isRampTestActiveStep) {
          this._zeroEffortSec += 1;
          if (this._zeroEffortSec >= 5) {
            this.ride.paused = true;
            this._autoPaused = true;
            this._lastTickWallMs = null;
            this._checkpointActiveRide(true);
            this._updateRecordingBadge();
            this.toast('Auto-paused (stopped pedaling) — start pedaling to resume.', 'info');
          }
        } else {
          this._zeroEffortSec = 0;
        }
      } else if (this._autoPaused && (pLive >= 15 || cLive >= 20)) {
        this._autoPaused = false;
        this._zeroEffortSec = 0;
        this.startOrResumeRide();
      }
    }

    // PowerMatch ERG offset smoothing (1Hz when enabled & both trainer + power meter connected)
    this.devices.updatePowerMatch();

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
    if (this.miniHud?.isOpen) {
      this.miniHud.update();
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
        ...(this.workoutEngine.isRampTest && this.workoutEngine.rampTestEnded ? {
          segments: this.workoutEngine.segments,
          rampTestEnded: true,
          rampEndReason: this.workoutEngine.rampEndReason,
          rampEstimatedFtp: this.workoutEngine.rampEstimatedFtp,
          rampPeak1mWatts: this.workoutEngine.rampPeak1mWatts,
        } : {}),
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
        ...(rt.velodrome ? {
          trackEventId: this.routeEngine.trackEventId,
          trackAeroId: this.routeEngine.trackAeroId,
          trackElapsedSec: this.routeEngine.trackElapsedSec,
          totalTrackDistanceM: this.routeEngine.totalTrackDistanceM,
          lapNumber: this.routeEngine.lapNumber,
          lapElapsedSec: this.routeEngine.lapElapsedSec,
          lapHistory: this.routeEngine.lapHistory.slice(-120),
          bestLap: this.routeEngine.bestLap,
          lastLap: this.routeEngine.lastLap,
        } : {}),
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
      this.workoutEngine.restoreDraftState(draft.workoutState);
      this.devices.mode = this.workoutEngine.ergEnabled ? 'erg' : this.devices.mode;
    } else if (draft.routeState) {
      const rs = draft.routeState;
      const route = this.getAllRoutes().find((rt) => rt.id === rs.routeId) || rs.route || null;
      if (route) {
        this.routeEngine.load(route, {
          gearboxPreset: rs.gearboxPreset || this.settings.virtualGearPreset || 'zwift-24',
          trainerDifficultyPct: rs.trainerDifficultyPct ?? this.settings.trainerDifficultyPct ?? 50,
          trackEventId: rs.trackEventId,
          trackAeroId: rs.trackAeroId,
        });
        this.routeEngine.distanceM = Math.max(0, Math.min(Number(rs.distanceM) || 0, route.totalDistanceM));
        this.routeEngine.elevationGainM = Number(rs.elevationGainM) || 0;
        this.routeEngine.currentSpeedMps = Number(rs.currentSpeedMps) || 0;
        this.routeEngine.loopRoute = Boolean(rs.loopRoute);
        this.routeEngine._lastElevationM = this.routeEngine.sampleAt(this.routeEngine.distanceM)?.ele ?? null;
        if (route.velodrome) {
          this.routeEngine.trackElapsedSec = Number(rs.trackElapsedSec) || 0;
          this.routeEngine.totalTrackDistanceM = Number(rs.totalTrackDistanceM) || 0;
          this.routeEngine.lapNumber = Math.max(1, Number(rs.lapNumber) || 1);
          this.routeEngine.lapElapsedSec = Number(rs.lapElapsedSec) || 0;
          this.routeEngine.lapHistory = Array.isArray(rs.lapHistory) ? rs.lapHistory : [];
          this.routeEngine.bestLap = rs.bestLap || null;
          this.routeEngine.lastLap = rs.lastLap || null;
        }

        const gb = this.routeEngine.gearbox;
        if ((gb.preset.style === 'sequential' || gb.preset.style === 'track') && typeof rs.seqIndex === 'number') {
          const maxIdx = (gb.preset.style === 'track' ? gb.preset.gears.length : gb.preset.ratios.length) - 1;
          gb.seqIndex = Math.max(0, Math.min(maxIdx, rs.seqIndex));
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
      this._zeroEffortSec = 0;
      this._autoPaused = false;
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
      if (this.settings.autoRideFocus !== false) {
        this.setRideFocus(true, { fullscreen: true });
      }
      this.toast('Ride started!', 'success');
    } else if (this.ride.paused) {
      this.ride.paused = false;
      this._autoPaused = false;
      this._zeroEffortSec = 0;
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
    this._autoPaused = false;
    this._zeroEffortSec = 0;
    this._lastTickWallMs = null;
    this._checkpointActiveRide(true);
    this._updateRecordingBadge();
    this.views.ride.render();
  }

  markLap(trigger = 'manual', label = '', { silent = false } = {}) {
    if (!this.ride.active || this.ride.elapsedSec <= 0) return;
    if (!Array.isArray(this.ride.lapBreaks)) this.ride.lapBreaks = [];
    const lastBreak = this.ride.lapBreaks[this.ride.lapBreaks.length - 1];
    if (lastBreak && this.ride.elapsedSec - lastBreak.sec < 2) return;

    this.ride.lapBreaks.push({
      sec: this.ride.elapsedSec,
      trigger: trigger === 'workout' ? 'workout' : 'manual',
      label: String(label || '').trim(),
    });
    const lapNum = this.ride.lapBreaks.length + 1;
    if (!silent) {
      audioCues.countdownTick();
      this.toast(`🏁 Lap ${lapNum} started (${formatDuration(this.ride.elapsedSec)})`, 'info');
    }
    if (this.currentView === 'ride') this.views.ride.render({ forceCharts: false });
  }

  _buildFinalLaps(r, activeWorkout = null) {
    const total = Math.max(1, r.elapsedSec || (r.samples?.length || 1));
    const breaks = (Array.isArray(r.lapBreaks) ? r.lapBreaks : [])
      .filter((b) => b && b.sec > 0 && b.sec < total)
      .sort((a, b) => a.sec - b.sec);
    if (breaks.length === 0) return [];

    const firstLabel = activeWorkout
      ? (this.workoutEngine.segments?.[0]?.label || 'Warmup')
      : 'Lap 1';
    const laps = [];
    let cursor = 0;
    let curLabel = firstLabel;
    let curTrigger = activeWorkout ? 'workout' : 'manual';

    for (const b of breaks) {
      if (b.sec > cursor) {
        laps.push({
          startSec: cursor,
          endSec: b.sec,
          trigger: curTrigger,
          label: curLabel || `Lap ${laps.length + 1}`,
        });
        cursor = b.sec;
        curTrigger = b.trigger || 'manual';
        curLabel = b.label || `Lap ${laps.length + 1}`;
      }
    }
    if (total > cursor) {
      laps.push({
        startSec: cursor,
        endSec: total,
        trigger: curTrigger,
        label: curLabel || `Lap ${laps.length + 1}`,
      });
    }
    return laps;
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
    const ftpSuggestion = !isSimulated
      ? estimateFtpFromRide(
          { title: defaultTitle, samples: this.ride.samples },
          { workout: this.workoutEngine.workout, currentFtp: this.settings.ftp || 250 }
        )
      : null;

    let selectedRpe = null;
    const rpeLabelText = (val) => {
      if (!val) return 'Optional — helps adapt your plan';
      if (val <= 3) return `${val}/10 • Easy`;
      if (val <= 6) return `${val}/10 • Moderate`;
      if (val <= 8) return `${val}/10 • Hard`;
      return `${val}/10 • Very Hard / All-Out`;
    };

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
        ${!isSimulated ? `
          <div class="rpe-picker" aria-label="Perceived effort rating">
            <div class="rpe-picker-head">
              <span style="font-size:12px;font-weight:700;color:var(--text-0)">How hard did this ride feel? (RPE)</span>
              <span id="modal-rpe-label" style="font-size:11.5px;color:var(--text-2)">${rpeLabelText(null)}</span>
            </div>
            <div class="rpe-grid">
              ${Array.from({ length: 10 }, (_, i) => i + 1).map((n) => `
                <button type="button" class="rpe-btn" data-modal-rpe="${n}">${n}</button>
              `).join('')}
            </div>
            <div class="rpe-legend">
              <span>1–3 Easy</span>
              <span>4–6 Moderate</span>
              <span>7–8 Hard</span>
              <span>9–10 All-Out</span>
            </div>
          </div>
        ` : ''}
        ${ftpSuggestion && ftpSuggestion.estimatedFtp !== this.settings.ftp ? `
          <label style="display:flex;align-items:flex-start;gap:9px;margin-top:14px;padding:10px 12px;border-radius:8px;background:rgba(34,197,94,0.12);border:1px solid rgba(34,197,94,0.38);font-size:12.5px;cursor:pointer;line-height:1.4">
            <input type="checkbox" id="modal-update-ftp" ${ftpSuggestion.isExplicitTest || ftpSuggestion.isBreakthrough ? 'checked' : ''} style="accent-color:#22c55e;margin-top:2px" />
            <span>
              <strong style="color:var(--text-0)">⚡ ${ftpSuggestion.isBreakthrough ? 'New FTP Detected' : 'FTP Test Result'}: Update FTP ${this.settings.ftp} W → ${ftpSuggestion.estimatedFtp} W</strong><br/>
              <span style="color:var(--text-2);font-size:11.5px">Based on ${ftpSuggestion.basis}</span>
            </span>
          </label>
        ` : ''}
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
            const shouldUpdateFtp = Boolean(ftpSuggestion && document.getElementById('modal-update-ftp')?.checked);
            await this._saveCurrentRide(title, {
              uploadToStrava,
              uploadToIntervals,
              newFtp: shouldUpdateFtp ? ftpSuggestion.estimatedFtp : null,
              rpe: selectedRpe,
            });
            this.closeModal();
          },
        },
      ],
    });

    document.querySelectorAll('[data-modal-rpe]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.modalRpe);
        selectedRpe = selectedRpe === val ? null : val;
        document.querySelectorAll('[data-modal-rpe]').forEach((b) => {
          b.classList.toggle('active', Number(b.dataset.modalRpe) === selectedRpe);
        });
        const lbl = document.getElementById('modal-rpe-label');
        if (lbl) lbl.textContent = rpeLabelText(selectedRpe);
      });
    });
  }

  async _saveCurrentRide(title, { uploadToStrava = false, uploadToIntervals = false, newFtp = null, rpe = null } = {}) {
    const r = this.ride;
    const activeWorkout = this.workoutEngine.workout;
    const activePlanSessionId = this.activePlanSessionId || null;
    const laps = this._buildFinalLaps(r, activeWorkout);
    const baseRide = {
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
      planSessionId: activePlanSessionId,
      routeId: this.routeEngine.route?.id || null,
      elevationGainM: Math.round(this.routeEngine.hasRoute ? this.routeEngine.elevationGainM : r.elevationGainM),
      simulated: Boolean(r.usedSimulator),
      laps,
      rpe: rpe >= 1 && rpe <= 10 ? rpe : null,
      notes: '',
      updatedAt: Date.now(),
      samples: r.samples,
    };
    const compliance = computeRideCompliance(baseRide, activeWorkout, this.settings.ftp || 250);
    const saved = { ...baseRide, compliance };

    await db.saveRide(saved);
    await db.clearActiveRideDraft().catch(() => {});
    this.rides = await db.getRides();
    if (this.cloud.isSignedIn) {
      this.cloud.pushRide(saved).catch((err) => console.warn('[CloudSync] Ride push failed:', err));
    }
    if (newFtp && Number.isFinite(newFtp) && newFtp >= 50 && newFtp <= 700 && newFtp !== this.settings.ftp) {
      await this.updateSettings({ ftp: Math.round(newFtp) });
    }
    let adaptationSummary = null;
    if (!saved.simulated) {
      adaptationSummary = await this._processPostRideAdaptation(saved, activeWorkout);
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

    if (adaptationSummary?.message) {
      setTimeout(() => this.toast(adaptationSummary.message, 'info'), 900);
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
    this.externalNeedsReconnect.strava = false;
    this.stravaHistoryTruncated = false;
    this._loadCachedExternalActivities();
    if (this.currentView === 'home') this.views.home.render();
    if (this.currentView === 'history') this.views.history.render();
    if (this.currentView === 'plan') this.views.plan.render();
    this.toast('Disconnected from Strava.', 'info');
  }

  // ---- External Activity History (Strava #1 + Intervals.icu for Totals & PMC) ----
  _loadCachedExternalActivities() {
    const stravaCache = this.strava.isConnected ? this.strava.getCachedRecentActivities() : null;
    const icuCache = this.intervals.isConnected ? this.intervals.getCachedRecentActivities() : null;
    this.stravaHistoryTruncated = Boolean(stravaCache?.truncated);
    // Strava is the #1 external source; Intervals.icu fills any gaps & enriches missing TSS/elevation
    this.externalActivities = [
      ...(stravaCache?.activities || []),
      ...(icuCache?.activities || []),
    ];
  }

  async syncExternalActivities({ force = false, silent = true, days = 735 } = {}) {
    if (this.externalSyncing) return;
    if (!this.strava.isConnected && !this.intervals.isConnected) {
      this.externalActivities = [];
      this.stravaHistoryTruncated = false;
      return;
    }

    this.externalSyncing = true;
    if (this.currentView === 'home') this.views.home.render();
    if (this.currentView === 'history') this.views.history.render();

    try {
      const [stravaRes, icuRes] = await Promise.all([
        this.strava.isConnected
          ? this.strava.fetchRecentActivities({ days, ftp: this.settings.ftp || 250, force })
          : Promise.resolve({ activities: [], truncated: false }),
        this.intervals.isConnected
          ? this.intervals.fetchRecentActivities({ days, force })
          : Promise.resolve({ activities: [] }),
      ]);

      this.externalNeedsReconnect = {
        strava: Boolean(stravaRes?.needsReconnect),
        intervals: Boolean(icuRes?.needsReconnect),
      };
      this.stravaHistoryTruncated = Boolean(stravaRes?.truncated);

      // Strava listed first as the #1 external source; Intervals.icu supplements gaps & enriches TSS
      this.externalActivities = [
        ...(stravaRes?.activities || []),
        ...(icuRes?.activities || []),
      ];

      if (!silent) {
        const extCount = this.externalActivities.length;
        this.toast(
          extCount > 0
            ? `Synced ${extCount} ride${extCount === 1 ? '' : 's'} from connected services.`
            : 'Ride totals are up to date.',
          'success'
        );
      }
    } finally {
      this.externalSyncing = false;
      if (this.currentView === 'home') this.views.home.render();
      if (this.currentView === 'plan') this.views.plan.render();
      if (this.currentView === 'history') this.views.history.render();
    }
  }

  getWeeklySummary() {
    return computeWeeklySummary({
      localRides: this.rides || [],
      externalActivities: this.externalActivities || [],
      ftp: this.settings.ftp || 250,
      days: 7,
    });
  }

  // ---- Adaptive Training Engine (PMC, Progression Levels & Training Plans) ----
  getPmcData(days = 90) {
    return computePmcSeries({
      localRides: this.rides || [],
      externalActivities: this.externalActivities || [],
      ftp: this.settings.ftp || 250,
      days,
    });
  }

  getTrainingProfile() {
    if (!this.trainingProfile) {
      this.trainingProfile = {
        progressionLevels: seedProgressionLevelsFromRides(
          this.rides || [],
          this.getAllWorkouts(),
          { ftp: this.settings.ftp || 250 }
        ),
        updatedAt: 0,
      };
    }
    return {
      ...this.trainingProfile,
      progressionLevels: normalizeProgressionLevels(this.trainingProfile.progressionLevels),
    };
  }

  async saveTrainingProfile(profile) {
    const next = {
      ...profile,
      progressionLevels: normalizeProgressionLevels(profile?.progressionLevels),
      updatedAt: Date.now(),
    };
    this.trainingProfile = next;
    await db.saveTrainingProfile(next);
    if (this.cloud.isSignedIn) {
      this.cloud.pushTrainingProfile(next).catch((err) => console.warn('[CloudSync] Training profile push failed:', err));
    }
    return next;
  }

  async recalculateTrainingProfile() {
    const pmc = this.getPmcData(90);
    const levels = seedProgressionLevelsFromRides(
      this.rides || [],
      this.getAllWorkouts(),
      { ftp: this.settings.ftp || 250 }
    );
    await this.saveTrainingProfile({
      progressionLevels: levels,
      ctl: pmc.current.ctl,
      atl: pmc.current.atl,
      tsb: pmc.current.tsb,
      lastPmcDate: pmc.current.date,
    });
    this.toast('Progression Levels recalculated from your recent ride history.', 'success');
  }

  getActiveTrainingPlan() {
    return (this.trainingPlans || []).find((p) => p && p.status === 'active') || null;
  }

  /**
   * Unified resolver for Today's Planned Workout on Home & Ride Dashboard.
   * Respects user's settings.planSource ('auto' | 'veloforge' | 'intervals' | 'off').
   */
  getActiveTodaysPlannedWorkout() {
    const pref = this.settings.planSource || 'auto';
    if (pref === 'off') return null;

    const todayYmd = formatLocalDateYmd(new Date());

    const getVeloForgeToday = () => {
      if (this.settings.planShowTodayBanner === false) return null;
      const plan = this.getActiveTrainingPlan();
      if (!plan || !Array.isArray(plan.sessions)) return null;
      const session = plan.sessions.find(
        (s) => s.date === todayYmd && s.status !== 'completed' && s.status !== 'skipped'
      );
      if (!session) return null;
      const workout = this.getAllWorkouts().find((w) => w.id === session.workoutId) || null;
      if (!workout) return null;
      return {
        source: 'veloforge',
        workout,
        plan,
        session,
        notes: session.adaptationReason || session.rationale || '',
      };
    };

    const getIntervalsToday = () => {
      if (!this.intervals.isConnected || this.settings.intervalsShowTodayBanner === false) return null;
      const workout = this.getTodaysPlannedWorkouts().find((w) => !this.isIntervalsWorkoutCompleted(w)) || null;
      if (!workout) return null;
      return {
        source: 'intervals',
        workout,
        plan: null,
        session: null,
        notes: workout.coachNotes || '',
      };
    };

    if (pref === 'veloforge') return getVeloForgeToday();
    if (pref === 'intervals') return getIntervalsToday();
    // 'auto': VeloForge Plan takes priority when active & scheduled today, else Intervals.icu
    return getVeloForgeToday() || getIntervalsToday();
  }

  async createAdaptiveTrainingPlan(goalInput) {
    const pmc = this.getPmcData(90);
    const profile = this.getTrainingProfile();

    // Archive any previously active plans cleanly
    for (const old of this.trainingPlans || []) {
      if (old.status === 'active') {
        const archived = { ...old, status: 'archived', updatedAt: Date.now() };
        await db.savePlan(archived);
        if (this.cloud.isSignedIn) {
          this.cloud.pushPlan(archived).catch(() => {});
        }
      }
    }

    const plan = generateTrainingPlan(goalInput, {
      workouts: this.getAllWorkouts(),
      progressionLevels: profile.progressionLevels,
      pmc,
      ftp: this.settings.ftp || 250,
      startDate: formatLocalDateYmd(new Date()),
    });

    await db.savePlan(plan);
    this.trainingPlans = await db.getPlans();
    if (this.cloud.isSignedIn) {
      this.cloud.pushPlan(plan).catch((err) => console.warn('[CloudSync] Plan push failed:', err));
    }
    this.toast(`Created "${plan.name}" (${plan.sessions.length} adaptive workouts)!`, 'success');
    return plan;
  }

  async deleteTrainingPlan(planId) {
    const deletedAt = Date.now();
    await db.deletePlan(planId);
    await db.recordCloudTombstone('plans', planId, deletedAt);
    this.trainingPlans = await db.getPlans();
    if (this.cloud.isSignedIn) {
      this.cloud.deletePlan(planId, deletedAt).catch((err) => console.warn('[CloudSync] Plan delete failed:', err));
    }
    this.toast('Training plan deleted.', 'info');
  }

  async adaptPlanSession(planId, sessionId, opts = {}) {
    const plan = (this.trainingPlans || []).find((p) => p.id === planId);
    if (!plan) return null;
    const { plan: updatedPlan, session } = adaptSingleSession(plan, sessionId, {
      ...opts,
      workouts: this.getAllWorkouts(),
      ftp: this.settings.ftp || 250,
    });
    if (!session) return null;

    await db.savePlan(updatedPlan);
    this.trainingPlans = await db.getPlans();
    if (this.cloud.isSignedIn) {
      this.cloud.pushPlan(updatedPlan).catch((err) => console.warn('[CloudSync] Plan update push failed:', err));
    }
    if (opts.mode === 'skip') {
      this.toast(`Skipped "${session.workoutName}".`, 'info');
    } else if (opts.mode === 'restore') {
      this.toast(`Restored "${session.workoutName}".`, 'info');
    } else {
      this.toast(`Adapted session to "${session.workoutName}" (Lvl ${Number(session.targetLevel || 0).toFixed(1)}).`, 'success');
    }
    return updatedPlan;
  }

  startPlannedSession(plan, sessionId) {
    const session = plan?.sessions?.find((s) => s.id === sessionId);
    if (!session) return;
    const workout = this.getAllWorkouts().find((w) => w.id === session.workoutId);
    if (!workout) {
      this.toast('Could not find that workout in your library.', 'error');
      return;
    }
    this.loadWorkoutAndGoToRide(workout);
    if (!this.ride.active) {
      this.activePlanSessionId = session.id;
    }
  }

  async _processPostRideAdaptation(savedRide, workout = null) {
    const pmc = this.getPmcData(90);
    const curProfile = this.getTrainingProfile();
    const prog = updateProgressionLevels(curProfile.progressionLevels, {
      workout,
      ride: savedRide,
      rpe: savedRide.rpe,
      compliance: savedRide.compliance,
      ftp: savedRide.ftpUsed || this.settings.ftp || 250,
    });

    await this.saveTrainingProfile({
      ...curProfile,
      progressionLevels: prog.levels,
      ctl: pmc.current.ctl,
      atl: pmc.current.atl,
      tsb: pmc.current.tsb,
      lastPmcDate: pmc.current.date,
    });

    const parts = [];
    if (prog.changed && prog.category) {
      const sign = prog.delta > 0 ? '+' : '';
      parts.push(`${prog.category} Level ${prog.previousLevel.toFixed(1)} → ${prog.newLevel.toFixed(1)} (${sign}${prog.delta.toFixed(1)})`);
    }

    const activePlan = this.getActiveTrainingPlan();
    if (activePlan) {
      const { plan: updatedPlan, matchedSession, adaptations } = adaptPlanAfterRide(activePlan, {
        ride: savedRide,
        workout,
        rpe: savedRide.rpe,
        compliance: savedRide.compliance,
        pmc,
        progressionLevels: prog.levels,
        workouts: this.getAllWorkouts(),
        ftp: this.settings.ftp || 250,
      });

      if (matchedSession || adaptations.length > 0) {
        await db.savePlan(updatedPlan);
        this.trainingPlans = await db.getPlans();
        if (this.cloud.isSignedIn) {
          this.cloud.pushPlan(updatedPlan).catch((err) => console.warn('[CloudSync] Adapted plan push failed:', err));
        }
      }

      if (adaptations.length > 0) {
        parts.push(`Adapted next workout → "${adaptations[0].newWorkoutName}"`);
      } else if (matchedSession) {
        parts.push('Plan session marked complete ✓');
      }
    }

    return {
      progression: prog,
      message: parts.length ? `Adaptive Coach: ${parts.join(' • ')}` : '',
    };
  }

  // ---- Phase 3: AI Coach (Cloudflare Worker + Gemini) ----
  async generateAiWorkout(prompt) {
    if (!this.cloud.isSignedIn) {
      this.openAuthModal('signin');
      throw new Error('Sign in to your free VeloForge account to use AI Coach.');
    }
    const pmc = this.getPmcData(30);
    const profile = this.getTrainingProfile();
    return this.aiCoach.generateWorkout({
      prompt,
      ftp: this.settings.ftp || 250,
      progressionLevels: profile.progressionLevels,
      pmc: pmc.current,
    });
  }

  async askAiCoachAdaptWeek(message) {
    if (!this.cloud.isSignedIn) {
      this.openAuthModal('signin');
      throw new Error('Sign in to your free VeloForge account to use AI Coach.');
    }
    const plan = this.getActiveTrainingPlan();
    if (!plan) {
      throw new Error('Create a training plan first so AI Coach can adapt your upcoming week.');
    }
    const pmc = this.getPmcData(30);
    const profile = this.getTrainingProfile();
    return this.aiCoach.adaptWeek({
      message,
      plan,
      pmc: pmc.current,
      progressionLevels: profile.progressionLevels,
      workouts: this.getAllWorkouts(),
      ftp: this.settings.ftp || 250,
    });
  }

  async applyAiWeekAdaptations(planId, changes = []) {
    const plan = (this.trainingPlans || []).find((p) => p.id === planId);
    if (!plan || !Array.isArray(changes) || changes.length === 0) return null;

    const allWorkouts = this.getAllWorkouts();
    let workingPlan = plan;
    let applied = 0;

    for (const ch of changes) {
      if (ch.action === 'add' && ch.date && ch.workoutId) {
        const w = allWorkouts.find((x) => x.id === ch.workoutId);
        if (!w) continue;
        const existingOnDate = (workingPlan.sessions || []).find((s) => s.date === ch.date);
        if (existingOnDate) {
          const res = adaptSingleSession(workingPlan, existingOnDate.id, {
            mode: 'swap',
            swapWorkout: w,
            workouts: allWorkouts,
            ftp: this.settings.ftp || 250,
          });
          if (res.session) {
            res.session.adaptationReason = ch.reason || 'Added by AI Coach.';
            workingPlan = {
              ...res.plan,
              sessions: res.plan.sessions.map((s) => (s.id === existingOnDate.id ? res.session : s)),
            };
            applied++;
          }
        } else {
          const stats = getWorkoutSummaryFast(w, this.settings.ftp || 250);
          // Match week & phase of nearest session in plan
          const sorted = [...(workingPlan.sessions || [])].sort((a, b) => a.date.localeCompare(b.date));
          const refSess = sorted.find((s) => s.date >= ch.date) || sorted[sorted.length - 1] || null;
          const newSession = {
            id: `sess-${ch.date}`,
            date: ch.date,
            week: refSess?.week || 1,
            phase: refSess?.phase || 'Base',
            isRecoveryWeek: Boolean(refSess?.isRecoveryWeek),
            focus: w.category || 'Custom',
            targetLevel: Number(w.level || 0),
            workoutId: w.id,
            workoutName: w.name,
            targetDurationSec: stats.duration || 2400,
            targetTss: stats.tss || 0,
            targetIf: Number((stats.ifactor || 0).toFixed(2)),
            status: 'adapted',
            completedRideId: null,
            rationale: ch.reason || 'Added by AI Coach.',
            adaptationReason: ch.reason || 'Added by AI Coach.',
          };
          const mergedSessions = [...(workingPlan.sessions || []), newSession].sort((a, b) =>
            a.date.localeCompare(b.date)
          );
          workingPlan = {
            ...workingPlan,
            sessions: mergedSessions,
            updatedAt: Date.now(),
          };
          applied++;
        }
      } else if (ch.action === 'swap' && ch.workoutId) {
        const w = allWorkouts.find((x) => x.id === ch.workoutId);
        if (!w) continue;
        const res = adaptSingleSession(workingPlan, ch.sessionId, {
          mode: 'swap',
          swapWorkout: w,
          workouts: allWorkouts,
          ftp: this.settings.ftp || 250,
        });
        if (res.session) {
          res.session.adaptationReason = ch.reason || 'Adapted by AI Coach.';
          workingPlan = {
            ...res.plan,
            sessions: res.plan.sessions.map((s) => (s.id === ch.sessionId ? res.session : s)),
          };
          applied++;
        }
      } else if (ch.action === 'skip' || ch.action === 'restore') {
        const res = adaptSingleSession(workingPlan, ch.sessionId, {
          mode: ch.action,
          workouts: allWorkouts,
          ftp: this.settings.ftp || 250,
        });
        if (res.session) {
          if (ch.reason && ch.action === 'skip') res.session.adaptationReason = ch.reason;
          workingPlan = {
            ...res.plan,
            sessions: res.plan.sessions.map((s) => (s.id === ch.sessionId ? res.session : s)),
          };
          applied++;
        }
      }
    }

    if (applied > 0) {
      await db.savePlan(workingPlan);
      this.trainingPlans = await db.getPlans();
      if (this.cloud.isSignedIn) {
        this.cloud.pushPlan(workingPlan).catch((err) => console.warn('[CloudSync] AI adapted plan push failed:', err));
      }
      this.toast(`Applied ${applied} AI Coach adjustment${applied === 1 ? '' : 's'} to your plan!`, 'success');
    }
    return workingPlan;
  }

  async generateRideDebrief(rideId) {
    if (!this.cloud.isSignedIn) {
      this.openAuthModal('signin');
      throw new Error('Sign in to your free VeloForge account to use AI Coach.');
    }
    const ride = this.rides.find((r) => r.id === rideId);
    if (!ride) throw new Error('Ride not found.');
    if (ride.simulated) throw new Error('Coach Debrief is available for real trainer/outdoor rides.');

    const workout = ride.workoutId
      ? this.getAllWorkouts().find((w) => w.id === ride.workoutId) || null
      : null;
    const pmc = this.getPmcData(30);
    const { debrief } = await this.aiCoach.debriefRide({
      ride,
      workout,
      ftp: ride.ftpUsed || this.settings.ftp || 250,
      pmc: pmc.current,
    });

    const updated = {
      ...ride,
      coachDebrief: debrief,
      updatedAt: Date.now(),
    };
    await db.saveRide(updated);
    this.rides = await db.getRides();
    if (this.cloud.isSignedIn) {
      this.cloud.pushRide(updated).catch((err) => console.warn('[CloudSync] Ride debrief push failed:', err));
    }
    if (this.currentView === 'history') this.views.history.render();
    this.toast('AI Coach Debrief saved to this ride!', 'success');
    return debrief;
  }

  openLinkSupporterModal() {
    if (!this.cloud.isSignedIn) {
      this.openAuthModal('signin');
      return;
    }
    const currentEmail = this.cloud.user?.email || '';
    this.openModal({
      title: '☕ Link Buy Me a Coffee Email',
      bodyHtml: `
        <form id="bmc-link-form" style="display:flex;flex-direction:column;gap:10px">
          <p style="margin:0;font-size:12.5px;color:var(--text-1);line-height:1.5">
            If you supported VeloForge using the same email as your VeloForge account (<strong>${currentEmail.replace(/</g, '&lt;')}</strong>), your Supporter tier (50 AI actions/day) unlocks automatically.
            Used a different email on Buy Me a Coffee? Enter it below to link it:
          </p>
          <div class="field">
            <label for="bmc-link-email">Buy Me a Coffee Email</label>
            <input class="input" id="bmc-link-email" type="email" required placeholder="you@example.com" autocomplete="email" />
          </div>
          <div id="bmc-link-msg" class="hidden" style="font-size:12px;padding:8px 10px;border-radius:8px"></div>
        </form>
      `,
      footerButtons: [
        { label: 'Close', className: 'btn btn-ghost', onClick: () => this.closeModal() },
        {
          label: 'Link Supporter Tier',
          className: 'btn btn-primary',
          onClick: async () => {
            const email = (document.getElementById('bmc-link-email')?.value || '').trim();
            const msgEl = document.getElementById('bmc-link-msg');
            if (!email) return;
            try {
              const res = await this.aiCoach.linkSupporterEmail(email);
              if (res?.linked) {
                this.closeModal();
                this.toast('☕ Supporter tier linked! You now have 50 AI Coach actions/day.', 'success');
                if (this.views[this.currentView]) this.views[this.currentView].render();
              } else if (msgEl) {
                msgEl.textContent = res?.reason || 'No active supporter record found for that email.';
                msgEl.style.background = 'rgba(245,158,11,0.14)';
                msgEl.style.color = '#fbbf24';
                msgEl.classList.remove('hidden');
              }
            } catch (err) {
              if (msgEl) {
                msgEl.textContent = err?.message || 'Could not link supporter email.';
                msgEl.style.background = 'rgba(239,68,68,0.14)';
                msgEl.style.color = '#fca5a5';
                msgEl.classList.remove('hidden');
              }
            }
          },
        },
      ],
    });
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
    this.externalNeedsReconnect.intervals = false;
    this._loadCachedExternalActivities();
    this.toast('Disconnected from Intervals.icu.', 'info');
    if (this.currentView === 'home') this.views.home.render();
    if (this.currentView === 'history') this.views.history.render();
    if (this.currentView === 'plan') this.views.plan.render();
    if (this.currentView === 'workouts') this.views.workouts.render();
    if (this.currentView === 'ride') this.views.ride.render();
    if (this.currentView === 'settings') this.views.settings.render();
  }

  _resetRideState() {
    this.ride = createEmptyRide();
    this.activePlanSessionId = null;
    this.lastRouteSpeedKmh = null;
    this._lastTickWallMs = null;
    this._lastCheckpointSec = 0;
    this._zeroEffortSec = 0;
    this._autoPaused = false;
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
    this.setRideFocus(false);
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

  endRampTestToCooldown() {
    if (!this.ride.active || !this.workoutEngine.isInRampTestPhase) return;
    if (this.workoutEngine.endRampTestToCooldown('manual')) {
      this.views.ride.render({ forceCharts: true });
      if (this.miniHud?.isOpen) this.miniHud.update();
    }
  }

  _onRampTestEnded({ reason, cooldownDuration } = {}) {
    this._zeroEffortSec = 0;

    const est = estimateFtpFromRide(
      {
        title: this.workoutEngine.workout?.name || 'FTP Ramp Test',
        samples: this.ride.samples,
      },
      {
        workout: this.workoutEngine.workout,
        currentFtp: this.settings.ftp || 250,
      }
    );

    if (est?.estimatedFtp) {
      this.workoutEngine.rampEstimatedFtp = est.estimatedFtp;
      this.workoutEngine.rampPeak1mWatts = est.peakWatts;
    }

    const mins = Math.max(1, Math.round((cooldownDuration || 300) / 60));
    const prefix = reason === 'manual' ? 'Ramp Test ended' : 'Ramp Test complete';
    if (est?.estimatedFtp) {
      this.toast(
        `${prefix}! Est. FTP: ${est.estimatedFtp} W (75% of ${est.peakWatts} W 1m peak) — entering ${mins}-min recovery cooldown.`,
        'success'
      );
    } else {
      this.toast(
        `${prefix} — dropping into ${mins}-min recovery cooldown.`,
        'info'
      );
    }

    this._checkpointActiveRide(true);
    if (this.currentView === 'ride') {
      this.views.ride.render({ forceCharts: true });
    }
    if (this.miniHud?.isOpen) {
      this.miniHud.update();
    }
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
    if (route.velodrome) {
      this.toast(`Loaded ${route.name} (${route.velodrome.lapLengthM} m wood • ${route.velodrome.elevationM} m altitude)!`, 'success');
    } else {
      this.toast(`Loaded route "${route.name}" with ${this.routeEngine.gearbox.preset.shortName} shifting!`, 'success');
    }
  }

  setTrackEvent(eventId) {
    if (!this.routeEngine.isVelodrome) return;
    this.routeEngine.setTrackEvent(eventId);
    this.views.ride.render({ forceCharts: true });
  }

  setTrackAero(aeroId) {
    if (!this.routeEngine.isVelodrome) return;
    this.routeEngine.setTrackAero(aeroId);
    this.views.ride.render({ forceCharts: true });
  }

  clearActiveWorkoutOrRoute() {
    if (this.ride.active) return;
    this.workoutEngine.clear();
    this.routeEngine.clear();
    this.activePlanSessionId = null;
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
    openEditNameModal(this);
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
    openControllerMappingModal(this);
  }

  _handleControllerAction({ action, buttonName }) {
    const labelMap = {
      shiftUp: 'Shift Up (+)',
      shiftDown: 'Shift Down (−)',
      frontRing: 'Change Chainring / Skip',
      lap: 'Manual Lap',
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
    } else if (action === 'lap') {
      if (this.ride.active) this.markLap('manual');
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

  openEditRideModal(rideId) {
    openEditRideModal(this, rideId);
  }

  openWindowsDownloadModal() {
    openWindowsDownloadModal(this);
  }

  async updateRideMetadata(rideId, { title, rpe, notes } = {}) {
    const ride = this.rides.find((r) => r.id === rideId);
    if (!ride) return;
    const updated = {
      ...ride,
      title: title || ride.title,
      rpe: rpe ?? null,
      notes: notes ?? '',
      updatedAt: Date.now(),
    };
    await db.saveRide(updated);
    this.rides = await db.getRides();
    if (this.cloud.isSignedIn) {
      this.cloud.pushRide(updated).catch((err) => console.warn('[CloudSync] Ride edit push failed:', err));
    }
    if (this.currentView === 'history') this.views.history.render();
    this.toast('Ride details updated!', 'success');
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
    window.veloforgeMobile?.syncStatusBarTheme?.(mode);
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
    if (['settings', 'home', 'plan', 'builder', 'history'].includes(this.currentView)) {
      this.views[this.currentView].render();
    }

    if (user?.uid) {
      this.aiCoach.fetchQuota({ silent: true }).catch(() => {});
      if (this._lastSyncedUid !== user.uid) {
        this._lastSyncedUid = user.uid;
        this.syncWithCloud({ silent: true });
      }
    } else {
      this._lastSyncedUid = null;
      this.aiCoach.clearQuota();
    }
  }

  async syncWithCloud({ silent = false } = {}) {
    if (!this.cloud.isSignedIn) return;
    try {
      const localTombstones = await db.getCloudTombstones();
      const res = await this.cloud.syncAll({
        localSettings: this.settings,
        localTrainingProfile: this.trainingProfile,
        localWorkouts: this.customWorkouts,
        localRoutes: this.customRoutes,
        localRides: this.rides,
        localPlans: this.trainingPlans,
        localTombstones,
      });
      if (!res) return;

      if (res.settingsToSaveLocal) {
        await db.saveSettings({ ...this.settings, ...res.settingsToSaveLocal });
      }
      if (res.trainingProfileToSaveLocal) {
        await db.saveTrainingProfile(res.trainingProfileToSaveLocal);
      }
      for (const w of res.workoutsToSaveLocal) await db.saveWorkout(w);
      for (const r of res.routesToSaveLocal) await db.saveRoute(r);
      for (const ride of res.ridesToSaveLocal) await db.saveRide(ride);
      for (const plan of res.plansToSaveLocal || []) await db.savePlan(plan);

      for (const id of res.workoutsToDeleteLocal || []) await db.deleteWorkout(id);
      for (const id of res.routesToDeleteLocal || []) await db.deleteRoute(id);
      for (const id of res.ridesToDeleteLocal || []) await db.deleteRide(id);
      for (const id of res.plansToDeleteLocal || []) await db.deletePlan(id);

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

  async _clearDeviceSessionState({ clearAllLocal = false } = {}) {
    await this.strava.disconnect({ deauthorize: false });
    this.intervals.disconnect();
    this.intervalsPlan = null;
    this.intervalsSyncError = null;
    this.externalActivities = [];
    this.externalNeedsReconnect = { strava: false, intervals: false };
    this.stravaHistoryTruncated = false;
    try { localStorage.removeItem('veloforge_theme'); } catch {}

    if (clearAllLocal) {
      await db.clearAllLocalData();
      if (!this.ride.active) {
        if (this.routeEngine.hasRoute && !this.routeEngine.route?.builtin) {
          this.routeEngine.clear();
        }
        if (this.workoutEngine.hasWorkout && !this.workoutEngine.workout?.builtin) {
          this.workoutEngine.clear();
        }
      }
    } else {
      await db.resetSettings();
    }
    await this.reloadAllFromDb();
    if (!this.ride.active && !this.workoutEngine.hasWorkout) {
      this.devices.targetPower = Math.round((this.settings.ftp || 250) * 0.6);
    }
  }

  async signOutCloud() {
    // Best-effort final sync before clearing local account data from this device
    if (this.cloud.isSignedIn && navigator.onLine !== false) {
      try {
        await this.syncWithCloud({ silent: true });
      } catch {}
    }
    await this.cloud.signOut();
    await this._clearDeviceSessionState({ clearAllLocal: true });
    this._updateAccountChrome();
    this._updateChrome();
    if (this.views[this.currentView]) this.views[this.currentView].render();
    this.toast('Signed out. Local account data, uploaded routes, and Strava/Intervals logins cleared from this device.', 'info');
  }

  async deleteCloudAccount({ clearLocal = false } = {}) {
    await this.cloud.deleteAccount();
    await this._clearDeviceSessionState({ clearAllLocal: clearLocal });
    this._updateAccountChrome();
    this._updateChrome();
    if (this.views[this.currentView]) this.views[this.currentView].render();
    this.toast(
      clearLocal
        ? 'Your VeloForge account, cloud data, and local device data have been permanently deleted.'
        : 'Your VeloForge account and cloud-synced data have been permanently deleted.',
      'success'
    );
  }

  openDeleteAccountModal() {
    openDeleteAccountModal(this);
  }

  openAuthModal(initialMode = 'signin') {
    openAuthModal(this, initialMode);
  }

  openFeedbackModal(initialCategory = 'bug') {
    openFeedbackModal(this, initialCategory);
  }

  openChangelogModal() {
    openChangelogModal(this);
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

    const mobileCountEl = document.getElementById('mobile-nav-sensor-count');
    if (mobileCountEl) {
      mobileCountEl.textContent = status.connectedCount;
      mobileCountEl.classList.toggle('hidden', status.connectedCount <= 0);
    }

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
app.init().catch((err) => {
  console.error('[VeloForge] Startup error:', err);
  app._hideBootSplash();
  try {
    app.toast(`Startup warning: ${err?.message || err}`, 'error');
  } catch {}
});

// Keep exports reachable if ever invoked externally
export { downloadFit, downloadTcx };
