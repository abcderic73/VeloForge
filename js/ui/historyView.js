// ============================================================================
// Ride History View (IndexedDB Rides, Zone Breakdown, .FIT & .TCX Export)
// ============================================================================

import { POWER_ZONES, AI_COACH_CONFIG } from '../config.js';
import {
  formatDuration,
  formatDurationLong,
  formatDistance,
  formatSpeed,
  formatElevation,
  distUnit,
  speedUnit,
  getPowerZone,
  computePeakPowers,
} from '../utils/metrics.js';
import {
  computePmcSeries,
  computeRideTotalsTable,
  computeVolumeTrendBuckets,
} from '../training/pmc.js';
import {
  drawHistoryDetailChart,
  drawPmcChart,
  drawVolumeTrendChart,
} from '../charts/canvasCharts.js';
import { downloadFit } from '../export/fit.js';
import { downloadTcx } from '../export/tcx.js';
import { isNativeAndroidApp, formatQuotaResetCountdown } from '../integrations/aiCoach.js';

const TOTALS_MODE_KEY = 'veloforge_history_totals_mode';

function loadSavedTotalsMode() {
  try {
    const v = localStorage.getItem(TOTALS_MODE_KEY);
    return v === 'rolling' ? 'rolling' : 'calendar';
  } catch {
    return 'calendar';
  }
}

export class HistoryView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this.selectedRideId = null;
    this.includeGpsOnExport = true;
    this.debriefBusyRideId = null;
    this.debriefError = null;
    this.totalsMode = loadSavedTotalsMode(); // 'calendar' | 'rolling' (strictly one shown at a time)
    this.activityFilter = 'all';             // 'all' | 'indoor' | 'outdoor'
    this.trendTab = 'pmc';                   // 'pmc' | 'weekly' | 'monthly'
    this.pmcDays = 90;                       // 90 | 180 | 365
    this.volumeMetric = 'distance';          // 'time' | 'distance' | 'elevation' | 'tss'
    this.trendsExpanded = true;
  }

  render() {
    const rides = this.app.rides || [];
    const extRides = this.app.externalActivities || [];
    const { units, ftp, maxHr } = this.app.settings;
    const hasAnyExternalConnection = Boolean(this.app.strava.isConnected || this.app.intervals.isConnected);
    const showSummaryPanel = rides.length > 0 || extRides.length > 0 || hasAnyExternalConnection;

    if (!showSummaryPanel) {
      this.container.innerHTML = `
        <div class="empty-state">
          <h3 style="margin-top:0;color:var(--text-0)">No Recorded Rides Yet</h3>
          <p>Start a ride (with a real BLE trainer or the built-in Simulator) and click <strong>Finish &amp; Save</strong> to store it here, or connect <strong>Strava</strong> / <strong>Intervals.icu</strong> in Settings to pull in your ride totals &amp; fitness trends.</p>
          <p>Saved rides are stored locally in your browser (IndexedDB) and can be exported as <code>.fit</code> or <code>.tcx</code> files for Strava, Garmin Connect, or Intervals.icu.</p>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:12px">
            <button class="btn btn-primary" id="hv-go-ride">⚡ Go to Ride Dashboard</button>
            <button class="btn btn-ghost" id="hv-go-settings">🔗 Connect Strava / Intervals</button>
          </div>
        </div>
      `;
      this.container.querySelector('#hv-go-ride')?.addEventListener('click', () => this.app.navigate('ride'));
      this.container.querySelector('#hv-go-settings')?.addEventListener('click', () => this.app.navigate('settings'));
      return;
    }

    const pmc = computePmcSeries({
      localRides: rides,
      externalActivities: extRides,
      ftp: ftp || 250,
      days: this.pmcDays,
    });
    const totals = computeRideTotalsTable({
      unifiedRides: pmc.unifiedRides,
      ftp: ftp || 250,
      mode: this.totalsMode,
      filter: this.activityFilter,
    });
    const trendBuckets = this.trendTab === 'pmc'
      ? []
      : computeVolumeTrendBuckets({
          unifiedRides: pmc.unifiedRides,
          ftp: ftp || 250,
          bucket: this.trendTab === 'monthly' ? 'monthly' : 'weekly',
          count: 12,
          filter: this.activityFilter,
        });

    const summaryHtml = this._renderSummarySection({ totals, pmc, units });

    if (rides.length === 0) {
      this.container.innerHTML = `
        <div class="history-page">
          ${summaryHtml}
          <div class="empty-state" style="padding:28px 20px">
            <h3 style="margin-top:0;color:var(--text-0)">No Local VeloForge Rides Recorded Yet</h3>
            <p>Your connected totals &amp; fitness trends appear above. Record a session on VeloForge to inspect second-by-second power/HR telemetry, peak power PRs, lap splits, and AI Coach debriefs here.</p>
            <button class="btn btn-primary" id="hv-go-ride" style="margin-top:8px">⚡ Go to Ride Dashboard</button>
          </div>
        </div>
      `;
      this._bindSummaryEvents({ pmc, trendBuckets, units });
      this.container.querySelector('#hv-go-ride')?.addEventListener('click', () => this.app.navigate('ride'));
      return;
    }

    if (!this.selectedRideId || !rides.some((r) => r.id === this.selectedRideId)) {
      this.selectedRideId = rides[0].id;
    }
    const selected = rides.find((r) => r.id === this.selectedRideId) || rides[0];
    const zoneDist = computePowerZoneDistribution(selected.samples || [], selected.ftpUsed || ftp || 250);
    const hasGps = (selected.samples || []).some((s) => s.lat != null && s.lon != null);
    const weightKg = this.app.settings.weightKg || 75;
    const peaks = computePeakPowers(selected.samples || [], [5, 60, 300, 1200]);
    const allTimePeaks = computeAllTimePeaks(rides);
    const lapRows = computeDisplayLapRows(selected);

    this.container.innerHTML = `
      <div class="history-page">
        ${summaryHtml}

        <div class="history-layout">
        <!-- Rides List -->
        <div class="ride-list">
          ${rides.map((r) => `
            <div class="ride-item ${r.id === selected.id ? 'active' : ''}" data-ride-id="${esc(r.id)}">
              <div class="ride-item-title">${esc(r.title || 'Indoor Ride')}</div>
              <div class="ride-item-date">${new Date(r.startedAt).toLocaleString()}</div>
              <div class="ride-item-stats">
                <span>${formatDuration(r.durationSec)}</span>
                <span>${Math.round(r.avgPower || 0)}W avg</span>
                <span>TSS ${Math.round(r.tss || 0)}</span>
                <span>${formatDistance(r.distanceMeters, units)} ${distUnit(units)}</span>
                ${r.elevationGainM > 0 ? `<span>⛰️ +${formatElevation(r.elevationGainM, units)}</span>` : ''}
                ${r.simulated ? `<span style="color:#c084fc;font-weight:700">🎮 Simulated</span>` : ''}
                ${r.stravaActivityUrl ? `<span style="color:#FC4C02;font-weight:700">Strava ✓</span>` : ''}
                ${r.intervalsActivityUrl ? `<span style="color:#10b981;font-weight:700">Intervals ✓</span>` : ''}
              </div>
            </div>
          `).join('')}
        </div>

        <!-- Selected Ride Detail -->
        <div style="display:flex;flex-direction:column;gap:14px">
          <div class="card">
            <div class="card-header" style="flex-wrap:wrap">
              <div>
                <h3 class="card-title" style="font-size:18px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <span>${esc(selected.title || 'Indoor Ride')}</span>
                  ${selected.rpe ? `<span class="badge" style="background:rgba(56,189,248,0.16);color:var(--accent);font-size:11px">RPE ${selected.rpe}/10</span>` : ''}
                  ${selected.compliance?.scorePct != null ? `<span class="badge" style="background:rgba(34,197,94,0.16);color:#22c55e;font-size:11px">Compliance ${selected.compliance.scorePct}%</span>` : ''}
                  ${selected.compliance?.aerobicDecouplingPct != null ? `<span class="badge" style="background:rgba(245,158,11,0.14);color:#f59e0b;font-size:11px" title="Aerobic Decoupling (Pw:Hr drift). Under 5% indicates strong aerobic durability.">Pw:Hr ${selected.compliance.aerobicDecouplingPct > 0 ? '+' : ''}${selected.compliance.aerobicDecouplingPct}%</span>` : ''}
                  ${selected.simulated ? `<span class="badge" style="background:rgba(168,85,247,0.18);color:#c084fc;font-size:11px">🎮 Simulated</span>` : ''}
                </h3>
                <div class="card-sub">${new Date(selected.startedAt).toLocaleString()} • FTP used: ${selected.ftpUsed || ftp} W${selected.laps?.length > 1 ? ` • ${selected.laps.length} laps` : ''}</div>
              </div>
              <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
                ${hasGps ? `
                  <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-1);padding:5px 10px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border-strong);cursor:pointer" title="Checked: exports as Strava Virtual Ride (sub_sport=58) with GPS map & elevation (off outdoor KOMs). Unchecked: Indoor Ride with no GPS map.">
                    <input type="checkbox" id="hv-chk-gps" ${this.includeGpsOnExport ? 'checked' : ''} style="accent-color:var(--accent);cursor:pointer" />
                    <span>Virtual Ride Map (GPS)</span>
                  </label>
                ` : ''}
                ${selected.simulated ? `
                  <span class="badge" style="padding:6px 10px;background:rgba(168,85,247,0.12);border:1px solid rgba(168,85,247,0.32);color:#c084fc;font-size:12px" title="Rides recorded using the Virtual Trainer Simulator cannot be posted to Strava or Intervals.icu to protect metrics and segments.">
                    🚫 Uploads Disabled (Simulated)
                  </span>
                ` : `
                  ${selected.stravaActivityUrl ? `
                    <a class="strava-synced-badge" href="${esc(selected.stravaActivityUrl)}" target="_blank" rel="noopener">
                      View on Strava ↗
                    </a>
                  ` : this.app.strava.isConnected ? `
                    <button class="btn btn-strava btn-sm" id="hv-btn-strava">⬆ Upload to Strava</button>
                  ` : `
                    <button class="btn btn-ghost btn-sm" id="hv-btn-strava-setup" title="Connect Strava in Settings for 1-click uploads">Connect Strava</button>
                  `}
                  ${selected.intervalsActivityUrl ? `
                    <a class="intervals-synced-badge" href="${esc(selected.intervalsActivityUrl)}" target="_blank" rel="noopener">
                      View on Intervals.icu ↗
                    </a>
                  ` : this.app.intervals.isConnected ? `
                    <button class="btn btn-intervals btn-sm" id="hv-btn-intervals">⬆ Upload to Intervals.icu</button>
                  ` : ''}
                `}
                <button class="btn btn-ghost btn-sm" id="hv-btn-edit">✎ Edit</button>
                <button class="btn btn-primary btn-sm" id="hv-btn-fit">⬇ Export .FIT</button>
                <button class="btn btn-ghost btn-sm" id="hv-btn-tcx">⬇ Export .TCX</button>
                <button class="btn btn-danger btn-sm" id="hv-btn-del">🗑️ Delete</button>
              </div>
            </div>

            ${selected.notes ? `
              <div style="margin-bottom:12px;padding:9px 12px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);font-size:12.5px;color:var(--text-1);white-space:pre-wrap">${esc(selected.notes)}</div>
            ` : ''}

            <div class="metrics-strip">
              <div class="mini-stat">
                <div class="mini-stat-label">Duration</div>
                <div class="mini-stat-value">${formatDuration(selected.durationSec)}</div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-label">${selected.elevationGainM > 0 ? 'Distance / Climb' : 'Distance'}</div>
                <div class="mini-stat-value">${formatDistance(selected.distanceMeters, units)} ${distUnit(units)}${selected.elevationGainM > 0 ? ` • +${formatElevation(selected.elevationGainM, units)}` : ''}</div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-label">Avg / NP</div>
                <div class="mini-stat-value">${Math.round(selected.avgPower || 0)} / ${Math.round(selected.np || 0)} W</div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-label">IF / TSS</div>
                <div class="mini-stat-value">${(selected.ifactor || 0).toFixed(2)} / ${Math.round(selected.tss || 0)}</div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-label">Avg / Max HR</div>
                <div class="mini-stat-value">${selected.avgHr ? `${Math.round(selected.avgHr)} / ${Math.round(selected.maxHr)}` : '--'}</div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-label">Work / Speed</div>
                <div class="mini-stat-value">${Math.round(selected.kj || 0)} kJ • ${formatSpeed(selected.avgSpeedKmh, units)} ${speedUnit(units)}</div>
              </div>
            </div>
          </div>

          ${!selected.simulated ? this._renderCoachDebriefCard(selected) : ''}

          <div class="chart-card">
            <div class="card-header" style="margin-bottom:8px">
              <h3 class="card-title">Power & Heart Rate Telemetry</h3>
              <div class="chart-legend">
                <span class="legend-item"><span class="legend-swatch" style="background:#38bdf8"></span>Power</span>
                <span class="legend-item"><span class="legend-swatch" style="background:#f43f5e"></span>Heart Rate</span>
                <span class="legend-item"><span class="legend-swatch" style="background:#eab308"></span>Target</span>
              </div>
            </div>
            <div class="chart-wrap">
              <canvas id="hv-detail-chart"></canvas>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Peak Power Efforts</h3>
              <span class="card-sub">Best average watts &amp; W/kg (${weightKg} kg)</span>
            </div>
            <div class="metrics-strip" style="grid-template-columns:repeat(4,1fr)">
              ${[
                { dur: 5, label: '5 sec' },
                { dur: 60, label: '1 min' },
                { dur: 300, label: '5 min' },
                { dur: 1200, label: '20 min' },
              ].map(({ dur, label }) => {
                const w = peaks[dur];
                const isPr = !selected.simulated && w != null && w > 0 && w >= (allTimePeaks[dur] || 0);
                return `
                  <div class="mini-stat">
                    <div class="mini-stat-label" style="display:flex;align-items:center;justify-content:space-between;gap:4px">
                      <span>${label}</span>
                      ${isPr ? `<span style="color:#facc15;font-weight:800;font-size:10px">🏆 PR</span>` : ''}
                    </div>
                    <div class="mini-stat-value">${w != null ? `${w} W` : '--'}</div>
                    <div style="font-size:11px;color:var(--text-2);margin-top:2px" class="mono">
                      ${w != null ? `${(w / weightKg).toFixed(2)} W/kg` : 'Ride shorter'}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          ${lapRows.length > 1 ? `
          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Lap Splits (${lapRows.length})</h3>
              <span class="card-sub">Included automatically in .FIT &amp; .TCX exports</span>
            </div>
            <div style="overflow-x:auto">
              <table style="width:100%;border-collapse:collapse;font-size:12.5px">
                <thead>
                  <tr style="border-bottom:1px solid var(--border);color:var(--text-2);text-align:left;font-size:11px;text-transform:uppercase">
                    <th style="padding:6px 8px">#</th>
                    <th style="padding:6px 8px">Lap</th>
                    <th style="padding:6px 8px">Duration</th>
                    <th style="padding:6px 8px">Avg Power</th>
                    <th style="padding:6px 8px">Avg HR</th>
                    <th style="padding:6px 8px">Avg Cad</th>
                  </tr>
                </thead>
                <tbody>
                  ${lapRows.map((l, idx) => `
                    <tr style="border-bottom:1px solid var(--border)">
                      <td class="mono" style="padding:6px 8px;color:var(--text-2)">${idx + 1}</td>
                      <td style="padding:6px 8px;font-weight:600">${esc(l.label)}</td>
                      <td class="mono" style="padding:6px 8px">${formatDuration(l.durationSec)}</td>
                      <td class="mono" style="padding:6px 8px;font-weight:700">${l.avgPower} W</td>
                      <td class="mono" style="padding:6px 8px">${l.avgHr ? `${l.avgHr} bpm` : '--'}</td>
                      <td class="mono" style="padding:6px 8px">${l.avgCadence ? `${l.avgCadence} rpm` : '--'}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
          ` : ''}

          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Time in Power Zones</h3>
              <span class="card-sub">Based on FTP ${selected.ftpUsed || ftp} W</span>
            </div>
            <div class="zone-bars">
              ${zoneDist.map((z) => `
                <div class="zone-bar-row">
                  <span style="font-weight:700;color:${z.color}">${z.key} ${z.name.split(' ')[0]}</span>
                  <div class="zone-track">
                    <div class="zone-fill" style="width:${z.pct.toFixed(1)}%;background:${z.color}"></div>
                  </div>
                  <span class="mono" style="text-align:right">${formatDuration(z.sec)}</span>
                  <span class="mono" style="color:var(--text-2);text-align:right">${Math.round(z.pct)}%</span>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      </div>
      </div>
    `;

    this._bindSummaryEvents({ pmc, trendBuckets, units });

    requestAnimationFrame(() => {
      const canvas = this.container.querySelector('#hv-detail-chart');
      drawHistoryDetailChart(canvas, selected, selected.ftpUsed || ftp, maxHr);
    });

    this.container.querySelectorAll('.ride-item').forEach((el) => {
      el.addEventListener('click', () => {
        this.selectedRideId = el.dataset.rideId;
        this.render();
      });
    });

    const gpsChk = this.container.querySelector('#hv-chk-gps');
    if (gpsChk) {
      gpsChk.addEventListener('change', () => {
        this.includeGpsOnExport = gpsChk.checked;
      });
    }

    const stravaBtn = this.container.querySelector('#hv-btn-strava');
    if (stravaBtn) {
      stravaBtn.addEventListener('click', async () => {
        const includeGps = hasGps ? this.includeGpsOnExport : false;
        stravaBtn.disabled = true;
        stravaBtn.textContent = 'Uploading…';
        try {
          await this.app.uploadRideToStrava(selected.id, {
            includeGps,
            onStatus: (msg) => { stravaBtn.textContent = msg; },
          });
        } catch {
          stravaBtn.disabled = false;
          stravaBtn.textContent = '⬆ Upload to Strava';
        }
      });
    }

    const stravaSetupBtn = this.container.querySelector('#hv-btn-strava-setup');
    if (stravaSetupBtn) {
      stravaSetupBtn.addEventListener('click', () => this.app.navigate('settings'));
    }

    const intervalsBtn = this.container.querySelector('#hv-btn-intervals');
    if (intervalsBtn) {
      intervalsBtn.addEventListener('click', async () => {
        const includeGps = hasGps ? this.includeGpsOnExport : false;
        intervalsBtn.disabled = true;
        intervalsBtn.textContent = 'Uploading…';
        try {
          await this.app.uploadRideToIntervals(selected.id, {
            includeGps,
            onStatus: (msg) => { intervalsBtn.textContent = msg; },
          });
        } catch {
          intervalsBtn.disabled = false;
          intervalsBtn.textContent = '⬆ Upload to Intervals.icu';
        }
      });
    }

    this.container.querySelector('#hv-btn-edit')?.addEventListener('click', () => {
      this.app.openEditRideModal(selected.id);
    });

    this.container.querySelector('#hv-btn-debrief-signin')?.addEventListener('click', () => {
      this.app.openAuthModal('signin');
    });

    this.container.querySelector('#hv-btn-debrief')?.addEventListener('click', async () => {
      this.debriefBusyRideId = selected.id;
      this.debriefError = null;
      this.render();
      try {
        await this.app.generateRideDebrief(selected.id);
        this.debriefBusyRideId = null;
        this.render();
      } catch (err) {
        this.debriefBusyRideId = null;
        this.debriefError = err?.message || 'Could not generate Coach Debrief.';
        this.render();
      }
    });

    this.container.querySelector('#hv-btn-fit').addEventListener('click', () => {
      const includeGps = hasGps ? this.includeGpsOnExport : false;
      downloadFit(selected, { includeGps });
      const label = hasGps
        ? (includeGps ? 'Virtual Ride .FIT (with GPS map & elevation)' : 'Indoor Ride .FIT (no GPS map)')
        : selected.elevationGainM > 0
          ? 'Indoor Ride .FIT (with elevation)'
          : '.FIT file';
      this.app.toast(
        selected.simulated
          ? `Downloaded simulated ${label} (local testing only — not for Strava).`
          : `Downloaded ${label} — ready for Strava / Garmin / Intervals.icu!`,
        'success'
      );
    });

    this.container.querySelector('#hv-btn-tcx').addEventListener('click', () => {
      const includeGps = hasGps ? this.includeGpsOnExport : false;
      downloadTcx(selected, { includeGps });
      const label = hasGps && includeGps
        ? 'Virtual Ride .TCX'
        : !hasGps && selected.elevationGainM > 0
          ? 'Indoor .TCX (with elevation)'
          : 'Indoor .TCX';
      this.app.toast(`Downloaded ${label} file!`, 'success');
    });

    this.container.querySelector('#hv-btn-del').addEventListener('click', async () => {
      await this.app.deleteRide(selected.id);
      this.selectedRideId = null;
      this.render();
    });
  }

  _renderSummarySection({ totals, pmc, units }) {
    const cur = pmc.current;
    const stravaConnected = this.app.strava.isConnected && !this.app.externalNeedsReconnect?.strava;
    const intervalsConnected = this.app.intervals.isConnected && !this.app.externalNeedsReconnect?.intervals;
    const reconnectNeeded = [
      this.app.externalNeedsReconnect?.strava ? 'Strava' : null,
      this.app.externalNeedsReconnect?.intervals ? 'Intervals.icu' : null,
    ].filter(Boolean);

    const sourceBadges = [];
    if (stravaConnected) {
      sourceBadges.push(`<span class="history-source-pill source-strava" title="Primary external ride source">Strava</span>`);
    }
    sourceBadges.push(`<span class="history-source-pill source-vf" title="Local VeloForge recorded rides">VeloForge</span>`);
    if (intervalsConnected) {
      sourceBadges.push(`<span class="history-source-pill source-intervals" title="Intervals.icu cycling activities">Intervals.icu</span>`);
    }

    const modeHint = this.totalsMode === 'calendar'
      ? 'Calendar totals (This Week Mon–Sun, This Month, YTD) compared against prior period.'
      : 'Rolling window totals (Last 7d, 30d, 365d) compared against the immediately preceding window.';

    const avg4w = totals.weeklyAvg4w;
    const unitDist = distUnit(units);

    return `
      <section class="history-overview-grid" aria-label="Training totals and fitness trends">
        <!-- Weekly / Monthly / Yearly Comparison Table -->
        <div class="card history-totals-card">
          <div class="card-header history-totals-header">
            <div>
              <h3 class="card-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span>📊 Ride Totals</span>
                <span class="history-source-pills">${sourceBadges.join('')}</span>
              </h3>
              <div class="card-sub">${modeHint}</div>
            </div>
            <div class="history-totals-controls">
              <div class="segmented segmented-sm" role="group" aria-label="Totals period mode">
                <button type="button" data-totals-mode="calendar" class="${this.totalsMode === 'calendar' ? 'active' : ''}" title="This Week, This Month, Year to Date">Calendar</button>
                <button type="button" data-totals-mode="rolling" class="${this.totalsMode === 'rolling' ? 'active' : ''}" title="Rolling 7, 30, and 365 days">Rolling</button>
              </div>
              <div class="segmented segmented-sm" role="group" aria-label="Ride type filter">
                <button type="button" data-activity-filter="all" class="${this.activityFilter === 'all' ? 'active' : ''}">All</button>
                <button type="button" data-activity-filter="indoor" class="${this.activityFilter === 'indoor' ? 'active' : ''}">Indoor</button>
                <button type="button" data-activity-filter="outdoor" class="${this.activityFilter === 'outdoor' ? 'active' : ''}">Outdoor</button>
              </div>
              ${(this.app.strava.isConnected || this.app.intervals.isConnected) ? `
                <button type="button" class="btn btn-ghost btn-sm" id="hv-btn-sync-ext" ${this.app.externalSyncing ? 'disabled' : ''}>
                  ${this.app.externalSyncing ? 'Syncing…' : '↻ Sync'}
                </button>
              ` : `
                <button type="button" class="btn btn-ghost btn-sm" id="hv-btn-connect-sources" title="Connect Strava or Intervals.icu in Settings to include outdoor &amp; multi-platform rides">
                  + Connect Strava
                </button>
              `}
            </div>
          </div>

          ${reconnectNeeded.length ? `
            <div class="history-notice-bar warn">
              <span>Reconnect <strong>${esc(reconnectNeeded.join(' / '))}</strong> in Settings to grant activity read permissions for full totals.</span>
              <button type="button" class="btn btn-ghost btn-sm" id="hv-btn-reconnect-ext">Settings →</button>
            </div>
          ` : ''}

          ${this.app.stravaHistoryTruncated ? `
            <div class="history-notice-bar info">
              <span>Strava returned its 50-activity cap. Deploy the updated Strava auth Worker pagination and click <strong>↻ Sync</strong> to load full-year Strava history.</span>
            </div>
          ` : ''}

          <div class="history-table-wrap">
            <table class="history-totals-table">
              <thead>
                <tr>
                  <th>Period</th>
                  <th class="num">Rides</th>
                  <th class="num">Time</th>
                  <th class="num">Distance</th>
                  <th class="num">Elevation</th>
                  <th class="num">TSS</th>
                </tr>
              </thead>
              <tbody>
                ${totals.rows.map((row) => {
                  const splitText = row.rides > 0 && row.indoorCount > 0 && row.outdoorCount > 0
                    ? `${row.indoorCount} in · ${row.outdoorCount} out`
                    : row.rides > 0
                      ? (row.outdoorCount > 0 ? 'Outdoor' : 'Indoor')
                      : '';
                  return `
                    <tr>
                      <td>
                        <div class="ht-period-name">${esc(row.label)}</div>
                        <div class="ht-period-sub">${esc(row.sublabel)} · vs ${esc(row.prev.label)}</div>
                      </td>
                      <td class="num">
                        <div class="ht-val mono">${row.rides}</div>
                        ${splitText ? `<div class="ht-sub">${esc(splitText)}</div>` : `<div class="ht-sub">prev ${row.prev.rides}</div>`}
                      </td>
                      <td class="num" title="${esc(row.prev.label)}: ${formatHoursMins(row.prev.durationSec)}">
                        <div class="ht-val mono">${formatHoursMins(row.durationSec)}</div>
                        ${renderDeltaPill(row.deltas.durationPct, row.durationSec, row.prev.durationSec)}
                      </td>
                      <td class="num" title="${esc(row.prev.label)}: ${formatTotalDistance(row.prev.distanceMeters, units)} ${unitDist}">
                        <div class="ht-val mono">${formatTotalDistance(row.distanceMeters, units)} <span class="ht-unit">${unitDist}</span></div>
                        ${renderDeltaPill(row.deltas.distancePct, row.distanceMeters, row.prev.distanceMeters)}
                      </td>
                      <td class="num" title="${esc(row.prev.label)}: +${formatTotalElevation(row.prev.elevationGainM, units)}">
                        <div class="ht-val mono">${row.elevationGainM > 0 ? `+${formatTotalElevation(row.elevationGainM, units)}` : `0 ${units === 'imperial' ? 'ft' : 'm'}`}</div>
                        ${renderDeltaPill(row.deltas.elevationPct, row.elevationGainM, row.prev.elevationGainM)}
                      </td>
                      <td class="num" title="${esc(row.prev.label)}: ${row.prev.tss.toLocaleString()} TSS">
                        <div class="ht-val mono">${row.tss.toLocaleString()}</div>
                        ${renderDeltaPill(row.deltas.tssPct, row.tss, row.prev.tss)}
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <!-- Fitness & Volume Trends Card -->
        <div class="card history-trends-card">
          <div class="card-header history-totals-header" style="margin-bottom:${this.trendsExpanded ? '12px' : '0'}">
            <div>
              <h3 class="card-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span>📈 Fitness &amp; Volume Trends</span>
                <span class="badge" style="background:${cur.statusColor}22;color:${cur.statusColor};border:1px solid ${cur.statusColor}55;font-size:11px">
                  ${esc(cur.statusLabel)}
                </span>
              </h3>
              <div class="card-sub">${esc(cur.advice)}</div>
            </div>
            <div class="history-totals-controls">
              ${this.trendsExpanded ? `
                <div class="segmented segmented-sm" role="group" aria-label="Trend view">
                  <button type="button" data-trend-tab="pmc" class="${this.trendTab === 'pmc' ? 'active' : ''}">Fitness</button>
                  <button type="button" data-trend-tab="weekly" class="${this.trendTab === 'weekly' ? 'active' : ''}">Weekly (12w)</button>
                  <button type="button" data-trend-tab="monthly" class="${this.trendTab === 'monthly' ? 'active' : ''}">Monthly (12m)</button>
                </div>
                ${this.trendTab === 'pmc' ? `
                  <div class="segmented segmented-sm" role="group" aria-label="Fitness trend window">
                    <button type="button" data-pmc-days="90" class="${this.pmcDays === 90 ? 'active' : ''}">90d</button>
                    <button type="button" data-pmc-days="180" class="${this.pmcDays === 180 ? 'active' : ''}">180d</button>
                    <button type="button" data-pmc-days="365" class="${this.pmcDays === 365 ? 'active' : ''}">1y</button>
                  </div>
                ` : `
                  <div class="segmented segmented-sm" role="group" aria-label="Volume trend metric">
                    <button type="button" data-vol-metric="time" class="${this.volumeMetric === 'time' ? 'active' : ''}">Time</button>
                    <button type="button" data-vol-metric="distance" class="${this.volumeMetric === 'distance' ? 'active' : ''}">Dist</button>
                    <button type="button" data-vol-metric="elevation" class="${this.volumeMetric === 'elevation' ? 'active' : ''}">Elev</button>
                    <button type="button" data-vol-metric="tss" class="${this.volumeMetric === 'tss' ? 'active' : ''}">TSS</button>
                  </div>
                `}
              ` : ''}
              <button type="button" class="btn btn-ghost btn-sm" id="hv-btn-toggle-trends" title="${this.trendsExpanded ? 'Collapse trends' : 'Expand trends'}">
                ${this.trendsExpanded ? '▾ Hide' : '▸ Show'}
              </button>
            </div>
          </div>

          ${this.trendsExpanded ? `
            <div class="metrics-strip history-fitness-strip">
              <div class="mini-stat">
                <div class="mini-stat-label">Fitness (CTL)</div>
                <div class="mini-stat-value" style="color:#38bdf8">${cur.ctl.toFixed(0)}</div>
                <div class="ht-sub">7d ramp ${cur.rampRate > 0 ? '+' : ''}${cur.rampRate.toFixed(1)}</div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-label">Fatigue (ATL)</div>
                <div class="mini-stat-value" style="color:#f43f5e">${cur.atl.toFixed(0)}</div>
                <div class="ht-sub">7-day acute load</div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-label">Form (TSB)</div>
                <div class="mini-stat-value" style="color:${cur.tsb >= -10 ? '#22c55e' : cur.tsb >= -22 ? '#f59e0b' : '#ef4444'}">
                  ${cur.tsb > 0 ? '+' : ''}${cur.tsb.toFixed(0)}
                </div>
                <div class="ht-sub">CTL − ATL</div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-label">4-Wk Weekly Avg</div>
                <div class="mini-stat-value">${formatHoursMins(avg4w.durationSec)}</div>
                <div class="ht-sub">${formatTotalDistance(avg4w.distanceMeters, units)} ${unitDist} · ${avg4w.tss} TSS</div>
              </div>
            </div>

            <div class="plan-pmc-chart-wrap history-trend-chart-wrap">
              <canvas id="hv-trend-chart"></canvas>
            </div>

            <div class="chart-legend" style="margin-top:8px;justify-content:flex-end">
              ${this.trendTab === 'pmc' ? `
                <span class="legend-item"><span class="legend-swatch" style="background:#38bdf8"></span>Fitness (CTL)</span>
                <span class="legend-item"><span class="legend-swatch" style="background:#f43f5e"></span>Fatigue (ATL)</span>
                <span class="legend-item"><span class="legend-swatch" style="background:#22c55e"></span>Form (TSB)</span>
                <span class="legend-item"><span class="legend-swatch" style="background:rgba(148,163,184,0.5)"></span>Daily TSS</span>
              ` : `
                <span class="legend-item"><span class="legend-swatch" style="background:${volumeMetricColor(this.volumeMetric)}"></span>${volumeMetricLabel(this.volumeMetric)}</span>
                <span class="legend-item"><span class="legend-swatch" style="background:var(--text-0)"></span>3-Period Trend</span>
              `}
            </div>
          ` : ''}
        </div>
      </section>
    `;
  }

  _bindSummaryEvents({ pmc, trendBuckets, units }) {
    this.container.querySelectorAll('[data-totals-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.totalsMode === 'rolling' ? 'rolling' : 'calendar';
        if (next === this.totalsMode) return;
        this.totalsMode = next;
        try { localStorage.setItem(TOTALS_MODE_KEY, next); } catch {}
        this.render();
      });
    });

    this.container.querySelectorAll('[data-activity-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.activityFilter || 'all';
        if (next === this.activityFilter) return;
        this.activityFilter = next;
        this.render();
      });
    });

    this.container.querySelectorAll('[data-trend-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.trendTab || 'pmc';
        if (next === this.trendTab) return;
        this.trendTab = next;
        this.render();
      });
    });

    this.container.querySelectorAll('[data-pmc-days]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = Number(btn.dataset.pmcDays) || 90;
        if (next === this.pmcDays) return;
        this.pmcDays = next;
        this.render();
      });
    });

    this.container.querySelectorAll('[data-vol-metric]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.volMetric || 'distance';
        if (next === this.volumeMetric) return;
        this.volumeMetric = next;
        this.render();
      });
    });

    this.container.querySelector('#hv-btn-toggle-trends')?.addEventListener('click', () => {
      this.trendsExpanded = !this.trendsExpanded;
      this.render();
    });

    this.container.querySelector('#hv-btn-sync-ext')?.addEventListener('click', () => {
      this.app.syncExternalActivities({ force: true, silent: false });
    });

    this.container.querySelector('#hv-btn-connect-sources')?.addEventListener('click', () => {
      this.app.navigate('settings');
    });

    this.container.querySelector('#hv-btn-reconnect-ext')?.addEventListener('click', () => {
      this.app.navigate('settings');
    });

    if (this.trendsExpanded) {
      requestAnimationFrame(() => {
        const canvas = this.container.querySelector('#hv-trend-chart');
        if (!canvas) return;
        if (this.trendTab === 'pmc') {
          drawPmcChart(canvas, pmc.series);
        } else {
          drawVolumeTrendChart(canvas, trendBuckets, { metric: this.volumeMetric, units });
        }
      });
    }
  }

  _renderCoachDebriefCard(ride) {
    const debrief = ride.coachDebrief || null;
    const signedIn = this.app.cloud?.isSignedIn;
    const quota = this.app.aiCoach?.quota;
    const isAndroid = isNativeAndroidApp();
    const isUnlimited = Boolean(quota?.unlimited);
    const limit = quota?.limit ?? AI_COACH_CONFIG.freeDailyLimit;
    const remaining = quota?.remaining ?? limit;
    const exhausted = Boolean(signedIn && quota && !isUnlimited && remaining <= 0);
    const busy = this.debriefBusyRideId === ride.id;
    const pillCls = exhausted ? 'exhausted' : (!isUnlimited && remaining <= 2) ? 'low' : '';

    return `
      <div class="card ai-coach-card">
        <div class="card-header" style="flex-wrap:wrap;gap:8px;margin-bottom:${debrief ? '10px' : '4px'}">
          <div>
            <h3 class="card-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span>🧠 AI Coach Debrief</span>
              ${debrief
                ? `<span class="badge" style="background:rgba(34,197,94,0.16);color:#22c55e;font-size:10.5px">Cached (0 actions)</span>`
                : signedIn
                  ? `<span class="ai-quota-pill ${pillCls}">${isUnlimited ? '∞ Unlimited' : quota ? `${remaining} / ${limit} left today` : `${limit} free/day`}</span>`
                  : `<span class="ai-quota-pill">10 free/day when signed in</span>`}
            </h3>
            <div class="card-sub">
              ${debrief
                ? `Generated ${new Date(debrief.generatedAt || Date.now()).toLocaleDateString()} from ride summary metrics (no raw telemetry uploaded).`
                : 'Get a personalized analysis of your pacing, zone work, HR drift, and next-day recovery.'}
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            ${!signedIn ? `
              <button type="button" class="btn btn-primary btn-sm" id="hv-btn-debrief-signin">Sign In for Debrief</button>
            ` : `
              <button type="button" class="btn ${debrief ? 'btn-ghost' : 'btn-primary'} btn-sm" id="hv-btn-debrief" ${busy || exhausted ? 'disabled' : ''}>
                ${busy ? 'Analyzing…' : debrief ? '↻ Regenerate' : '✨ Analyze Ride'}
              </button>
            `}
          </div>
        </div>

        ${debrief ? `
          <div class="ai-debrief-body">
            <div class="ai-debrief-headline">${esc(debrief.headline)}</div>
            <ul class="ai-debrief-list">
              ${(debrief.takeaways || []).map((t) => `<li>${esc(t)}</li>`).join('')}
            </ul>
            <div class="ai-debrief-footer-grid">
              <div class="ai-debrief-tip">
                <strong>Recovery:</strong> ${esc(debrief.recoveryTip)}
              </div>
              <div class="ai-debrief-tip">
                <strong>Next 24–48h:</strong> ${esc(debrief.nextStep)}
              </div>
            </div>
          </div>
        ` : ''}

        ${exhausted && !debrief ? `
          <div class="ai-limit-banner" style="margin-top:8px">
            <span>Daily AI Coach limit reached (resets in <strong>${esc(formatQuotaResetCountdown(quota.resetsAt))}</strong>).</span>
            ${!isAndroid ? `
              <a class="btn btn-coffee btn-sm" href="${AI_COACH_CONFIG.supporterUrl}" target="_blank" rel="noopener">☕ Support for 50/day</a>
            ` : `<span style="font-size:11.5px;color:var(--text-2)">Manage your account on the web or desktop app.</span>`}
          </div>
        ` : ''}

        ${this.debriefError ? `<div class="ai-error-banner" style="margin-top:8px">${esc(this.debriefError)}</div>` : ''}
        <div style="margin-top:8px;font-size:10.5px;color:var(--text-2)">
          AI Coach Debrief is informational only — not medical advice or a replacement for a certified coach. <a href="privacy.html#ai-coach" target="_blank" rel="noopener" style="color:var(--accent)">Privacy &amp; disclaimer</a>
        </div>
      </div>
    `;
  }
}

function computeAllTimePeaks(rides = []) {
  const best = { 5: 0, 60: 0, 300: 0, 1200: 0 };
  for (const r of rides) {
    if (!r || r.simulated) continue;
    const p = computePeakPowers(r.samples || [], [5, 60, 300, 1200]);
    for (const dur of [5, 60, 300, 1200]) {
      if (p[dur] != null && p[dur] > best[dur]) best[dur] = p[dur];
    }
  }
  return best;
}

function computeDisplayLapRows(ride) {
  if (!Array.isArray(ride?.laps) || ride.laps.length < 2) return [];
  const samples = Array.isArray(ride.samples) ? ride.samples : [];
  const total = Math.max(1, Math.round(ride.durationSec || samples.length || 1));
  return ride.laps.map((lap, idx) => {
    const s0 = Math.max(0, Math.round(Number(lap.startSec) || 0));
    const s1 = Math.min(total, Math.round(Number(lap.endSec ?? total)));
    const slice = samples.filter((s) => (s.t || 0) > s0 && (s.t || 0) <= s1);
    let sumP = 0, pCount = 0, sumHr = 0, hrCount = 0, sumCad = 0, cadCount = 0;
    for (const pt of slice) {
      if (pt.p != null) { sumP += pt.p; pCount++; }
      if (pt.hr > 0) { sumHr += pt.hr; hrCount++; }
      if (pt.cad > 0) { sumCad += pt.cad; cadCount++; }
    }
    return {
      label: lap.label || (lap.trigger === 'workout' ? `Interval ${idx + 1}` : `Lap ${idx + 1}`),
      durationSec: Math.max(1, s1 - s0),
      avgPower: pCount ? Math.round(sumP / pCount) : 0,
      avgHr: hrCount ? Math.round(sumHr / hrCount) : 0,
      avgCadence: cadCount ? Math.round(sumCad / cadCount) : 0,
    };
  });
}

function computePowerZoneDistribution(samples, ftp) {
  const counts = POWER_ZONES.map((z) => ({ ...z, sec: 0, pct: 0 }));
  const total = Math.max(1, samples.length);
  for (const s of samples) {
    const z = getPowerZone(s.p || 0, ftp);
    counts[z.id - 1].sec += 1;
  }
  for (const c of counts) {
    c.pct = (c.sec / total) * 100;
  }
  return counts;
}

function formatHoursMins(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  if (s === 0) return '0m';
  const hrs = Math.floor(s / 3600);
  const mins = Math.round((s % 3600) / 60);
  if (hrs > 0) {
    const adjHrs = mins === 60 ? hrs + 1 : hrs;
    const adjMins = mins === 60 ? 0 : mins;
    return adjMins > 0 ? `${adjHrs.toLocaleString()}h ${adjMins}m` : `${adjHrs.toLocaleString()}h`;
  }
  return formatDurationLong(s);
}

function formatTotalDistance(meters, units = 'metric') {
  const km = Math.max(0, Number(meters || 0)) / 1000;
  const val = units === 'imperial' ? km * 0.621371 : km;
  if (val >= 1000) return Math.round(val).toLocaleString();
  if (val >= 100) return val.toFixed(0);
  return val.toFixed(1);
}

function formatTotalElevation(meters, units = 'metric') {
  const m = Math.max(0, Number(meters || 0));
  if (units === 'imperial') {
    return `${Math.round(m * 3.28084).toLocaleString()} ft`;
  }
  return `${Math.round(m).toLocaleString()} m`;
}

function renderDeltaPill(pct, cur, prev) {
  if (pct == null) {
    if (cur > 0 && prev === 0) return `<div class="ht-delta flat">New</div>`;
    return `<div class="ht-delta flat">—</div>`;
  }
  const cls = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
  const sign = pct > 0 ? '+' : '';
  return `<div class="ht-delta ${cls}">${sign}${pct}%</div>`;
}

function volumeMetricColor(metric) {
  if (metric === 'time') return '#38bdf8';
  if (metric === 'elevation') return '#f59e0b';
  if (metric === 'tss') return '#c084fc';
  return '#22c55e';
}

function volumeMetricLabel(metric) {
  if (metric === 'time') return 'Ride Time';
  if (metric === 'elevation') return 'Elevation Gain';
  if (metric === 'tss') return 'Training Load (TSS)';
  return 'Distance';
}

function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
