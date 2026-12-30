// ============================================================================
// Floating Mini-HUD (Document Picture-in-Picture)
// Keeps live Watts, Target/Grade, HR, Cadence, Countdown, and quick +/-/Pause
// controls floating always-on-top over YouTube, Netflix, or any other window.
// ============================================================================

import { getPowerZone, formatDuration } from '../utils/metrics.js';

export class MiniHudController {
  constructor(app) {
    this.app = app;
    this.pipWin = null;
    this._els = null;
  }

  get isSupported() {
    return typeof window !== 'undefined';
  }

  get isOpen() {
    return Boolean(this.pipWin && !this.pipWin.closed);
  }

  async toggle() {
    if (this.isOpen) {
      this.close();
      return false;
    }
    return this.open();
  }

  close() {
    if (this.pipWin && !this.pipWin.closed) {
      try { this.pipWin.close(); } catch {}
    }
    this.pipWin = null;
    this._els = null;
    if (this.app.currentView === 'ride') this.app.views.ride.render({ forceCharts: false });
  }

  async open() {
    if (!this.isSupported) return false;
    if (this.isOpen) {
      try { this.pipWin.focus(); } catch {}
      return true;
    }

    const isDesktop = Boolean(window.veloforgeDesktop?.isDesktop);
    let pipWin = null;

    // 1. In Chromium browsers (outside Electron, where Document PiP isn't wired to a native window),
    //    prefer native Always-on-Top Document Picture-in-Picture.
    if (!isDesktop && 'documentPictureInPicture' in window) {
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen().catch(() => {});
        }
        pipWin = await window.documentPictureInPicture.requestWindow({
          width: 460,
          height: 154,
        });
      } catch {
        pipWin = null;
      }
    }

    // 2. Fallback to a compact floating popup window (in VeloForge Desktop this opens as a
    //    native always-on-top Electron window once desktop/main.js allows 'veloforge_minihud').
    if (!pipWin) {
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen().catch(() => {});
        }
        pipWin = window.open(
          '',
          'veloforge_minihud',
          'popup=yes,width=460,height=162,resizable=yes,menubar=no,toolbar=no,location=no,status=no'
        );
      } catch {
        pipWin = null;
      }
    }

    if (!pipWin || pipWin.closed) {
      this.app.toast(
        isDesktop
          ? 'Floating Mini-HUD needs a newer VeloForge Desktop (.exe) build — or use Chrome/Edge for instant always-on-top PiP.'
          : 'Mini-HUD popup was blocked — allow pop-ups for this site or use Chrome/Edge.',
        'info'
      );
      return false;
    }

    try {
      this.pipWin = pipWin;
      const doc = pipWin.document;
      if (doc.head) doc.head.innerHTML = '';
      if (doc.body) doc.body.innerHTML = '';
      const isLight = document.documentElement.dataset.theme === 'light';

      doc.title = 'VeloForge Mini-HUD';
      const style = doc.createElement('style');
      style.textContent = `
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
          font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          background: ${isLight ? '#f8fafc' : '#090d14'};
          color: ${isLight ? '#0f172a' : '#f8fafc'};
          height: 100vh;
          display: flex;
          flex-direction: column;
          overflow: hidden;
          user-select: none;
        }
        .accent-bar { height: 4px; width: 100%; background: #38bdf8; transition: background 0.2s ease; flex-shrink: 0; }
        .hud {
          flex: 1;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          padding: 8px 12px 9px;
          gap: 6px;
        }
        .top-row {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 10px;
        }
        .metrics {
          display: flex;
          align-items: baseline;
          gap: 14px;
        }
        .metric-main {
          display: flex;
          align-items: baseline;
          gap: 3px;
        }
        .val-pwr {
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 40px;
          font-weight: 800;
          line-height: 1;
          font-variant-numeric: tabular-nums;
        }
        .unit { font-size: 12px; font-weight: 700; opacity: 0.65; }
        .sub-stat {
          display: flex;
          flex-direction: column;
          line-height: 1.1;
        }
        .sub-lbl { font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.06em; opacity: 0.6; font-weight: 700; }
        .sub-val {
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 20px;
          font-weight: 800;
          font-variant-numeric: tabular-nums;
        }
        .right-col { text-align: right; line-height: 1.15; }
        .timer {
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 22px;
          font-weight: 800;
          color: #38bdf8;
          font-variant-numeric: tabular-nums;
        }
        .target-lbl { font-size: 11px; font-weight: 700; opacity: 0.78; }
        .bottom-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          border-top: 1px solid ${isLight ? 'rgba(15,23,42,0.12)' : 'rgba(148,163,184,0.16)'};
          padding-top: 6px;
        }
        .seg-label {
          font-size: 11.5px;
          font-weight: 600;
          opacity: 0.82;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          flex: 1;
        }
        .btns { display: flex; gap: 5px; flex-shrink: 0; }
        button {
          background: ${isLight ? '#e2e8f0' : '#161f30'};
          color: ${isLight ? '#0f172a' : '#f8fafc'};
          border: 1px solid ${isLight ? 'rgba(15,23,42,0.2)' : 'rgba(148,163,184,0.28)'};
          border-radius: 6px;
          padding: 4px 9px;
          font-size: 12px;
          font-weight: 700;
          cursor: pointer;
        }
        button:hover { background: ${isLight ? '#cbd5e1' : '#1e2a40'}; }
        button.primary { background: #16a34a; border-color: #22c55e; color: #fff; }
      `;
      doc.head.appendChild(style);

      doc.body.innerHTML = `
        <div class="accent-bar" id="pip-bar"></div>
        <div class="hud">
          <div class="top-row">
            <div class="metrics">
              <div class="metric-main">
                <span class="val-pwr" id="pip-pwr">0</span>
                <span class="unit">W</span>
              </div>
              <div class="sub-stat">
                <span class="sub-lbl">HR</span>
                <span class="sub-val" id="pip-hr" style="color:#f43f5e">--</span>
              </div>
              <div class="sub-stat">
                <span class="sub-lbl">CAD</span>
                <span class="sub-val" id="pip-cad">0</span>
              </div>
            </div>
            <div class="right-col">
              <div class="timer" id="pip-time">00:00</div>
              <div class="target-lbl" id="pip-target">Free Ride</div>
            </div>
          </div>
          <div class="bottom-row">
            <div class="seg-label" id="pip-seg">Ready to ride</div>
            <div class="btns">
              <button type="button" id="pip-down" title="Decrease Target / Bias / Gear">−</button>
              <button type="button" id="pip-up" title="Increase Target / Bias / Gear">+</button>
              <button type="button" id="pip-lap" title="Mark Manual Lap">🏁</button>
              <button type="button" id="pip-play" class="primary" title="Start / Pause / Resume">▶</button>
            </div>
          </div>
        </div>
      `;

      const q = (id) => doc.getElementById(id);
      this._els = {
        bar: q('pip-bar'),
        pwr: q('pip-pwr'),
        hr: q('pip-hr'),
        cad: q('pip-cad'),
        time: q('pip-time'),
        target: q('pip-target'),
        seg: q('pip-seg'),
        down: q('pip-down'),
        up: q('pip-up'),
        lap: q('pip-lap'),
        play: q('pip-play'),
      };

      this._els.down.addEventListener('click', () => {
        if (this.app.routeEngine.hasRoute) this.app.shiftGear(-1);
        else if (this.app.workoutEngine.hasWorkout) this.app.adjustWorkoutBias(-2);
        else this.app.adjustTrainerControl(-1);
        this.update();
      });
      this._els.up.addEventListener('click', () => {
        if (this.app.routeEngine.hasRoute) this.app.shiftGear(1);
        else if (this.app.workoutEngine.hasWorkout) this.app.adjustWorkoutBias(2);
        else this.app.adjustTrainerControl(1);
        this.update();
      });
      this._els.lap.addEventListener('click', () => {
        this.app.markLap('manual');
        this.update();
      });
      this._els.play.addEventListener('click', () => {
        if (!this.app.ride.active || this.app.ride.paused) this.app.startOrResumeRide();
        else this.app.pauseRide();
        this.update();
      });

      const onClosed = () => {
        this.pipWin = null;
        this._els = null;
        if (this.app.currentView === 'ride') this.app.views.ride.render({ forceCharts: false });
      };
      pipWin.addEventListener('pagehide', onClosed);
      pipWin.addEventListener('beforeunload', onClosed);

      this.update();
      if (this.app.currentView === 'ride') this.app.views.ride.render({ forceCharts: false });
      return true;
    } catch (err) {
      this.app.toast(`Could not open Mini-HUD: ${err?.message || 'unsupported'}`, 'info');
      return false;
    }
  }

  update() {
    if (!this.isOpen || !this._els) return;
    const { settings, ride, devices, workoutEngine, routeEngine } = this.app;
    const tel = devices.telemetry;
    const ftp = settings.ftp || 250;
    const pwr = this.app.getSmoothedPower();
    const zone = getPowerZone(pwr, ftp);

    this._els.bar.style.background = zone.color;
    this._els.pwr.textContent = pwr;
    this._els.hr.textContent = tel.hr > 0 ? tel.hr : '--';
    this._els.cad.textContent = tel.cadence || 0;

    if (workoutEngine.hasWorkout) {
      const ws = workoutEngine.getCurrentState();
      this._els.time.textContent = formatDuration(ws?.segRemaining ?? ride.elapsedSec);
      this._els.target.textContent = ws?.targetWatts
        ? `Target ${ws.targetWatts} W (${workoutEngine.biasPct}%)`
        : 'Free Ride Block';
      if (ws?.rampTest?.warningCountdownSec != null) {
        this._els.seg.textContent = `⚠ Recovery cooldown in ${ws.rampTest.warningCountdownSec}s`;
      } else if (ws?.rampTest?.ended && ws?.rampTest?.estimatedFtp) {
        this._els.seg.textContent = `${ws?.segment?.label || 'Cooldown'} • Est. FTP ${ws.rampTest.estimatedFtp} W`;
      } else {
        this._els.seg.textContent = ws?.segment?.label || workoutEngine.workout.name;
      }
    } else if (routeEngine.hasRoute) {
      const rs = routeEngine.getCurrentState();
      const sign = rs.roadGradePct > 0 ? '+' : '';
      this._els.time.textContent = formatDuration(ride.elapsedSec);
      this._els.target.textContent = `${sign}${rs.roadGradePct.toFixed(1)}% • ${rs.gear.primaryLabel}`;
      this._els.seg.textContent = rs.route.name;
    } else {
      this._els.time.textContent = formatDuration(ride.elapsedSec);
      this._els.target.textContent = devices.mode === 'erg'
        ? `ERG ${devices.targetPower} W`
        : devices.mode === 'sim'
          ? `Sim ${devices.gradePct >= 0 ? '+' : ''}${devices.gradePct.toFixed(1)}%`
          : `Res ${devices.resistancePct}%`;
      this._els.seg.textContent = ride.active ? (ride.paused ? 'Paused' : 'Free Ride') : 'Ready to ride';
    }

    this._els.lap.style.display = ride.active ? 'inline-block' : 'none';
    this._els.play.textContent = (!ride.active || ride.paused) ? '▶' : '⏸';
  }
}
