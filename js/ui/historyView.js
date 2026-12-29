// ============================================================================
// Ride History View (IndexedDB Rides, Zone Breakdown, .FIT & .TCX Export)
// ============================================================================

import { POWER_ZONES, AI_COACH_CONFIG } from '../config.js';
import {
  formatDuration,
  formatDistance,
  formatSpeed,
  formatElevation,
  distUnit,
  speedUnit,
  getPowerZone,
  computePeakPowers,
} from '../utils/metrics.js';
import { drawHistoryDetailChart } from '../charts/canvasCharts.js';
import { downloadFit } from '../export/fit.js';
import { downloadTcx } from '../export/tcx.js';
import { isNativeAndroidApp, formatQuotaResetCountdown } from '../integrations/aiCoach.js';

export class HistoryView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this.selectedRideId = null;
    this.includeGpsOnExport = true;
    this.debriefBusyRideId = null;
    this.debriefError = null;
  }

  render() {
    const rides = this.app.rides || [];
    const { units, ftp, maxHr } = this.app.settings;

    if (rides.length === 0) {
      this.container.innerHTML = `
        <div class="empty-state">
          <h3 style="margin-top:0;color:var(--text-0)">No Recorded Rides Yet</h3>
          <p>Start a ride (with a real BLE trainer or the built-in Simulator) and click <strong>Finish & Save</strong> to store it here.</p>
          <p>Saved rides are stored locally in your browser (IndexedDB) and can be exported as <code>.fit</code> or <code>.tcx</code> files for Strava, Garmin Connect, or Intervals.icu.</p>
          <button class="btn btn-primary" id="hv-go-ride" style="margin-top:10px">⚡ Go to Ride Dashboard</button>
        </div>
      `;
      this.container.querySelector('#hv-go-ride').addEventListener('click', () => this.app.navigate('ride'));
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
    `;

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

function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
