// ============================================================================
// Adaptive Training Plan View
// - Fitness / Fatigue / Form (PMC) metrics + 90-day canvas chart
// - Per-zone Progression Levels (1.0 - 10.0)
// - Plan Source selector (Auto / VeloForge Plan / Intervals.icu / Off)
// - Adaptive Plan Builder Wizard & Weekly Session Calendar with 1-click Adapt
// ============================================================================

import {
  PLAN_DISCIPLINES,
  DAY_NAMES_SHORT,
  getDisciplineMeta,
} from '../training/planEngine.js';
import {
  PROGRESSION_CATEGORIES,
  findBestWorkout,
} from '../training/progression.js';
import { formatLocalYmd, diffDaysYmd, parseLocalYmd } from '../training/pmc.js';
import { formatDurationLong, summarizeWorkoutSegments } from '../utils/metrics.js';
import { expandWorkoutBlocks } from '../workouts/parser.js';
import { drawPmcChart, drawWorkoutThumb } from '../charts/canvasCharts.js';
import { AI_COACH_CONFIG } from '../config.js';
import { isNativeAndroidApp, formatQuotaResetCountdown } from '../integrations/aiCoach.js';

const CATEGORY_COLORS = {
  Recovery: '#94a3b8',
  Endurance: '#38bdf8',
  Tempo: '#22c55e',
  'Sweet Spot': '#84cc16',
  Threshold: '#eab308',
  'VO2 Max': '#f97316',
  Anaerobic: '#ef4444',
  Sprint: '#c084fc',
  Test: '#38bdf8',
};

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Mon..Sun

function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function formatSessionDate(ymd, todayYmd) {
  const diff = diffDaysYmd(todayYmd, ymd);
  const dt = parseLocalYmd(ymd);
  const short = dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  if (diff === 0) return `Today • ${short}`;
  if (diff === 1) return `Tomorrow • ${short}`;
  if (diff === -1) return `Yesterday • ${short}`;
  return short;
}

export class PlanView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this.pmcDays = 90;
    this.weekFilter = 'upcoming'; // 'upcoming' | 'all' | weekNumber
    this.showWizard = false;
    this.aiMessage = '';
    this.aiBusy = false;
    this.aiError = null;
    this.aiProposal = null;

    // Wizard draft state
    this.wizardDraft = {
      discipline: 'general',
      eventName: '',
      eventDate: '',
      weeks: 8,
      weeklyHoursTarget: 5,
      availableDays: [2, 4, 6, 0],
      longRideDay: 6,
      includeFtpTest: false,
      notes: '',
    };
  }

  render() {
    const pmc = this.app.getPmcData(this.pmcDays);
    const cur = pmc.current;
    const profile = this.app.getTrainingProfile();
    const levels = profile.progressionLevels;
    const activePlan = this.app.getActiveTrainingPlan();
    const ftp = this.app.settings.ftp || 250;
    const planSource = this.app.settings.planSource || 'auto';
    const intervalsConnected = this.app.intervals.isConnected;
    const todayYmd = formatLocalYmd(new Date());

    const showingWizard = this.showWizard || !activePlan;

    this.container.innerHTML = `
      <div class="plan-layout">
        <!-- Fitness, Fatigue & Form (PMC) Overview -->
        <section class="card">
          <div class="card-header" style="flex-wrap:wrap;gap:10px">
            <div>
              <h3 class="card-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span>📈 Fitness &amp; Readiness (PMC)</span>
                <span class="badge" style="background:${cur.statusColor}22;color:${cur.statusColor};border:1px solid ${cur.statusColor}55;font-size:11px">
                  ${esc(cur.statusLabel)}
                </span>
              </h3>
              <div class="card-sub">${esc(cur.advice)}</div>
            </div>
            <div class="segmented" role="group" aria-label="PMC chart range">
              <button type="button" data-pmc-days="30" class="${this.pmcDays === 30 ? 'active' : ''}">30d</button>
              <button type="button" data-pmc-days="60" class="${this.pmcDays === 60 ? 'active' : ''}">60d</button>
              <button type="button" data-pmc-days="90" class="${this.pmcDays === 90 ? 'active' : ''}">90d</button>
            </div>
          </div>

          <div class="metrics-strip" style="grid-template-columns:repeat(4,1fr);margin-bottom:14px">
            <div class="mini-stat">
              <div class="mini-stat-label">Fitness (CTL)</div>
              <div class="mini-stat-value" style="color:#38bdf8">${cur.ctl.toFixed(0)}</div>
              <div class="plan-stat-sub">42-day avg load</div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-label">Fatigue (ATL)</div>
              <div class="mini-stat-value" style="color:#f43f5e">${cur.atl.toFixed(0)}</div>
              <div class="plan-stat-sub">7-day acute load</div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-label">Form (TSB)</div>
              <div class="mini-stat-value" style="color:${cur.tsb >= -10 ? '#22c55e' : cur.tsb >= -22 ? '#f59e0b' : '#ef4444'}">
                ${cur.tsb > 0 ? '+' : ''}${cur.tsb.toFixed(0)}
              </div>
              <div class="plan-stat-sub">CTL − ATL</div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-label">7d Ramp / TSS</div>
              <div class="mini-stat-value">
                ${cur.rampRate > 0 ? '+' : ''}${cur.rampRate.toFixed(1)}
              </div>
              <div class="plan-stat-sub">${cur.weeklyTss} TSS (${cur.ridesLast7d} rides)</div>
            </div>
          </div>

          <div class="plan-pmc-chart-wrap">
            <canvas id="pv-pmc-chart"></canvas>
          </div>
          <div class="chart-legend" style="margin-top:8px;justify-content:flex-end">
            <span class="legend-item"><span class="legend-swatch" style="background:#38bdf8"></span>Fitness (CTL)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#f43f5e"></span>Fatigue (ATL)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:#22c55e"></span>Form (TSB)</span>
            <span class="legend-item"><span class="legend-swatch" style="background:rgba(148,163,184,0.5)"></span>Daily TSS</span>
          </div>
        </section>

        <!-- Progression Levels + Plan Source Controls -->
        <div class="plan-top-grid">
          <section class="card">
            <div class="card-header" style="margin-bottom:10px">
              <div>
                <h3 class="card-title">🎯 Progression Levels</h3>
                <div class="card-sub">Auto-updates from your completed workouts &amp; post-ride RPE (1.0–10.0).</div>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" id="pv-btn-recalc-levels" title="Recompute starting levels from your last 42 days of local rides">
                ↻ Recalculate
              </button>
            </div>
            <div class="progression-list">
              ${PROGRESSION_CATEGORIES.map((cat) => {
                const lvl = Number(levels[cat.key] ?? 2.5);
                const pct = Math.max(8, Math.min(100, (lvl / 10) * 100));
                return `
                  <div class="progression-row">
                    <div class="progression-label">
                      <span class="zone-pill" style="background:${cat.color};min-width:28px;text-align:center">${cat.zone}</span>
                      <span>${esc(cat.shortLabel)}</span>
                    </div>
                    <div class="progression-bar-track">
                      <div class="progression-bar-fill" style="width:${pct.toFixed(1)}%;background:${cat.color}"></div>
                    </div>
                    <div class="progression-val mono">${lvl.toFixed(1)}</div>
                  </div>
                `;
              }).join('')}
            </div>
          </section>

          <section class="card" style="display:flex;flex-direction:column;justify-content:space-between;gap:12px">
            <div>
              <div class="card-header" style="margin-bottom:8px">
                <div>
                  <h3 class="card-title">🧭 Active Plan Source</h3>
                  <div class="card-sub">Choose which schedule powers “Today’s Planned Workout” on Home &amp; Ride Dashboard.</div>
                </div>
              </div>
              <div class="field" style="margin-top:6px">
                <label for="pv-plan-source">Today’s Workout Banner Source</label>
                <select class="select" id="pv-plan-source">
                  <option value="auto" ${planSource === 'auto' ? 'selected' : ''}>Auto — VeloForge Plan first, else Intervals.icu</option>
                  <option value="veloforge" ${planSource === 'veloforge' ? 'selected' : ''}>VeloForge Adaptive Plan Only</option>
                  <option value="intervals" ${planSource === 'intervals' ? 'selected' : ''}>Intervals.icu Plan Only${intervalsConnected ? '' : ' (Not connected)'}</option>
                  <option value="off" ${planSource === 'off' ? 'selected' : ''}>Hidden (No Today Banner)</option>
                </select>
                <span class="field-hint">
                  ${intervalsConnected
                    ? `Intervals.icu is connected (${esc(this.app.intervals.athleteDisplayName)}). Switch freely anytime.`
                    : 'Using VeloForge’s built-in offline adaptive planner. You can also connect Intervals.icu in Settings.'}
                </span>
              </div>
            </div>

            ${this._renderAiCoachBox(activePlan)}
          </section>
        </div>

        <!-- Active Plan OR Plan Creation Wizard -->
        ${showingWizard ? this._renderWizard(activePlan, cur) : this._renderActivePlan(activePlan, todayYmd, ftp)}
      </div>
    `;

    this._bindEvents(activePlan, pmc, ftp, todayYmd);

    // Draw Canvas charts on next frame so layout dimensions are settled
    requestAnimationFrame(() => {
      const pmcCanvas = this.container.querySelector('#pv-pmc-chart');
      if (pmcCanvas) drawPmcChart(pmcCanvas, pmc.series);

      if (!showingWizard && activePlan) {
        const allWorkouts = this.app.getAllWorkouts();
        const byId = new Map(allWorkouts.map((w) => [w.id, w]));
        this.container.querySelectorAll('canvas[data-sess-workout]').forEach((cv) => {
          const w = byId.get(cv.dataset.sessWorkout);
          if (w && Array.isArray(w.blocks)) {
            drawWorkoutThumb(cv, expandWorkoutBlocks(w.blocks), ftp, { padX: 4, padTop: 6, padBot: 4 });
          }
        });
      }
    });
  }

  _renderAiCoachBox(activePlan) {
    const signedIn = this.app.cloud?.isSignedIn;
    const quota = this.app.aiCoach?.quota;
    const isAndroid = isNativeAndroidApp();
    const isUnlimited = Boolean(quota?.unlimited);
    const limit = quota?.limit ?? AI_COACH_CONFIG.freeDailyLimit;
    const used = quota?.used ?? 0;
    const remaining = quota?.remaining ?? limit;
    const isSupporter = quota?.tier === 'supporter';
    const exhausted = Boolean(signedIn && quota && !isUnlimited && remaining <= 0);
    const pctUsed = isUnlimited ? 0 : Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
    const pillCls = exhausted ? 'exhausted' : (!isUnlimited && remaining <= 2) ? 'low' : '';

    const allWorkouts = this.app.getAllWorkouts();
    const byId = new Map(allWorkouts.map((w) => [w.id, w]));

    return `
      <div class="plan-ai-preview-box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <strong style="font-size:12.5px;color:var(--text-0)">🤖 AI Coach — Adapt My Week</strong>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            ${isUnlimited
              ? `<span class="badge" style="background:rgba(34,197,94,0.18);color:#22c55e;font-size:10.5px">★ Owner</span>`
              : isSupporter
                ? `<span class="badge" style="background:rgba(245,158,11,0.18);color:#f59e0b;font-size:10.5px">${isAndroid ? '★ Supporter' : '☕ Supporter'}</span>`
                : ''}
            ${signedIn ? `
              <span class="ai-quota-pill ${pillCls}">
                ${isUnlimited ? '∞ Unlimited' : quota ? `${remaining} / ${limit} left today` : `${limit} free/day`}
              </span>
            ` : `<span class="ai-quota-pill">10 free/day</span>`}
          </div>
        </div>

        ${signedIn && quota && !isUnlimited ? `
          <div style="margin-top:7px">
            <div class="ai-quota-bar-track">
              <div class="ai-quota-bar-fill ${pillCls}" style="width:${pctUsed}%"></div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11px;color:var(--text-2);margin-top:3px;flex-wrap:wrap">
              <span>${used} of ${limit} AI actions used today • resets in ${esc(formatQuotaResetCountdown(quota.resetsAt))}</span>
              ${!isSupporter && !isAndroid ? `
                <a href="${AI_COACH_CONFIG.supporterUrl}" target="_blank" rel="noopener" style="color:#f59e0b;font-weight:700;text-decoration:none">☕ Unlock 50/day →</a>
              ` : ''}
            </div>
          </div>
        ` : ''}

        ${!signedIn ? `
          <p style="margin:7px 0 8px;font-size:12px;color:var(--text-2);line-height:1.45">
            Sign in to your free VeloForge account to ask AI Coach to rebalance your week around fatigue, travel, or tight schedules (10 free actions/day). Your offline Adaptive Engine stays unlimited.
          </p>
          <button type="button" class="btn btn-primary btn-sm" id="pv-ai-signin">Sign In to Unlock AI Coach</button>
        ` : !activePlan ? `
          <p style="margin:7px 0 0;font-size:12px;color:var(--text-2);line-height:1.45">
            Generate your adaptive training plan below first — then ask AI Coach anytime to reshuffle workouts around your schedule or leg feel.
          </p>
        ` : `
          <div class="ai-prompt-row" style="margin-top:8px">
            <input
              class="input"
              id="pv-ai-msg"
              type="text"
              maxlength="400"
              placeholder="e.g. Legs feel heavy today and I only have 45 min tomorrow"
              value="${esc(this.aiMessage)}"
              ${this.aiBusy || exhausted ? 'disabled' : ''}
            />
            <button
              type="button"
              class="btn btn-primary btn-sm"
              id="pv-ai-ask"
              ${this.aiBusy || exhausted ? 'disabled' : ''}
            >
              ${this.aiBusy ? 'Thinking…' : '✨ Ask Coach'}
            </button>
          </div>

          <div class="ai-chips-row">
            <button type="button" class="ai-chip" data-pv-chip="My legs feel heavy and fatigued today — ease up the next couple of sessions.">Legs feel heavy</button>
            <button type="button" class="ai-chip" data-pv-chip="I only have 45 minutes for my next scheduled workout — swap to a shorter equivalent.">Only 45m next ride</button>
            <button type="button" class="ai-chip" data-pv-chip="I missed my last session and want to stay on track without overloading this week.">Rebalance missed ride</button>
          </div>

          ${exhausted ? `
            <div class="ai-limit-banner">
              <span>Daily limit reached (resets in <strong>${esc(formatQuotaResetCountdown(quota.resetsAt))}</strong>). Local 1-click <strong>🔄 Adapt</strong> controls remain unlimited.</span>
              ${!isAndroid ? `
                <a class="btn btn-coffee btn-sm" href="${AI_COACH_CONFIG.supporterUrl}" target="_blank" rel="noopener">☕ Support for 50/day</a>
              ` : `<span style="font-size:11px;color:var(--text-2)">Manage your account on the web or desktop app.</span>`}
            </div>
          ` : ''}

          ${this.aiError ? `<div class="ai-error-banner">${esc(this.aiError)}</div>` : ''}

          ${this.aiProposal ? `
            <div class="ai-proposal-box">
              <div style="font-size:12.5px;font-weight:700;color:var(--text-0)">${esc(this.aiProposal.summary)}</div>
              ${this.aiProposal.coachNote ? `<p style="margin:5px 0 8px;font-size:12px;color:var(--text-1);line-height:1.45">${esc(this.aiProposal.coachNote)}</p>` : ''}
              ${this.aiProposal.changes?.length ? `
                <div style="display:flex;flex-direction:column;gap:5px;margin-bottom:9px">
                  ${this.aiProposal.changes.map((ch) => {
                    const sess = activePlan.sessions.find((s) => s.id === ch.sessionId);
                    const newW = ch.workoutId ? byId.get(ch.workoutId) : null;
                    const dateLabel = sess?.date || ch.date || '';
                    const label = ch.action === 'add' && newW
                      ? `Rest day → <strong>+ Add ${esc(newW.name)}</strong>`
                      : ch.action === 'swap' && newW
                        ? `${esc(sess?.workoutName || ch.sessionId)} → <strong>${esc(newW.name)}</strong>`
                        : `${esc(sess?.workoutName || ch.sessionId)} → <strong>${esc(ch.action)}</strong>`;
                    return `
                      <div style="font-size:11.5px;padding:6px 8px;border-radius:6px;background:var(--bg-1);border:1px solid var(--border)">
                        <div><span class="mono" style="color:var(--text-2)">${esc(dateLabel)}</span> • ${label}</div>
                        ${ch.reason ? `<div style="color:var(--text-2);margin-top:2px">${esc(ch.reason)}</div>` : ''}
                      </div>
                    `;
                  }).join('')}
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                  <button type="button" class="btn btn-success btn-sm" id="pv-ai-apply">✓ Apply ${this.aiProposal.changes.length} Change${this.aiProposal.changes.length === 1 ? '' : 's'}</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="pv-ai-discard">Dismiss</button>
                </div>
              ` : `
                <button type="button" class="btn btn-ghost btn-sm" id="pv-ai-discard">Dismiss</button>
              `}
            </div>
          ` : ''}
        `}
        <div style="margin-top:8px;font-size:10.5px;color:var(--text-2);line-height:1.4">
          Informational coaching only — not medical advice or a replacement for a certified cycling coach. <a href="privacy.html#ai-coach" target="_blank" rel="noopener" style="color:var(--accent)">Privacy &amp; disclaimer</a>
        </div>
      </div>
    `;
  }

  _renderWizard(existingPlan, cur) {
    const d = this.wizardDraft;
    const estSessionsPerWk = d.availableDays.length;
    const hasEvent = Boolean(d.eventDate);

    return `
      <section class="card plan-wizard-card">
        <div class="card-header" style="flex-wrap:wrap;gap:10px">
          <div>
            <h3 class="card-title">🛠️ ${existingPlan ? 'Create a New Adaptive Training Plan' : 'Build Your Adaptive Training Plan'}</h3>
            <div class="card-sub">
              Generates a periodized Base → Build → Specialty${hasEvent ? ' → Taper' : ''} plan matched to your Progression Levels and VeloForge’s 100-workout library.
            </div>
          </div>
          ${existingPlan ? `
            <button type="button" class="btn btn-ghost btn-sm" id="pv-btn-cancel-wizard">← Back to Active Plan</button>
          ` : ''}
        </div>

        <!-- Step 1: Goal Discipline -->
        <div class="plan-wiz-section">
          <div class="plan-wiz-label">1. Training Goal / Discipline</div>
          <div class="plan-discipline-grid">
            ${PLAN_DISCIPLINES.map((disc) => `
              <button
                type="button"
                class="plan-discipline-card ${d.discipline === disc.id ? 'active' : ''}"
                data-wiz-disc="${esc(disc.id)}"
              >
                <div class="plan-disc-head">
                  <span class="plan-disc-icon">${disc.icon}</span>
                  <span class="plan-disc-name">${esc(disc.name)}</span>
                </div>
                <div class="plan-disc-desc">${esc(disc.desc)}</div>
              </button>
            `).join('')}
          </div>
        </div>

        <!-- Step 2: Schedule & Target Event -->
        <div class="plan-wiz-section">
          <div class="plan-wiz-label">2. Timeline &amp; Volume</div>
          <div class="form-grid">
            <div class="field">
              <label for="pv-wiz-event-name">Target Event Name (optional)</label>
              <input class="input" id="pv-wiz-event-name" type="text" maxlength="60" placeholder="e.g. Spring Century, Local Crit" value="${esc(d.eventName)}" />
            </div>
            <div class="field">
              <label for="pv-wiz-event-date">Target Event Date (optional — adds Taper week)</label>
              <input class="input" id="pv-wiz-event-date" type="date" value="${esc(d.eventDate)}" min="${formatLocalYmd(new Date(Date.now() + 28 * 86400000))}" />
              <span class="field-hint">Leave blank for a rolling block (${d.weeks} weeks).</span>
            </div>
            <div class="field">
              <label for="pv-wiz-weeks">Plan Length (if no event date)</label>
              <select class="select" id="pv-wiz-weeks" ${hasEvent ? 'disabled' : ''}>
                ${[4, 6, 8, 12, 16].map((w) => `<option value="${w}" ${Number(d.weeks) === w ? 'selected' : ''}>${w} Weeks</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="pv-wiz-hours">Weekly Training Volume: <strong id="pv-wiz-hours-lbl" class="mono">${d.weeklyHoursTarget} hrs/wk</strong></label>
              <input type="range" id="pv-wiz-hours" min="2" max="14" step="0.5" value="${d.weeklyHoursTarget}" style="width:100%;accent-color:var(--accent)" />
              <span class="field-hint">Current Fitness (CTL): ${cur.ctl.toFixed(0)} • Recommended: ${cur.ctl < 25 ? '3–5' : cur.ctl < 55 ? '5–8' : '7–11'} hrs/wk</span>
            </div>
          </div>
        </div>

        <!-- Step 3: Available Days & Long Ride Day -->
        <div class="plan-wiz-section">
          <div class="plan-wiz-label">3. Training Days (${estSessionsPerWk} days/week selected)</div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap">
            <div class="plan-days-row">
              ${WEEKDAY_ORDER.map((dow) => {
                const on = d.availableDays.includes(dow);
                return `
                  <button type="button" class="plan-day-pill ${on ? 'active' : ''}" data-wiz-day="${dow}">
                    ${DAY_NAMES_SHORT[dow]}
                  </button>
                `;
              }).join('')}
            </div>

            <div class="field" style="min-width:180px">
              <label for="pv-wiz-long-day">Preferred Long Ride Day</label>
              <select class="select" id="pv-wiz-long-day">
                ${WEEKDAY_ORDER.filter((dow) => d.availableDays.includes(dow)).map((dow) => `
                  <option value="${dow}" ${Number(d.longRideDay) === dow ? 'selected' : ''}>${DAY_NAMES_SHORT[dow]}</option>
                `).join('')}
              </select>
            </div>
          </div>

          <label style="display:flex;align-items:center;gap:8px;margin-top:12px;font-size:13px;cursor:pointer">
            <input type="checkbox" id="pv-wiz-ftp-test" ${d.includeFtpTest ? 'checked' : ''} style="accent-color:var(--accent)" />
            <span>Schedule a <strong>20-Min / Ramp FTP Test</strong> on Day 1 to calibrate my zones</span>
          </label>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px;flex-wrap:wrap">
          ${existingPlan ? `<button type="button" class="btn btn-ghost" id="pv-btn-cancel-wizard-2">Cancel</button>` : ''}
          <button type="button" class="btn btn-primary btn-lg" id="pv-btn-generate">
            ⚡ Generate Adaptive Plan
          </button>
        </div>
      </section>
    `;
  }

  _renderActivePlan(plan, todayYmd, ftp) {
    const disc = getDisciplineMeta(plan.goal?.discipline);
    const sessions = Array.isArray(plan.sessions) ? plan.sessions : [];
    const completedCount = sessions.filter((s) => s.status === 'completed').length;
    const totalCount = sessions.length;
    const pctDone = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

    // Determine current week number
    const currentWeekSession = sessions.find((s) => s.date >= todayYmd) || sessions[sessions.length - 1];
    const currentWeekNum = currentWeekSession?.week || 1;
    const daysToEvent = plan.goal?.eventDate ? diffDaysYmd(todayYmd, plan.goal.eventDate) : null;

    // Filter sessions by view selection
    let visibleSessions = sessions;
    if (this.weekFilter === 'upcoming') {
      visibleSessions = sessions.filter((s) => s.week >= currentWeekNum && s.week <= currentWeekNum + 1);
      if (visibleSessions.length === 0) visibleSessions = sessions.slice(-6);
    } else if (typeof this.weekFilter === 'number') {
      visibleSessions = sessions.filter((s) => s.week === this.weekFilter);
    }

    // Group visible sessions by week
    const byWeek = new Map();
    for (const s of visibleSessions) {
      const wk = s.week || 1;
      if (!byWeek.has(wk)) byWeek.set(wk, []);
      byWeek.get(wk).push(s);
    }

    return `
      <section class="card">
        <div class="card-header" style="flex-wrap:wrap;gap:12px">
          <div>
            <h3 class="card-title" style="font-size:18px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span>${disc.icon} ${esc(plan.name)}</span>
              ${daysToEvent !== null && daysToEvent >= 0 ? `
                <span class="badge" style="background:rgba(34,197,94,0.16);color:#22c55e;font-size:11px">
                  ${daysToEvent === 0 ? 'Event Day!' : `${daysToEvent}d to event`}
                </span>
              ` : ''}
            </h3>
            <div class="card-sub">
              Week ${currentWeekNum} of ${plan.totalWeeks} • ${completedCount}/${totalCount} rides completed (${pctDone}%) • ${plan.goal?.weeklyHoursTarget || 5} hrs/wk target
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn btn-primary btn-sm" id="pv-btn-new-plan">+ New Plan</button>
            <button type="button" class="btn btn-danger btn-sm" id="pv-btn-delete-plan">🗑️ Delete Plan</button>
          </div>
        </div>

        <!-- Progress bar & Phase strip -->
        <div class="plan-progress-track" style="margin-bottom:12px">
          <div class="plan-progress-fill" style="width:${pctDone}%"></div>
        </div>

        <div class="plan-phases-strip">
          ${(plan.phases || []).map((p) => {
            const isCurrent = currentWeekNum >= p.startWeek && currentWeekNum <= p.endWeek;
            return `
              <div class="plan-phase-chip ${isCurrent ? 'active' : ''}">
                <span class="plan-phase-name">${esc(p.name)}</span>
                <span class="plan-phase-wks mono">W${p.startWeek}${p.endWeek > p.startWeek ? `–${p.endWeek}` : ''}</span>
              </div>
            `;
          }).join('')}
        </div>

        <!-- Week Filter Controls -->
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:14px 0 12px">
          <div class="segmented">
            <button type="button" data-week-filter="upcoming" class="${this.weekFilter === 'upcoming' ? 'active' : ''}">Next 2 Weeks</button>
            <button type="button" data-week-filter="all" class="${this.weekFilter === 'all' ? 'active' : ''}">All ${plan.totalWeeks} Weeks</button>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span style="font-size:11.5px;color:var(--text-2)">Jump to week:</span>
            <select class="select" id="pv-week-select" style="width:auto;padding:4px 8px;font-size:12px">
              <option value="upcoming" ${this.weekFilter === 'upcoming' ? 'selected' : ''}>Current &amp; Next (W${currentWeekNum}–${Math.min(plan.totalWeeks, currentWeekNum + 1)})</option>
              <option value="all" ${this.weekFilter === 'all' ? 'selected' : ''}>All Weeks</option>
              ${Array.from({ length: plan.totalWeeks }, (_, i) => i + 1).map((wk) => `
                <option value="${wk}" ${this.weekFilter === wk ? 'selected' : ''}>Week ${wk}${wk === currentWeekNum ? ' (Current)' : ''}</option>
              `).join('')}
            </select>
          </div>
        </div>

        <!-- Weekly Session Cards -->
        <div class="plan-weeks-list">
          ${Array.from(byWeek.entries()).map(([wkNum, wkSessions]) => {
            const wkTss = wkSessions.reduce((a, s) => a + (s.status === 'skipped' ? 0 : (s.targetTss || 0)), 0);
            const wkDur = wkSessions.reduce((a, s) => a + (s.status === 'skipped' ? 0 : (s.targetDurationSec || 0)), 0);
            const wkPhase = wkSessions[0]?.phase || 'Base';
            const isRecWk = Boolean(wkSessions[0]?.isRecoveryWeek);
            return `
              <div class="plan-week-group">
                <div class="plan-week-head">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <strong>Week ${wkNum}</strong>
                    <span class="badge" style="background:rgba(56,189,248,0.14);color:var(--accent);font-size:10.5px">${esc(wkPhase)}</span>
                    ${isRecWk ? `<span class="badge" style="background:rgba(34,197,94,0.16);color:#22c55e;font-size:10.5px">Recovery Week</span>` : ''}
                    ${wkNum === currentWeekNum ? `<span class="badge" style="background:rgba(245,158,11,0.18);color:#f59e0b;font-size:10.5px">Current</span>` : ''}
                  </div>
                  <div class="mono" style="font-size:12px;color:var(--text-2)">
                    ${wkSessions.length} rides • ${formatDurationLong(wkDur)} • ${wkTss} TSS
                  </div>
                </div>

                <div class="plan-sessions-grid">
                  ${wkSessions.map((s) => {
                    const isToday = s.date === todayYmd;
                    const isPast = s.date < todayYmd && s.status === 'planned';
                    const catColor = CATEGORY_COLORS[s.focus] || '#38bdf8';
                    return `
                      <div class="plan-session-card ${isToday ? 'is-today' : ''} status-${esc(s.status)}">
                        <div class="plan-sess-top">
                          <span class="plan-sess-date ${isToday ? 'today' : ''}">${esc(formatSessionDate(s.date, todayYmd))}</span>
                          <div style="display:flex;align-items:center;gap:5px">
                            ${s.status === 'completed' ? `<span class="badge" style="background:rgba(34,197,94,0.18);color:#22c55e;font-size:10px">✓ Done${s.completedRpe ? ` • RPE ${s.completedRpe}` : ''}</span>` : ''}
                            ${s.status === 'adapted' ? `<span class="badge" style="background:rgba(168,85,247,0.18);color:#c084fc;font-size:10px">✨ Adapted</span>` : ''}
                            ${s.status === 'skipped' ? `<span class="badge" style="background:rgba(148,163,184,0.16);color:var(--text-2);font-size:10px">Skipped</span>` : ''}
                            ${isPast ? `<span class="badge" style="background:rgba(245,158,11,0.15);color:#f59e0b;font-size:10px">Missed</span>` : ''}
                          </div>
                        </div>

                        <div class="plan-sess-title-row">
                          <span class="plan-focus-pill" style="background:${catColor}22;color:${catColor};border:1px solid ${catColor}55">
                            ${esc(s.focus)}${s.targetLevel > 0 ? ` ${Number(s.targetLevel).toFixed(1)}` : ''}
                          </span>
                          <span class="mono" style="font-size:11.5px;color:var(--text-2)">
                            ${formatDurationLong(s.targetDurationSec)} • ${s.targetTss} TSS
                          </span>
                        </div>

                        <div class="plan-sess-name">${esc(s.workoutName)}</div>

                        ${s.workoutId ? `
                          <div class="plan-sess-thumb">
                            <canvas data-sess-workout="${esc(s.workoutId)}" height="44"></canvas>
                          </div>
                        ` : ''}

                        <div class="plan-sess-note">
                          ${s.adaptationReason
                            ? `<span style="color:#c084fc">✨ ${esc(s.adaptationReason)}</span>`
                            : esc(s.rationale || '')}
                        </div>

                        <div class="plan-sess-actions">
                          ${s.status !== 'completed' && s.status !== 'skipped' ? `
                            <button type="button" class="btn btn-primary btn-sm" data-sess-ride="${esc(s.id)}">⚡ Ride</button>
                            <button type="button" class="btn btn-ghost btn-sm" data-sess-adapt="${esc(s.id)}">🔄 Adapt</button>
                          ` : s.status === 'skipped' ? `
                            <button type="button" class="btn btn-ghost btn-sm" data-sess-restore="${esc(s.id)}">↩ Restore</button>
                          ` : `
                            <button type="button" class="btn btn-ghost btn-sm" data-sess-ride="${esc(s.id)}">↻ Ride Again</button>
                          `}
                        </div>
                      </div>
                    `;
                  }).join('')}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    `;
  }

  _bindEvents(activePlan, pmc, ftp, todayYmd) {
    // PMC range selector
    this.container.querySelectorAll('[data-pmc-days]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.pmcDays = Number(btn.dataset.pmcDays) || 90;
        this.render();
      });
    });

    // Recalculate Progression Levels from local history
    this.container.querySelector('#pv-btn-recalc-levels')?.addEventListener('click', async () => {
      await this.app.recalculateTrainingProfile();
      this.render();
    });

    // Plan source selector
    this.container.querySelector('#pv-plan-source')?.addEventListener('change', async (ev) => {
      await this.app.updateSettings({ planSource: ev.target.value });
      this.render();
    });

    // AI Coach events
    this.container.querySelector('#pv-ai-signin')?.addEventListener('click', () => {
      this.app.openAuthModal('signin');
    });

    const aiMsgInput = this.container.querySelector('#pv-ai-msg');
    aiMsgInput?.addEventListener('input', (ev) => { this.aiMessage = ev.target.value; });

    this.container.querySelectorAll('[data-pv-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.aiMessage = btn.dataset.pvChip;
        if (aiMsgInput) aiMsgInput.value = this.aiMessage;
      });
    });

    const askCoach = async () => {
      const msg = (aiMsgInput?.value || this.aiMessage || '').trim();
      this.aiMessage = msg;
      if (!msg) {
        this.aiError = 'Tell AI Coach how you feel or what changed this week.';
        this.render();
        return;
      }
      this.aiBusy = true;
      this.aiError = null;
      this.render();
      try {
        const res = await this.app.askAiCoachAdaptWeek(msg);
        this.aiProposal = res.adaptation;
        this.aiBusy = false;
        this.render();
      } catch (err) {
        this.aiBusy = false;
        this.aiError = err?.message || 'AI Coach could not adapt your week right now.';
        this.render();
      }
    };

    this.container.querySelector('#pv-ai-ask')?.addEventListener('click', askCoach);
    aiMsgInput?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !this.aiBusy) {
        ev.preventDefault();
        askCoach();
      }
    });

    this.container.querySelector('#pv-ai-apply')?.addEventListener('click', async () => {
      if (!activePlan || !this.aiProposal?.changes?.length) return;
      await this.app.applyAiWeekAdaptations(activePlan.id, this.aiProposal.changes);
      this.aiProposal = null;
      this.aiMessage = '';
      this.render();
    });

    this.container.querySelector('#pv-ai-discard')?.addEventListener('click', () => {
      this.aiProposal = null;
      this.render();
    });

    // Wizard events
    this.container.querySelectorAll('[data-wiz-disc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.wizardDraft.discipline = btn.dataset.wizDisc;
        this.render();
      });
    });

    this.container.querySelector('#pv-wiz-event-name')?.addEventListener('input', (ev) => {
      this.wizardDraft.eventName = ev.target.value;
    });

    this.container.querySelector('#pv-wiz-event-date')?.addEventListener('change', (ev) => {
      this.wizardDraft.eventDate = ev.target.value;
      this.render();
    });

    this.container.querySelector('#pv-wiz-weeks')?.addEventListener('change', (ev) => {
      this.wizardDraft.weeks = Number(ev.target.value) || 8;
    });

    const hrsSlider = this.container.querySelector('#pv-wiz-hours');
    const hrsLbl = this.container.querySelector('#pv-wiz-hours-lbl');
    hrsSlider?.addEventListener('input', (ev) => {
      this.wizardDraft.weeklyHoursTarget = Number(ev.target.value) || 5;
      if (hrsLbl) hrsLbl.textContent = `${this.wizardDraft.weeklyHoursTarget} hrs/wk`;
    });

    this.container.querySelectorAll('[data-wiz-day]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dow = Number(btn.dataset.wizDay);
        const set = new Set(this.wizardDraft.availableDays);
        if (set.has(dow)) {
          if (set.size <= 2) {
            this.app.toast('Select at least 2 training days per week.', 'info');
            return;
          }
          set.delete(dow);
        } else {
          set.add(dow);
        }
        this.wizardDraft.availableDays = WEEKDAY_ORDER.filter((d) => set.has(d));
        if (!this.wizardDraft.availableDays.includes(this.wizardDraft.longRideDay)) {
          this.wizardDraft.longRideDay = this.wizardDraft.availableDays[this.wizardDraft.availableDays.length - 1];
        }
        this.render();
      });
    });

    this.container.querySelector('#pv-wiz-long-day')?.addEventListener('change', (ev) => {
      this.wizardDraft.longRideDay = Number(ev.target.value);
    });

    this.container.querySelector('#pv-wiz-ftp-test')?.addEventListener('change', (ev) => {
      this.wizardDraft.includeFtpTest = ev.target.checked;
    });

    const cancelWiz = () => {
      this.showWizard = false;
      this.render();
    };
    this.container.querySelector('#pv-btn-cancel-wizard')?.addEventListener('click', cancelWiz);
    this.container.querySelector('#pv-btn-cancel-wizard-2')?.addEventListener('click', cancelWiz);

    this.container.querySelector('#pv-btn-generate')?.addEventListener('click', async () => {
      await this.app.createAdaptiveTrainingPlan({ ...this.wizardDraft });
      this.showWizard = false;
      this.weekFilter = 'upcoming';
      this.render();
    });

    // Active plan actions
    this.container.querySelector('#pv-btn-new-plan')?.addEventListener('click', () => {
      this.showWizard = true;
      this.render();
    });

    this.container.querySelector('#pv-btn-delete-plan')?.addEventListener('click', () => {
      if (!activePlan) return;
      this.app.openModal({
        title: 'Delete Training Plan?',
        bodyHtml: `<p style="margin:0;font-size:13px;color:var(--text-1)">Remove <strong>${esc(activePlan.name)}</strong>? Your saved ride history and Progression Levels will stay intact.</p>`,
        footerButtons: [
          { label: 'Cancel', className: 'btn btn-ghost', onClick: () => this.app.closeModal() },
          {
            label: 'Delete Plan',
            className: 'btn btn-danger',
            onClick: async () => {
              this.app.closeModal();
              await this.app.deleteTrainingPlan(activePlan.id);
              this.showWizard = false;
              this.render();
            },
          },
        ],
      });
    });

    this.container.querySelectorAll('[data-week-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.weekFilter = btn.dataset.weekFilter;
        this.render();
      });
    });

    this.container.querySelector('#pv-week-select')?.addEventListener('change', (ev) => {
      const v = ev.target.value;
      this.weekFilter = (v === 'upcoming' || v === 'all') ? v : Number(v);
      this.render();
    });

    // Session actions
    this.container.querySelectorAll('[data-sess-ride]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sessId = btn.dataset.sessRide;
        if (activePlan) this.app.startPlannedSession(activePlan, sessId);
      });
    });

    this.container.querySelectorAll('[data-sess-restore]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sessId = btn.dataset.sessRestore;
        if (activePlan) {
          await this.app.adaptPlanSession(activePlan.id, sessId, { mode: 'restore' });
          this.render();
        }
      });
    });

    this.container.querySelectorAll('[data-sess-adapt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sessId = btn.dataset.sessAdapt;
        const sess = activePlan?.sessions?.find((s) => s.id === sessId);
        if (activePlan && sess) this._openAdaptSessionModal(activePlan, sess, ftp);
      });
    });
  }

  _openAdaptSessionModal(plan, session, ftp) {
    const allWorkouts = this.app.getAllWorkouts();
    const { alternates } = findBestWorkout({
      workouts: allWorkouts,
      category: session.focus,
      targetLevel: session.targetLevel || 3.0,
      targetDurationSec: session.targetDurationSec || 3600,
      ftp,
      excludeIds: session.workoutId ? [session.workoutId] : [],
    });

    this.app.openModal({
      title: `🔄 Adapt Session — ${session.workoutName}`,
      bodyHtml: `
        <div style="display:flex;flex-direction:column;gap:12px">
          <div style="font-size:12.5px;color:var(--text-1)">
            Current: <strong>${esc(session.focus)} ${Number(session.targetLevel || 0).toFixed(1)}</strong> • ${formatDurationLong(session.targetDurationSec)} • ${session.targetTss} TSS
          </div>

          <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px">
            <button type="button" class="btn btn-ghost" data-adapt-mode="easier" style="justify-content:flex-start">😌 Make Easier (−Level)</button>
            <button type="button" class="btn btn-ghost" data-adapt-mode="harder" style="justify-content:flex-start">🔥 Make Harder (+Level)</button>
            <button type="button" class="btn btn-ghost" data-adapt-mode="shorter30" style="justify-content:flex-start">⏱️ Short on Time (~30m)</button>
            <button type="button" class="btn btn-ghost" data-adapt-mode="shorter45" style="justify-content:flex-start">⏱️ Short on Time (~45m)</button>
            <button type="button" class="btn btn-ghost" data-adapt-mode="recovery" style="justify-content:flex-start">🧘 Swap to Recovery</button>
            <button type="button" class="btn btn-danger" data-adapt-mode="skip" style="justify-content:flex-start">⏭️ Skip Session</button>
          </div>

          ${alternates.length > 0 ? `
            <div style="margin-top:4px">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-2);margin-bottom:6px">
                Or Swap With Similar ${esc(session.focus)} Workouts
              </div>
              <div style="display:flex;flex-direction:column;gap:6px">
                ${alternates.map((alt) => `
                  <button
                    type="button"
                    class="btn btn-ghost"
                    data-adapt-swap="${esc(alt.workout.id)}"
                    style="justify-content:space-between;text-align:left;padding:8px 10px"
                  >
                    <span>
                      <strong>${esc(alt.workout.name)}</strong>
                      <span style="font-size:11px;color:var(--text-2);margin-left:6px">Lvl ${alt.level.toFixed(1)}</span>
                    </span>
                    <span class="mono" style="font-size:11.5px;color:var(--text-2)">
                      ${formatDurationLong(alt.stats.duration)} • ${alt.stats.tss} TSS
                    </span>
                  </button>
                `).join('')}
              </div>
            </div>
          ` : ''}
        </div>
      `,
      footerButtons: [
        { label: 'Cancel', className: 'btn btn-ghost', onClick: () => this.app.closeModal() },
      ],
    });

    document.querySelectorAll('[data-adapt-mode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const raw = btn.dataset.adaptMode;
        const opts = raw === 'shorter30'
          ? { mode: 'shorter', maxDurationSec: 1800 }
          : raw === 'shorter45'
            ? { mode: 'shorter', maxDurationSec: 2700 }
            : { mode: raw };
        await this.app.adaptPlanSession(plan.id, session.id, opts);
        this.app.closeModal();
        this.render();
      });
    });

    document.querySelectorAll('[data-adapt-swap]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const w = allWorkouts.find((x) => x.id === btn.dataset.adaptSwap);
        if (w) {
          await this.app.adaptPlanSession(plan.id, session.id, { mode: 'swap', swapWorkout: w });
          this.app.closeModal();
          this.render();
        }
      });
    });
  }
}
