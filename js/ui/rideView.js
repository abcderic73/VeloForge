// ============================================================================
// Ride Dashboard, Structured Workout Player & GPX Route Simulator View
// ============================================================================

import {
  getPowerZone,
  getHrZone,
  formatDuration,
  formatDurationLong,
  formatSpeed,
  formatDistance,
  formatElevation,
  speedUnit,
  distUnit,
  summarizeWorkoutSegments,
} from '../utils/metrics.js';
import { expandWorkoutBlocks } from '../workouts/parser.js';
import {
  drawLiveRollingChart,
  drawWorkoutLiveChart,
  drawRouteElevationLive,
  drawRouteMinimap,
  getGradeColor,
} from '../charts/canvasCharts.js';
import { GEARBOX_PRESETS } from '../routes/gearbox.js';
import {
  TRACK_EVENTS,
  TRACK_AERO_PRESETS,
  drawVelodromeTrackLive,
  drawVelodromeSplitsChart,
  formatTrackPaceProjection,
} from '../routes/velodrome.js';

export class RideView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this._mounted = false;
    this._els = {};
    this._rafId = null;
    this._pendingChartRedraw = false;
    this._lastChartDrawAt = 0;
    this._lastCassetteKey = '';
  }

  /**
   * Coalesce high-frequency BLE packet renders onto animation frames so
   * multi-sensor telemetry never redraws Canvas charts 6-10x per second.
   */
  scheduleRender({ redrawCharts = false } = {}) {
    if (!this._mounted) return;
    if (redrawCharts) this._pendingChartRedraw = true;
    if (this._rafId != null) return;
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
    this._rafId = raf(() => {
      this._rafId = null;
      const forceCharts = this._pendingChartRedraw;
      this._pendingChartRedraw = false;
      this.render({ forceCharts });
    });
  }

  mount() {
    if (this._mounted) return;
    this._mounted = true;

    this.container.innerHTML = `
      <div class="ride-layout">
        <!-- Ride Header / Transport -->
        <div class="ride-header-bar">
          <div class="ride-workout-info">
            <div class="ride-workout-title">
              <span id="rv-title">Free Ride</span>
              <span class="badge" id="rv-mode-badge">FREE RIDE</span>
            </div>
            <div class="ride-workout-meta">
              <span id="rv-meta-sub">Select a workout, simulate a GPX route, or start pedaling in Free Ride mode.</span>
            </div>
          </div>

          <div class="ride-transport">
            <button class="btn btn-ghost btn-sm" id="rv-btn-pick-workout">📊 Workout</button>
            <button class="btn btn-ghost btn-sm" id="rv-btn-pick-route">🗺️ Route</button>
            <button class="btn btn-ghost btn-sm hidden" id="rv-btn-clear-mode">✕ Clear</button>
            <button class="btn btn-ghost btn-sm hidden" id="rv-btn-lap" title="Mark a Manual Lap (L)">🏁 Lap</button>
            <button class="btn btn-ghost btn-sm hidden" id="rv-btn-minihud" title="Pop out Floating Mini-HUD over YouTube or Netflix">⧉ Mini-HUD</button>
            <button class="btn btn-ghost btn-sm" id="rv-btn-cockpit" title="Toggle Fullscreen Ride Cockpit (hides sidebar, enters fullscreen &amp; scales metrics)">⛶ Fullscreen Cockpit</button>
            <button class="btn btn-success btn-lg" id="rv-btn-start">▶ Start Ride</button>
            <button class="btn btn-ghost hidden" id="rv-btn-pause">⏸ Pause</button>
            <button class="btn btn-danger hidden" id="rv-btn-finish">■ Finish & Save</button>
          </div>
        </div>

        <!-- Today's Planned Workout Prompt (VeloForge Plan or Intervals.icu, Free Ride idle state) -->
        <div class="today-planned-banner hidden" id="rv-planned-banner">
          <div class="today-planned-main">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span class="intervals-mark intervals-mark-sm" id="rv-planned-mark" aria-hidden="true">ICU</span>
              <span class="badge" id="rv-planned-badge" style="background:rgba(16,185,129,0.18);color:#10b981;font-size:11px">Today’s Planned Workout</span>
              <span class="mono" style="font-size:12px;color:var(--text-2)" id="rv-planned-stats"></span>
            </div>
            <div class="today-planned-title" id="rv-planned-title"></div>
            <div class="today-planned-notes hidden" id="rv-planned-notes"></div>
          </div>
          <div class="today-planned-actions">
            <button class="btn btn-intervals btn-sm" id="rv-btn-load-planned">⚡ Load Today’s Workout</button>
            <button class="btn btn-ghost btn-sm" id="rv-btn-open-plan">Plan →</button>
          </div>
        </div>

        <!-- Structured Workout Interval Banner -->
        <div class="interval-banner hidden" id="rv-interval-banner">
          <div>
            <div class="interval-now-name" id="rv-seg-name">Warmup</div>
            <div class="interval-message" id="rv-seg-msg">Settle into rhythm</div>
          </div>
          <div style="text-align:center">
            <div style="font-size:11px;color:var(--text-2);text-transform:uppercase;font-weight:700">Interval Left</div>
            <div class="interval-countdown" id="rv-seg-rem">00:00</div>
          </div>
          <div class="interval-next">
            <div id="rv-seg-next">Next: —</div>
            <div style="margin-top:6px;display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap">
              <button class="btn btn-sm btn-warning hidden" id="rv-btn-end-ramp" title="End FTP Ramp Test now and drop straight into 5-min recovery cooldown">✓ End Test → Cooldown</button>
              <button class="btn btn-sm btn-ghost" id="rv-btn-prev" title="Previous / Restart Interval">⏮ Prev</button>
              <button class="btn btn-sm btn-ghost" id="rv-btn-next" title="Skip to Next Interval">Skip ⏭</button>
            </div>
          </div>
        </div>

        <!-- GPX Route Simulation HUD -->
        <div class="route-hud hidden" id="rv-route-hud">
          <div class="grade-badge-big" id="rv-grade-box">
            <div class="grade-badge-lbl" id="rv-grade-lbl">Road Grade</div>
            <div class="grade-badge-val" id="rv-route-grade">0.0%</div>
          </div>

          <div class="route-hud-stats">
            <div>
              <div class="route-hud-stat-label" id="rv-route-lbl-1">Remaining</div>
              <div class="route-hud-stat-val" id="rv-route-rem">0.00 km</div>
            </div>
            <div>
              <div class="route-hud-stat-label" id="rv-route-lbl-2">Elevation</div>
              <div class="route-hud-stat-val" id="rv-route-ele">0 m</div>
            </div>
            <div>
              <div class="route-hud-stat-label" id="rv-route-lbl-3">Climbed</div>
              <div class="route-hud-stat-val" id="rv-route-gain">+0 m</div>
            </div>
            <div>
              <div class="route-hud-stat-label" id="rv-route-lbl-4">Next 200m</div>
              <div class="route-hud-stat-val" id="rv-route-ahead">0.0%</div>
            </div>
            <div>
              <div class="route-hud-stat-label" id="rv-route-lbl-5">Progress</div>
              <div class="route-hud-stat-val" id="rv-route-pct">0%</div>
            </div>
          </div>

          <div id="rv-road-controls" style="display:flex;flex-direction:column;gap:6px;align-items:flex-end">
            <label style="display:flex;align-items:center;gap:8px;font-size:12px">
              <span style="color:var(--text-2);font-weight:700">Difficulty</span>
              <input type="range" id="rv-route-diff" min="0" max="100" step="5" value="50" style="width:90px;accent-color:var(--accent)" />
              <span class="mono" id="rv-route-diff-val" style="min-width:34px">50%</span>
            </label>
            <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-2);cursor:pointer">
              <input type="checkbox" id="rv-route-loop" />
              Loop route at finish
            </label>
          </div>

          <div id="rv-velo-controls" class="velo-hud-controls hidden">
            <select class="select" id="rv-velo-event" title="Track Event Mode" style="padding:5px 8px;font-size:11.5px;min-width:170px">
              ${Object.values(TRACK_EVENTS).map((ev) => `<option value="${ev.id}">${ev.name}</option>`).join('')}
            </select>
            <select class="select" id="rv-velo-aero" title="Rider Aero Position" style="padding:5px 8px;font-size:11.5px;min-width:170px">
              ${Object.values(TRACK_AERO_PRESETS).map((a) => `<option value="${a.id}">${a.name}</option>`).join('')}
            </select>
          </div>
        </div>

        <!-- Virtual Shifting Gearbox Panel (visible in Route Simulation mode) -->
        <div class="gearbox-panel hidden" id="rv-gearbox-panel">
          <div class="gear-readout-box">
            <div>
              <div style="font-size:10px;text-transform:uppercase;color:var(--text-2);font-weight:700" id="rv-gear-preset-lbl">24-Speed</div>
              <div class="gear-primary" id="rv-gear-primary">Gear 12</div>
              <div class="gear-sub" id="rv-gear-sub">Ratio 2.40 • Trainer 0.0%</div>
            </div>
            <div class="cassette-bars" id="rv-cassette-bars" title="Active virtual gear position"></div>
          </div>

          <div class="shift-btn-group">
            <button class="btn shift-btn" id="rv-btn-shift-down" title="Shortcut: [ or Q">◀ Easier Gear</button>
            <button class="btn btn-primary shift-btn" id="rv-btn-shift-up" title="Shortcut: ] or E">Harder Gear ▶</button>
            <button class="btn btn-ghost shift-btn hidden" id="rv-btn-front-ring" title="Shortcut: F">⚡ Front Ring</button>
          </div>

          <div style="display:flex;flex-direction:column;gap:5px;min-width:170px">
            <select class="select" id="rv-gear-preset-select" style="padding:6px 8px;font-size:12px">
              ${Object.values(GEARBOX_PRESETS).map((p) => `<option value="${p.id}">${p.name}</option>`).join('')}
            </select>
            <div style="font-size:10px;color:var(--text-2);text-align:right">Keys: <code>[</code> / <code>]</code> or <code>Q</code> / <code>E</code> • Ring: <code>F</code></div>
          </div>
        </div>

        <!-- Big Hero Telemetry Metrics -->
        <div class="metrics-hero">
          <div class="metric-card" id="rv-card-power" style="--metric-color: var(--z2)">
            <div class="metric-label-row">
              <span>Power <span id="rv-smooth-tag">(3s)</span></span>
              <span class="zone-pill" id="rv-power-zone">Z1</span>
            </div>
            <div class="metric-value-row">
              <span class="metric-value" id="rv-val-power">0</span>
              <span class="metric-unit">W</span>
            </div>
            <div class="metric-sub">
              <span id="rv-val-pctftp">0% FTP</span>
              <span id="rv-val-wkg">0.00 W/kg</span>
              <span id="rv-val-target" style="color:var(--accent)"></span>
            </div>
          </div>

          <div class="metric-card" id="rv-card-hr" style="--metric-color: #f43f5e">
            <div class="metric-label-row">
              <span>Heart Rate</span>
              <span class="zone-pill" id="rv-hr-zone" style="background:#94a3b8">Z1</span>
            </div>
            <div class="metric-value-row">
              <span class="metric-value" id="rv-val-hr">--</span>
              <span class="metric-unit">bpm</span>
            </div>
            <div class="metric-sub">
              <span id="rv-val-hrpct">0% Max</span>
              <span id="rv-val-avghr">Avg --</span>
            </div>
          </div>

          <div class="metric-card" style="--metric-color: #34d399">
            <div class="metric-label-row">
              <span>Cadence</span>
              <span id="rv-val-balance" style="font-family:var(--font-mono)"></span>
            </div>
            <div class="metric-value-row">
              <span class="metric-value" id="rv-val-cad">0</span>
              <span class="metric-unit">rpm</span>
            </div>
            <div class="metric-sub">
              <span id="rv-val-avgcad">Avg 0 rpm</span>
              <span id="rv-val-cadtgt" class="hidden" style="font-weight:700"></span>
            </div>
          </div>

          <div class="metric-card" style="--metric-color: #a855f7">
            <div class="metric-label-row">
              <span>Elapsed Time</span>
              <span id="rv-val-rem-total" class="mono"></span>
            </div>
            <div class="metric-value-row">
              <span class="metric-value" id="rv-val-time" style="font-size:38px">00:00</span>
            </div>
            <div class="metric-sub">
              <span id="rv-val-speed">0.0 km/h</span>
              <span id="rv-val-dist">0.00 km</span>
              <span id="rv-val-climb" class="hidden">⛰️ +0 m</span>
            </div>
          </div>
        </div>

        <!-- Secondary Stats Strip -->
        <div class="metrics-strip">
          <div class="mini-stat">
            <div class="mini-stat-label">Avg Power</div>
            <div class="mini-stat-value" id="rv-stat-avgp">0 W</div>
          </div>
          <div class="mini-stat">
            <div class="mini-stat-label">Norm Power</div>
            <div class="mini-stat-value" id="rv-stat-np">0 W</div>
          </div>
          <div class="mini-stat">
            <div class="mini-stat-label">IF</div>
            <div class="mini-stat-value" id="rv-stat-if">0.00</div>
          </div>
          <div class="mini-stat">
            <div class="mini-stat-label">TSS</div>
            <div class="mini-stat-value" id="rv-stat-tss">0</div>
          </div>
          <div class="mini-stat">
            <div class="mini-stat-label">Work</div>
            <div class="mini-stat-value" id="rv-stat-kj">0 kJ</div>
          </div>
          <div class="mini-stat">
            <div class="mini-stat-label">Max Power</div>
            <div class="mini-stat-value" id="rv-stat-maxp">0 W</div>
          </div>
        </div>

        <!-- Trainer Mode & Target Control Bar -->
        <div class="control-bar" id="rv-control-bar">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <span style="font-size:12px;font-weight:700;color:var(--text-2);text-transform:uppercase">Trainer Mode</span>
            <div class="segmented" id="rv-mode-switch">
              <button data-mode="erg" class="active">ERG (Watts)</button>
              <button data-mode="resistance">Resistance (%)</button>
              <button data-mode="sim">Sim (Slope %)</button>
            </div>
          </div>

          <div class="control-stepper" id="rv-stepper-area">
            <button class="btn btn-sm" id="rv-ctrl-down-big">−10</button>
            <button class="btn btn-sm" id="rv-ctrl-down">−5</button>
            <div class="stepper-readout" id="rv-ctrl-readout">150 W</div>
            <button class="btn btn-sm" id="rv-ctrl-up">+5</button>
            <button class="btn btn-sm" id="rv-ctrl-up-big">+10</button>
          </div>

          <div class="control-stepper hidden" id="rv-bias-area">
            <span style="font-size:12px;color:var(--text-2);font-weight:700">Intensity Bias</span>
            <button class="btn btn-sm" id="rv-bias-down">−2%</button>
            <div class="stepper-readout" style="min-width:74px" id="rv-bias-readout">100%</div>
            <button class="btn btn-sm" id="rv-bias-up">+2%</button>
          </div>
        </div>

        <!-- Passive Dual-Record Banner -->
        <div class="alert alert-info hidden" id="rv-passive-banner" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <span><strong>🛡️ Passive Dual-Record Mode ON</strong> — Read-only telemetry active so Zwift (or another app) keeps 100% control of your trainer.</span>
          <button class="btn btn-sm btn-ghost" id="rv-btn-disable-passive">Switch to Trainer Control</button>
        </div>

        <!-- Live Simulator Mini-Bar -->
        <div class="sim-strip hidden" id="rv-sim-strip">
          <div style="font-size:12px;font-weight:700;color:#d8b4fe">🎮 VIRTUAL SIMULATOR ACTIVE</div>
          <div class="sim-sliders">
            <label class="sim-slider-group">
              <span>Cadence</span>
              <input type="range" min="0" max="125" value="88" id="rv-sim-cad" />
              <span class="mono" id="rv-sim-cad-val">88 rpm</span>
            </label>
            <label class="sim-slider-group">
              <span>Effort (Res/Sim)</span>
              <input type="range" min="30" max="150" value="100" id="rv-sim-eff" />
              <span class="mono" id="rv-sim-eff-val">100%</span>
            </label>
          </div>
          <button class="btn btn-sm btn-ghost" id="rv-sim-stop">Stop Sim</button>
        </div>

        <!-- Route Elevation Profile + 2D Minimap (shown in Route Simulation mode) -->
        <div class="route-charts-grid hidden" id="rv-route-charts">
          <div class="chart-card">
            <div class="card-header" style="margin-bottom:8px">
              <h3 class="card-title" id="rv-route-chart-title">Elevation Profile</h3>
              <div class="chart-legend" id="rv-route-chart-legend">
                <span class="legend-item"><span class="legend-swatch" style="background:#38bdf8"></span>Descent</span>
                <span class="legend-item"><span class="legend-swatch" style="background:#22c55e"></span>Flat</span>
                <span class="legend-item"><span class="legend-swatch" style="background:#eab308"></span>Climb</span>
                <span class="legend-item"><span class="legend-swatch" style="background:#ef4444"></span>Steep 10%+</span>
              </div>
              <div class="chart-legend hidden" id="rv-velo-chart-legend">
                <span class="legend-item"><span class="legend-swatch" style="background:#38bdf8"></span>Straight / Best</span>
                <span class="legend-item"><span class="legend-swatch" style="background:#f59e0b"></span>42° Banking</span>
              </div>
            </div>
            <div class="chart-wrap">
              <canvas id="rv-route-ele-canvas"></canvas>
            </div>
          </div>

          <div class="chart-card">
            <div class="card-header" style="margin-bottom:8px">
              <h3 class="card-title" id="rv-route-map-title">Course Map</h3>
              <span class="card-sub" id="rv-route-map-sub">Offline GPS</span>
            </div>
            <div class="chart-wrap">
              <canvas id="rv-route-map-canvas"></canvas>
            </div>
          </div>
        </div>

        <!-- Live Telemetry / Workout Profile Chart -->
        <div class="chart-card">
          <div class="card-header" style="margin-bottom:10px">
            <h3 class="card-title" id="rv-chart-title">Live Telemetry (3-Minute Window)</h3>
            <div class="chart-legend">
              <span class="legend-item"><span class="legend-swatch" style="background:#38bdf8"></span>Power</span>
              <span class="legend-item"><span class="legend-swatch" style="background:#f43f5e"></span>Heart Rate</span>
              <span class="legend-item"><span class="legend-swatch" style="background:#34d399"></span>Cadence</span>
              <span class="legend-item"><span class="legend-swatch" style="background:#eab308"></span>FTP / Target</span>
            </div>
          </div>
          <div class="chart-wrap tall">
            <canvas id="rv-main-chart"></canvas>
          </div>
        </div>
      </div>
    `;

    const q = (id) => this.container.querySelector(`#${id}`);
    this._els = {
      title: q('rv-title'),
      modeBadge: q('rv-mode-badge'),
      metaSub: q('rv-meta-sub'),
      btnPickWorkout: q('rv-btn-pick-workout'),
      btnPickRoute: q('rv-btn-pick-route'),
      btnClearMode: q('rv-btn-clear-mode'),
      btnLap: q('rv-btn-lap'),
      btnMiniHud: q('rv-btn-minihud'),
      btnCockpit: q('rv-btn-cockpit'),
      btnStart: q('rv-btn-start'),
      btnPause: q('rv-btn-pause'),
      btnFinish: q('rv-btn-finish'),
      plannedBanner: q('rv-planned-banner'),
      plannedStats: q('rv-planned-stats'),
      plannedTitle: q('rv-planned-title'),
      plannedNotes: q('rv-planned-notes'),
      btnLoadPlanned: q('rv-btn-load-planned'),
      btnOpenPlan: q('rv-btn-open-plan'),
      intervalBanner: q('rv-interval-banner'),
      segName: q('rv-seg-name'),
      segMsg: q('rv-seg-msg'),
      segRem: q('rv-seg-rem'),
      segNext: q('rv-seg-next'),
      btnEndRamp: q('rv-btn-end-ramp'),
      btnPrev: q('rv-btn-prev'),
      btnNext: q('rv-btn-next'),
      routeHud: q('rv-route-hud'),
      gradeBox: q('rv-grade-box'),
      gradeLbl: q('rv-grade-lbl'),
      routeGrade: q('rv-route-grade'),
      routeLbl1: q('rv-route-lbl-1'),
      routeLbl2: q('rv-route-lbl-2'),
      routeLbl3: q('rv-route-lbl-3'),
      routeLbl4: q('rv-route-lbl-4'),
      routeLbl5: q('rv-route-lbl-5'),
      routeRem: q('rv-route-rem'),
      routeEle: q('rv-route-ele'),
      routeGain: q('rv-route-gain'),
      routeAhead: q('rv-route-ahead'),
      routePct: q('rv-route-pct'),
      roadControls: q('rv-road-controls'),
      veloControls: q('rv-velo-controls'),
      veloEvent: q('rv-velo-event'),
      veloAero: q('rv-velo-aero'),
      routeDiff: q('rv-route-diff'),
      routeDiffVal: q('rv-route-diff-val'),
      routeLoop: q('rv-route-loop'),
      gearboxPanel: q('rv-gearbox-panel'),
      gearPresetLbl: q('rv-gear-preset-lbl'),
      gearPrimary: q('rv-gear-primary'),
      gearSub: q('rv-gear-sub'),
      cassetteBars: q('rv-cassette-bars'),
      btnShiftDown: q('rv-btn-shift-down'),
      btnShiftUp: q('rv-btn-shift-up'),
      btnFrontRing: q('rv-btn-front-ring'),
      gearPresetSelect: q('rv-gear-preset-select'),
      routeCharts: q('rv-route-charts'),
      routeChartTitle: q('rv-route-chart-title'),
      routeChartLegend: q('rv-route-chart-legend'),
      veloChartLegend: q('rv-velo-chart-legend'),
      routeMapTitle: q('rv-route-map-title'),
      routeMapSub: q('rv-route-map-sub'),
      routeEleCanvas: q('rv-route-ele-canvas'),
      routeMapCanvas: q('rv-route-map-canvas'),
      cardPower: q('rv-card-power'),
      smoothTag: q('rv-smooth-tag'),
      powerZone: q('rv-power-zone'),
      valPower: q('rv-val-power'),
      valPctFtp: q('rv-val-pctftp'),
      valWkg: q('rv-val-wkg'),
      valTarget: q('rv-val-target'),
      cardHr: q('rv-card-hr'),
      hrZone: q('rv-hr-zone'),
      valHr: q('rv-val-hr'),
      valHrPct: q('rv-val-hrpct'),
      valAvgHr: q('rv-val-avghr'),
      valCad: q('rv-val-cad'),
      valAvgCad: q('rv-val-avgcad'),
      valCadTarget: q('rv-val-cadtgt'),
      valBalance: q('rv-val-balance'),
      valTime: q('rv-val-time'),
      valRemTotal: q('rv-val-rem-total'),
      valSpeed: q('rv-val-speed'),
      valDist: q('rv-val-dist'),
      valClimb: q('rv-val-climb'),
      statAvgP: q('rv-stat-avgp'),
      statNp: q('rv-stat-np'),
      statIf: q('rv-stat-if'),
      statTss: q('rv-stat-tss'),
      statKj: q('rv-stat-kj'),
      statMaxP: q('rv-stat-maxp'),
      modeSwitch: q('rv-mode-switch'),
      controlBar: q('rv-control-bar'),
      passiveBanner: q('rv-passive-banner'),
      btnDisablePassive: q('rv-btn-disable-passive'),
      stepperArea: q('rv-stepper-area'),
      ctrlDownBig: q('rv-ctrl-down-big'),
      ctrlDown: q('rv-ctrl-down'),
      ctrlReadout: q('rv-ctrl-readout'),
      ctrlUp: q('rv-ctrl-up'),
      ctrlUpBig: q('rv-ctrl-up-big'),
      biasArea: q('rv-bias-area'),
      biasDown: q('rv-bias-down'),
      biasReadout: q('rv-bias-readout'),
      biasUp: q('rv-bias-up'),
      simStrip: q('rv-sim-strip'),
      simCad: q('rv-sim-cad'),
      simCadVal: q('rv-sim-cad-val'),
      simEff: q('rv-sim-eff'),
      simEffVal: q('rv-sim-eff-val'),
      simStop: q('rv-sim-stop'),
      chartTitle: q('rv-chart-title'),
      chartCanvas: q('rv-main-chart'),
    };

    this._bindEvents();
    this.render();
  }

  _bindEvents() {
    const e = this._els;
    e.btnPickWorkout.addEventListener('click', () => this.app.navigate('workouts'));
    e.btnPickRoute.addEventListener('click', () => this.app.navigate('routes'));
    e.btnOpenPlan.addEventListener('click', () => {
      const todayEntry = this.app.getActiveTodaysPlannedWorkout();
      this.app.navigate(todayEntry?.source === 'veloforge' ? 'plan' : 'workouts');
    });
    e.btnLoadPlanned.addEventListener('click', () => {
      const todayEntry = this.app.getActiveTodaysPlannedWorkout();
      if (!todayEntry) return;
      if (todayEntry.source === 'veloforge' && todayEntry.plan && todayEntry.session) {
        this.app.startPlannedSession(todayEntry.plan, todayEntry.session.id);
      } else if (todayEntry.workout) {
        this.app.loadWorkoutAndGoToRide(todayEntry.workout);
      }
    });
    e.btnClearMode.addEventListener('click', () => this.app.clearActiveWorkoutOrRoute());
    e.btnLap.addEventListener('click', () => this.app.markLap('manual'));
    e.btnMiniHud.addEventListener('click', () => this.app.miniHud.toggle());
    e.btnCockpit.addEventListener('click', () => this.app.toggleCockpitFullscreen());
    e.btnStart.addEventListener('click', () => this.app.startOrResumeRide());
    e.btnPause.addEventListener('click', () => this.app.pauseRide());
    e.btnFinish.addEventListener('click', () => this.app.promptFinishRide());
    e.btnEndRamp.addEventListener('click', () => this.app.endRampTestToCooldown());
    e.btnPrev.addEventListener('click', () => this.app.skipInterval(-1));
    e.btnNext.addEventListener('click', () => this.app.skipInterval(1));
    e.btnDisablePassive.addEventListener('click', () => this.app.togglePassiveDualRecord(false));

    // Virtual Gearbox & Route Sim controls
    e.btnShiftDown.addEventListener('click', () => this.app.shiftGear(-1));
    e.btnShiftUp.addEventListener('click', () => this.app.shiftGear(1));
    e.btnFrontRing.addEventListener('click', () => this.app.toggleFrontRing());
    e.gearPresetSelect.addEventListener('change', () => {
      this.app.setVirtualGearPreset(e.gearPresetSelect.value);
    });
    e.routeDiff.addEventListener('input', () => {
      e.routeDiffVal.textContent = `${e.routeDiff.value}%`;
    });
    e.routeDiff.addEventListener('change', () => {
      this.app.setTrainerDifficulty(Number(e.routeDiff.value));
    });
    e.routeLoop.addEventListener('change', () => {
      this.app.routeEngine.loopRoute = e.routeLoop.checked;
    });
    e.veloEvent.addEventListener('change', () => {
      this.app.setTrackEvent(e.veloEvent.value);
    });
    e.veloAero.addEventListener('change', () => {
      this.app.setTrackAero(e.veloAero.value);
    });

    e.modeSwitch.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.app.setTrainerMode(btn.dataset.mode);
      });
    });

    e.ctrlDownBig.addEventListener('click', () => this.app.adjustTrainerControl(-2));
    e.ctrlDown.addEventListener('click', () => this.app.adjustTrainerControl(-1));
    e.ctrlUp.addEventListener('click', () => this.app.adjustTrainerControl(1));
    e.ctrlUpBig.addEventListener('click', () => this.app.adjustTrainerControl(2));

    e.biasDown.addEventListener('click', () => this.app.adjustWorkoutBias(-2));
    e.biasUp.addEventListener('click', () => this.app.adjustWorkoutBias(2));

    e.simCad.addEventListener('input', () => {
      const v = Number(e.simCad.value);
      e.simCadVal.textContent = `${v} rpm`;
      this.app.devices.simulator.setRiderControls({ cadence: v });
    });
    e.simEff.addEventListener('input', () => {
      const v = Number(e.simEff.value);
      e.simEffVal.textContent = `${v}%`;
      this.app.devices.simulator.setRiderControls({ effort: v / 100 });
    });
    e.simStop.addEventListener('click', () => this.app.devices.toggleSimulator(false));
  }

  render({ forceCharts = true } = {}) {
    if (!this._mounted) return;
    const now = Date.now();
    const shouldDrawCharts = forceCharts || (now - this._lastChartDrawAt >= 500);
    if (shouldDrawCharts) {
      this._lastChartDrawAt = now;
    }
    const e = this._els;
    const { settings, ride, devices, workoutEngine, routeEngine } = this.app;
    const tel = devices.telemetry;
    const ftp = settings.ftp || 250;
    const weight = settings.weightKg || 75;
    const maxHr = settings.maxHr || 190;
    const units = settings.units || 'metric';
    const hasWorkout = workoutEngine.hasWorkout;
    const hasRoute = routeEngine.hasRoute;
    const wState = hasWorkout ? workoutEngine.getCurrentState() : null;
    const rState = hasRoute ? routeEngine.getCurrentState() : null;
    const isPassive = Boolean(devices.passiveMode);

    // Header & transport buttons
    if (hasRoute && rState) {
      e.title.textContent = rState.route.name;
      if (rState.velodrome) {
        const v = rState.velodrome;
        const altStr = formatElevation(rState.route.velodrome.elevationM, units);
        e.modeBadge.textContent = isPassive ? 'VELODROME (READ-ONLY)' : 'VELODROME SIM';
        e.metaSub.textContent = `${v.lapLengthM} m Indoor Wood • ${altStr} alt • ${rState.route.velodrome.maxBankDeg}° bank • ${v.eventShortName}`;
      } else {
        e.modeBadge.textContent = isPassive ? 'ROUTE (READ-ONLY)' : 'GPX ROUTE SIM';
        e.metaSub.textContent = `${formatDistance(rState.route.totalDistanceM, units)} ${distUnit(units)} • +${units === 'imperial' ? Math.round(rState.route.elevationGainM * 3.28084) + ' ft' : rState.route.elevationGainM + ' m'} climbing`;
      }
      e.btnClearMode.classList.toggle('hidden', ride.active);
    } else if (hasWorkout) {
      e.title.textContent = workoutEngine.workout.name;
      e.modeBadge.textContent = isPassive
        ? 'DUAL-RECORD (READ-ONLY)'
        : workoutEngine.workout?.source === 'intervals'
          ? 'INTERVALS.ICU'
          : 'WORKOUT';
      e.metaSub.textContent = `Duration ${formatDuration(workoutEngine.totalDuration)} • ${workoutEngine.segments.length} segments`;
      e.btnClearMode.classList.toggle('hidden', ride.active);
    } else {
      e.title.textContent = isPassive ? 'Dual-Record Ride' : 'Free Ride';
      e.modeBadge.textContent = isPassive ? 'DUAL-RECORD (READ-ONLY)' : 'FREE RIDE';
      e.metaSub.textContent = isPassive
        ? 'Recording live telemetry passively alongside Zwift — click Start Ride to record a .FIT/.TCX backup.'
        : 'Control ERG watts, resistance, or hill slope on the fly — or load a workout or GPX route.';
      e.btnClearMode.classList.add('hidden');
    }

    if (!ride.active) {
      e.btnStart.textContent = '▶ Start Ride';
      e.btnStart.classList.remove('hidden');
      e.btnPause.classList.add('hidden');
      e.btnFinish.classList.add('hidden');
    } else if (ride.paused) {
      e.btnStart.textContent = '▶ Resume';
      e.btnStart.classList.remove('hidden');
      e.btnPause.classList.add('hidden');
      e.btnFinish.classList.remove('hidden');
    } else {
      e.btnStart.classList.add('hidden');
      e.btnPause.classList.remove('hidden');
      e.btnFinish.classList.remove('hidden');
    }

    // Hide mode-switch pickers while actively riding in Cockpit mode to keep transport clean
    e.btnPickWorkout.classList.toggle('hidden', ride.active && this.app.rideFocus);
    e.btnPickRoute.classList.toggle('hidden', ride.active && this.app.rideFocus);
    e.btnLap.classList.toggle('hidden', !ride.active);
    const lapCount = (ride.lapBreaks?.length || 0) + 1;
    e.btnLap.textContent = lapCount > 1 ? `🏁 Lap ${lapCount}` : '🏁 Lap';
    e.btnMiniHud.classList.toggle('hidden', !this.app.miniHud?.isSupported);
    e.btnMiniHud.textContent = this.app.miniHud?.isOpen ? '⧉ Close HUD' : '⧉ Mini-HUD';
    e.btnMiniHud.classList.toggle('btn-primary', Boolean(this.app.miniHud?.isOpen));
    e.btnMiniHud.classList.toggle('btn-ghost', !this.app.miniHud?.isOpen);
    e.btnCockpit.textContent = this.app.rideFocus ? '↙ Exit Cockpit' : '⛶ Fullscreen Cockpit';
    e.btnCockpit.classList.toggle('btn-primary', this.app.rideFocus);
    e.btnCockpit.classList.toggle('btn-ghost', !this.app.rideFocus);

    // Today's Planned Workout banner (only when idle in Free Ride)
    const todayEntry = (!hasWorkout && !hasRoute && !ride.active)
      ? this.app.getActiveTodaysPlannedWorkout()
      : null;
    const todayPlanned = todayEntry?.workout || null;
    if (todayPlanned) {
      const isVf = todayEntry.source === 'veloforge';
      const cacheKey = `${todayEntry.source}:${todayPlanned.id}:${ftp}`;
      if (this._plannedBannerCacheKey !== cacheKey) {
        this._plannedBannerCacheKey = cacheKey;
        const stats = summarizeWorkoutSegments(expandWorkoutBlocks(todayPlanned.blocks), ftp);
        e.plannedBanner.classList.toggle('source-veloforge', isVf);
        const markEl = this.container.querySelector('#rv-planned-mark');
        const badgeEl = this.container.querySelector('#rv-planned-badge');
        if (markEl) {
          markEl.className = isVf ? 'vf-mark vf-mark-sm' : 'intervals-mark intervals-mark-sm';
          markEl.textContent = isVf ? 'VF' : 'ICU';
        }
        if (badgeEl) {
          badgeEl.textContent = isVf ? 'Today’s Adaptive Plan' : 'Today’s Planned Workout';
          badgeEl.style.background = isVf ? 'rgba(56,189,248,0.18)' : 'rgba(16,185,129,0.18)';
          badgeEl.style.color = isVf ? 'var(--accent)' : '#10b981';
        }
        e.btnLoadPlanned.className = `btn ${isVf ? 'btn-primary' : 'btn-intervals'} btn-sm`;
        e.btnOpenPlan.textContent = isVf ? 'Training Plan →' : '7-Day Plan';
        e.plannedTitle.textContent = todayPlanned.name;
        e.plannedStats.textContent = `${formatDurationLong(stats.duration)} • ${stats.tss} TSS • IF ${stats.ifactor.toFixed(2)}`;
        if (todayEntry.notes) {
          const snippet = todayEntry.notes.length > 150
            ? `${todayEntry.notes.slice(0, 150)}…`
            : todayEntry.notes;
          e.plannedNotes.textContent = snippet;
          e.plannedNotes.classList.remove('hidden');
        } else {
          e.plannedNotes.classList.add('hidden');
        }
      }
      e.plannedBanner.classList.remove('hidden');
    } else {
      e.plannedBanner.classList.add('hidden');
    }

    // Interval banner
    if (hasWorkout && wState) {
      const ramp = wState.rampTest;
      const isRampWarn = Boolean(ramp?.warningCountdownSec != null);
      const isRampCooldown = Boolean(ramp?.ended && !wState.completed);

      e.intervalBanner.classList.remove('hidden');
      e.intervalBanner.classList.toggle('ramp-warning', isRampWarn);
      e.intervalBanner.classList.toggle('ramp-cooldown', !isRampWarn && isRampCooldown);
      e.btnEndRamp.classList.toggle('hidden', !(ride.active && ramp?.activeStep));

      e.segName.textContent = wState.segment.label;
      if (isRampWarn) {
        const why = ramp.warningReason === 'collapse' ? 'Pedaling/power dropped' : 'Power below target';
        e.segMsg.textContent = `⚠️ ${why} — entering recovery cooldown in ${ramp.warningCountdownSec}s… (push to keep going)`;
      } else if (isRampCooldown && ramp.estimatedFtp) {
        e.segMsg.textContent = `✅ Ramp Test complete! Est. FTP: ${ramp.estimatedFtp} W (75% of ${ramp.peak1mWatts} W 1m peak) — spin easy to recover.`;
      } else {
        e.segMsg.textContent = wState.segment.message
          || (wState.segment.freeRide ? 'Free Ride block — pick your own effort' : `Target: ${wState.targetWatts} W (${Math.round(wState.targetFraction * 100)}% FTP)`);
      }
      e.segRem.textContent = formatDuration(wState.segRemaining);
      e.segNext.textContent = wState.nextSegment
        ? `Next: ${wState.nextSegment.label}${wState.nextTargetWatts ? ` (${wState.nextTargetWatts} W)` : ''}`
        : 'Final segment — finish strong!';
    } else {
      e.intervalBanner.classList.add('hidden');
      e.intervalBanner.classList.remove('ramp-warning', 'ramp-cooldown');
      e.btnEndRamp.classList.add('hidden');
    }

    // Route HUD & Virtual Gearbox
    if (hasRoute && rState) {
      e.routeHud.classList.remove('hidden');
      e.gearboxPanel.classList.remove('hidden');
      e.routeCharts.classList.remove('hidden');

      const v = rState.velodrome;
      e.routeHud.classList.toggle('velodrome-hud', Boolean(v));
      e.routeCharts.classList.toggle('velodrome-mode', Boolean(v));
      e.roadControls.classList.toggle('hidden', Boolean(v));
      e.veloControls.classList.toggle('hidden', !v);
      e.routeChartLegend.classList.toggle('hidden', Boolean(v));
      e.veloChartLegend.classList.toggle('hidden', !v);

      if (v) {
        const bankColor = v.bellLap ? '#facc15' : v.bankAngleDeg > 22 ? '#f59e0b' : '#38bdf8';
        e.gradeLbl.textContent = v.bellLap ? '🔔 Bell Lap' : 'Banking';
        e.gradeBox.style.borderColor = bankColor;
        e.routeGrade.style.color = bankColor;
        e.routeGrade.textContent = `${v.bankAngleDeg.toFixed(0)}°`;

        e.routeLbl1.textContent = 'Lap';
        e.routeRem.textContent = v.targetLaps
          ? `${v.lapNumber} / ${v.targetLaps}`
          : `Lap ${v.lapNumber}`;

        e.routeLbl2.textContent = 'Last Lap';
        e.routeEle.textContent = v.lastLap ? `${v.lastLap.timeSec.toFixed(1)} s` : `${v.lapElapsedSec.toFixed(1)} s`;

        e.routeLbl3.textContent = 'Best Lap';
        e.routeGain.textContent = v.bestLap ? `${v.bestLap.timeSec.toFixed(1)} s` : '—';

        e.routeLbl4.textContent = 'Pace Est';
        e.routeAhead.textContent = formatTrackPaceProjection(v, rState.speedKmh, units);
        e.routeAhead.style.color = '#38bdf8';

        e.routeLbl5.textContent = 'Air / Alt';
        const altShort = units === 'imperial'
          ? `${Math.round(rState.route.velodrome.elevationM * 3.28084)} ft`
          : `${rState.route.velodrome.elevationM} m`;
        e.routePct.textContent = `${altShort} • ρ ${v.rho.toFixed(2)}`;

        e.veloEvent.value = v.eventId;
        e.veloAero.value = v.aeroId;
      } else {
        const gColor = getGradeColor(rState.roadGradePct);
        const sign = rState.roadGradePct > 0 ? '+' : '';
        e.gradeLbl.textContent = 'Road Grade';
        e.gradeBox.style.borderColor = gColor;
        e.routeGrade.style.color = gColor;
        e.routeGrade.textContent = `${sign}${rState.roadGradePct.toFixed(1)}%`;

        e.routeLbl1.textContent = 'Remaining';
        e.routeRem.textContent = `${formatDistance(rState.remainingM, units)} ${distUnit(units)}`;
        e.routeLbl2.textContent = 'Elevation';
        e.routeEle.textContent = units === 'imperial'
          ? `${Math.round(rState.elevationM * 3.28084)} ft`
          : `${Math.round(rState.elevationM)} m`;
        e.routeLbl3.textContent = 'Climbed';
        e.routeGain.textContent = units === 'imperial'
          ? `+${Math.round(rState.elevationGainM * 3.28084)} ft`
          : `+${rState.elevationGainM} m`;
        e.routeLbl4.textContent = 'Next 200m';
        const aheadSign = rState.upcomingGradePct > 0 ? '+' : '';
        e.routeAhead.textContent = `${aheadSign}${rState.upcomingGradePct.toFixed(1)}%`;
        e.routeAhead.style.color = getGradeColor(rState.upcomingGradePct);
        e.routeLbl5.textContent = 'Progress';
        e.routePct.textContent = `${Math.round(rState.progressPct)}%`;
        e.routeDiff.value = rState.trainerDifficultyPct;
        e.routeDiffVal.textContent = `${rState.trainerDifficultyPct}%`;
        e.routeLoop.checked = routeEngine.loopRoute;
      }

      // Gearbox readout
      const g = rState.gear;
      const isPhysical = g.style === 'physical';
      e.gearPresetLbl.textContent = g.shortName;
      e.gearPrimary.textContent = g.primaryLabel;
      const tSign = rState.trainerGradePct > 0 ? '+' : '';
      e.gearSub.textContent = isPhysical
        ? `Pure Road Grade • Trainer & Riser ${tSign}${rState.trainerGradePct.toFixed(1)}%`
        : `${g.secondaryLabel} • Ratio ${g.ratio.toFixed(2)} • Trainer ${tSign}${rState.trainerGradePct.toFixed(1)}%`;
      e.btnShiftDown.classList.toggle('hidden', isPhysical);
      e.btnShiftUp.classList.toggle('hidden', isPhysical);
      e.btnFrontRing.classList.toggle('hidden', g.style !== 'sram');
      if (g.style === 'sram') {
        const nextRing = g.chainrings[g.frontIndex === 1 ? 0 : 1];
        e.btnFrontRing.textContent = `⚡ Ring → ${nextRing}T`;
      }
      e.gearPresetSelect.value = g.presetId;

      // Render cassette/gear cog bars ONLY when gear/preset changes
      const cassetteKey = `${g.presetId}:${g.style}:${g.rearPosition}:${g.rearCount}`;
      if (this._lastCassetteKey !== cassetteKey) {
        this._lastCassetteKey = cassetteKey;
        if (isPhysical) {
          e.cassetteBars.innerHTML = `<span class="badge" style="background:rgba(56,189,248,0.14);color:var(--accent);font-size:11px;padding:4px 8px">⛰️ KICKR CLIMB / Rizer Ready</span>`;
        } else {
          const count = g.rearCount;
          let barsHtml = '';
          for (let i = 0; i < count; i++) {
            const hPct = 100 - (i / Math.max(1, count - 1)) * 68;
            const active = i === g.rearPosition - 1 ? 'active' : '';
            barsHtml += `<span class="cassette-cog ${active}" style="height:${hPct.toFixed(0)}%"></span>`;
          }
          e.cassetteBars.innerHTML = barsHtml;
        }
      }

      if (v) {
        e.routeChartTitle.textContent = v.lapHistory.length > 0
          ? `Track Timing & Lap Splits — ${v.lapHistory.length} Laps`
          : `250 m Banking Profile — ${rState.route.velodrome.shortName || rState.route.name}`;
        e.routeMapTitle.textContent = 'Velodrome Track';
        e.routeMapSub.textContent = `${v.lapLengthM} m UCI • ${v.aeroShortName}`;
        if (shouldDrawCharts) {
          drawVelodromeSplitsChart(e.routeEleCanvas, {
            route: rState.route,
            distanceM: rState.distanceM,
            trackState: v,
            ftp,
          });
          drawVelodromeTrackLive(e.routeMapCanvas, {
            route: rState.route,
            distanceM: rState.distanceM,
            trackState: v,
          });
        }
      } else {
        e.routeChartTitle.textContent = `Elevation Profile — ${rState.route.name}`;
        e.routeMapTitle.textContent = 'Course Map';
        e.routeMapSub.textContent = 'Offline GPS';
        if (shouldDrawCharts) {
          drawRouteElevationLive(e.routeEleCanvas, { route: rState.route, distanceM: rState.distanceM, units });
          drawRouteMinimap(e.routeMapCanvas, { route: rState.route, distanceM: rState.distanceM });
        }
      }
    } else {
      e.routeHud.classList.add('hidden');
      e.gearboxPanel.classList.add('hidden');
      e.routeCharts.classList.add('hidden');
    }

    // Hide manual FTMS control bar during Route Sim (Gearbox controls Sim Grade) or Passive Mode
    e.controlBar.classList.toggle('hidden', hasRoute || (isPassive && !devices.simulator.running));
    e.passiveBanner.classList.toggle('hidden', !isPassive);

    // Power display (with smoothing)
    const displayPower = this.app.getSmoothedPower();
    const pZone = getPowerZone(displayPower, ftp);
    e.smoothTag.textContent = settings.powerSmoothingSec > 1 ? `(${settings.powerSmoothingSec}s)` : '(live)';
    e.cardPower.style.setProperty('--metric-color', pZone.color);
    e.powerZone.textContent = `${pZone.key} ${pZone.name}`;
    e.powerZone.style.background = pZone.color;
    e.valPower.textContent = displayPower;
    e.valPctFtp.textContent = `${Math.round((displayPower / ftp) * 100)}% FTP`;
    e.valWkg.textContent = `${(displayPower / weight).toFixed(2)} W/kg`;
    const pmTag = devices.isPowerMatchActive()
      ? ` • PM ${devices.powerMatchOffset >= 0 ? '+' : ''}${devices.powerMatchOffset}W`
      : '';
    if (hasWorkout && wState?.targetWatts) {
      e.valTarget.textContent = `Target ${wState.targetWatts} W${pmTag}`;
    } else if (hasRoute && rState) {
      e.valTarget.textContent = rState.isSupertuck
        ? '⚡ SUPERTUCK'
        : rState.isCoasting
          ? 'COASTING'
          : `Sim ${rState.gear.primaryLabel}`;
    } else if (devices.mode === 'erg' && !isPassive) {
      e.valTarget.textContent = `ERG ${devices.targetPower} W${pmTag}`;
    } else if (devices.mode === 'sim' && !isPassive) {
      const sign = devices.gradePct > 0 ? '+' : '';
      e.valTarget.textContent = `Sim ${sign}${devices.gradePct.toFixed(1)}%`;
    } else if (devices.mode === 'resistance' && !isPassive) {
      e.valTarget.textContent = `Res ${devices.resistancePct}%`;
    } else {
      e.valTarget.textContent = '';
    }

    // Heart Rate
    const hr = tel.hr || 0;
    const hZone = getHrZone(hr, maxHr);
    e.valHr.textContent = hr > 0 ? hr : '--';
    e.hrZone.textContent = hr > 0 ? `${hZone.key} ${hZone.name}` : '—';
    e.hrZone.style.background = hr > 0 ? hZone.color : '#475569';
    e.valHrPct.textContent = hr > 0 ? `${Math.round((hr / maxHr) * 100)}% Max` : 'No HRM';
    e.valAvgHr.textContent = ride.avgHr > 0 ? `Avg ${Math.round(ride.avgHr)}` : 'Avg --';

    // Cadence, Target Cadence & Balance
    const liveCad = tel.cadence || 0;
    e.valCad.textContent = liveCad;
    e.valAvgCad.textContent = `Avg ${Math.round(ride.avgCadence || 0)} rpm`;
    const cadTgt = hasWorkout ? wState?.segment?.cadenceTarget : null;
    if (cadTgt) {
      const diff = Math.abs(liveCad - cadTgt);
      e.valCadTarget.textContent = `Target ${cadTgt} rpm`;
      e.valCadTarget.style.color = liveCad > 0 && diff <= 5 ? '#4ade80' : '#facc15';
      e.valCadTarget.classList.remove('hidden');
    } else {
      e.valCadTarget.classList.add('hidden');
    }
    if (tel.balanceRight != null) {
      const left = Math.round(100 - tel.balanceRight);
      const right = Math.round(tel.balanceRight);
      e.valBalance.textContent = `L ${left}% / R ${right}%`;
    } else {
      e.valBalance.textContent = '';
    }

    // Time / Speed / Distance
    const effectiveSpeed = hasRoute && this.app.lastRouteSpeedKmh != null
      ? this.app.lastRouteSpeedKmh
      : tel.speedKmh;
    e.valTime.textContent = formatDuration(ride.elapsedSec);
    e.valRemTotal.textContent = hasWorkout && wState
      ? `-${formatDuration(wState.totalRemaining)}`
      : hasRoute && rState
        ? rState.velodrome
          ? rState.velodrome.remainingSec != null
            ? `-${formatDuration(rState.velodrome.remainingSec)}`
            : rState.velodrome.targetLaps
              ? `Lap ${rState.velodrome.lapNumber}/${rState.velodrome.targetLaps}`
              : `Lap ${rState.velodrome.lapNumber}`
          : `${formatDistance(rState.remainingM, units)} ${distUnit(units)} left`
        : '';
    e.valSpeed.textContent = `${formatSpeed(effectiveSpeed, units)} ${speedUnit(units)}`;
    e.valDist.textContent = `${formatDistance(ride.distanceMeters, units)} ${distUnit(units)}`;
    const showSimClimb = !hasRoute && (devices.mode === 'sim' || ride.elevationGainM > 0);
    e.valClimb.classList.toggle('hidden', !showSimClimb);
    if (showSimClimb) {
      e.valClimb.textContent = `⛰️ +${formatElevation(ride.elevationGainM, units)}`;
    }

    // Secondary stats
    e.statAvgP.textContent = `${Math.round(ride.avgPower || 0)} W`;
    e.statNp.textContent = `${Math.round(ride.np || 0)} W`;
    e.statIf.textContent = (ride.ifactor || 0).toFixed(2);
    e.statTss.textContent = `${Math.round(ride.tss || 0)}`;
    e.statKj.textContent = `${Math.round(ride.kj || 0)} kJ`;
    e.statMaxP.textContent = `${Math.round(ride.maxPower || 0)} W`;

    // Trainer Mode Controls
    e.modeSwitch.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === devices.mode);
    });

    if (devices.mode === 'erg') {
      e.ctrlDownBig.textContent = '−20W';
      e.ctrlDown.textContent = '−5W';
      e.ctrlUp.textContent = '+5W';
      e.ctrlUpBig.textContent = '+20W';
      e.ctrlReadout.textContent = `${devices.targetPower} W`;
    } else if (devices.mode === 'resistance') {
      e.ctrlDownBig.textContent = '−10%';
      e.ctrlDown.textContent = '−2%';
      e.ctrlUp.textContent = '+2%';
      e.ctrlUpBig.textContent = '+10%';
      e.ctrlReadout.textContent = `${devices.resistancePct}%`;
    } else {
      e.ctrlDownBig.textContent = '−2.0%';
      e.ctrlDown.textContent = '−0.5%';
      e.ctrlUp.textContent = '+0.5%';
      e.ctrlUpBig.textContent = '+2.0%';
      const sign = devices.gradePct > 0 ? '+' : '';
      e.ctrlReadout.textContent = `${sign}${devices.gradePct.toFixed(1)}%`;
    }

    e.biasArea.classList.toggle('hidden', !hasWorkout);
    if (hasWorkout) {
      e.biasReadout.textContent = `${workoutEngine.biasPct}%`;
    }

    e.simStrip.classList.toggle('hidden', !devices.simulator.running);

    // Main Telemetry Chart (throttled on high-frequency BLE packets)
    if (hasWorkout) {
      e.chartTitle.textContent = `Workout Profile & Live Trace — ${workoutEngine.workout.name}`;
      if (shouldDrawCharts) {
        drawWorkoutLiveChart(e.chartCanvas, {
          segments: workoutEngine.segments,
          totalDuration: workoutEngine.totalDuration,
          elapsedSec: workoutEngine.elapsedSec,
          samples: ride.samples,
          ftp,
          maxHr,
          biasPct: workoutEngine.biasPct,
        });
      }
    } else {
      e.chartTitle.textContent = 'Live Telemetry (3-Minute Rolling Window)';
      if (shouldDrawCharts) {
        drawLiveRollingChart(e.chartCanvas, {
          buffer: this.app.rollingBuffer,
          ftp,
          maxHr,
          targetWatts: devices.mode === 'erg' && !hasRoute ? devices.targetPower : 0,
        });
      }
    }
  }
}
