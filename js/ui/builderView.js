// ============================================================================
// Visual Workout Builder View
// Create, reorder, edit, preview, save to library, or export to .zwo
// ============================================================================

import { expandWorkoutBlocks, serializeToZWO } from '../workouts/parser.js';
import { summarizeWorkoutSegments, formatDurationLong, getPowerZoneByFraction } from '../utils/metrics.js';
import { drawWorkoutThumb } from '../charts/canvasCharts.js';
import { downloadBlob } from '../utils/download.js';
import { AI_COACH_CONFIG } from '../config.js';
import { isNativeAndroidApp, formatQuotaResetCountdown } from '../integrations/aiCoach.js';

function defaultDraft() {
  return {
    id: null,
    name: 'Custom Interval Session',
    category: 'Custom',
    description: 'Built in VeloForge Workout Builder.',
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.45, powerHigh: 0.72, label: 'Warmup', message: 'Easy spin to warm up.' },
      { type: 'intervals', repeat: 4, onDuration: 180, onPower: 1.05, offDuration: 120, offPower: 0.55, label: 'Threshold Push' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.40, label: 'Cooldown' },
    ],
  };
}

export class BuilderView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this.draft = defaultDraft();
    this.aiPrompt = '';
    this.aiBusy = false;
    this.aiError = null;
  }

  loadWorkout(workout) {
    if (!workout) {
      this.draft = defaultDraft();
    } else {
      this.draft = {
        id: workout.builtin ? null : workout.id,
        name: workout.builtin ? `${workout.name} (Copy)` : workout.name,
        category: workout.category || 'Custom',
        description: workout.description || '',
        blocks: JSON.parse(JSON.stringify(workout.blocks || [])),
      };
    }
    this.render();
  }

  render() {
    const ftp = this.app.settings.ftp || 250;
    const segments = expandWorkoutBlocks(this.draft.blocks);
    const stats = summarizeWorkoutSegments(segments, ftp);
    const signedIn = this.app.cloud?.isSignedIn;
    const quota = this.app.aiCoach?.quota;
    const isAndroid = isNativeAndroidApp();
    const isUnlimited = Boolean(quota?.unlimited);
    const limit = quota?.limit ?? AI_COACH_CONFIG.freeDailyLimit;
    const remaining = quota?.remaining ?? limit;
    const exhausted = Boolean(signedIn && quota && !isUnlimited && remaining <= 0);
    const quotaPillCls = exhausted ? 'exhausted' : (!isUnlimited && remaining <= 2) ? 'low' : '';

    this.container.innerHTML = `
      <div class="builder-layout">
        <!-- AI Workout Generator (Layer B) -->
        <div class="card ai-coach-card">
          <div class="card-header" style="flex-wrap:wrap;gap:8px;margin-bottom:8px">
            <div>
              <h3 class="card-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span>✨ Generate Workout with AI</span>
                ${signedIn ? `
                  <span class="ai-quota-pill ${quotaPillCls}">
                    ${isUnlimited ? '∞ Unlimited' : quota ? `${remaining} / ${limit} left today` : `${limit} free/day`}
                  </span>
                ` : `
                  <span class="ai-quota-pill">10 free/day when signed in</span>
                `}
              </h3>
              <div class="card-sub">Describe any session — VeloForge builds validated %FTP blocks straight into the editor below.</div>
            </div>
            ${!signedIn ? `
              <button type="button" class="btn btn-primary btn-sm" id="bv-ai-signin">Sign In to Use AI</button>
            ` : ''}
          </div>

          <div class="ai-prompt-row">
            <input
              class="input"
              id="bv-ai-prompt"
              type="text"
              maxlength="400"
              placeholder="e.g. 45-min Sweet Spot with 15s sprints every 5 min and a 10-min warmup"
              value="${esc(this.aiPrompt)}"
              ${this.aiBusy || exhausted ? 'disabled' : ''}
            />
            <button
              type="button"
              class="btn btn-primary"
              id="bv-ai-generate"
              ${this.aiBusy || exhausted ? 'disabled' : ''}
            >
              ${this.aiBusy ? 'Generating…' : '✨ Generate'}
            </button>
          </div>

          <div class="ai-chips-row">
            <button type="button" class="ai-chip" data-bv-chip="45-minute Sweet Spot session with 3x10 min at 88-92% FTP and 15-second sprints">45m Sweet Spot + Sprints</button>
            <button type="button" class="ai-chip" data-bv-chip="60-minute climbing threshold over-unders: 3x12 min alternating 2 min at 95% and 1 min at 105% FTP">60m Climbing Over-Unders</button>
            <button type="button" class="ai-chip" data-bv-chip="35-minute active recovery spin around 52% FTP with 4x30s high-cadence spin-ups">35m Recovery Spin-Ups</button>
          </div>

          ${exhausted ? `
            <div class="ai-limit-banner">
              <span>Daily AI Coach limit reached (resets in <strong>${esc(formatQuotaResetCountdown(quota.resetsAt))}</strong>). The manual block editor remains unlimited.</span>
              ${!isAndroid ? `
                <a class="btn btn-coffee btn-sm" href="${AI_COACH_CONFIG.supporterUrl}" target="_blank" rel="noopener">☕ Support for 50/day</a>
              ` : `<span style="font-size:11.5px;color:var(--text-2)">Manage your account on the web or desktop app.</span>`}
            </div>
          ` : ''}

          ${this.aiError ? `
            <div class="ai-error-banner">${esc(this.aiError)}</div>
          ` : ''}
          <div style="margin-top:8px;font-size:10.5px;color:var(--text-2)">
            Informational only — review targets before riding. Not medical advice or a substitute for a certified coach. <a href="privacy.html#ai-coach" target="_blank" rel="noopener" style="color:var(--accent)">Privacy &amp; disclaimer</a>
          </div>
        </div>

        <!-- Workout Metadata & Actions -->
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Workout Details</h3>
              <div class="card-sub">All targets are stored as % of FTP so workouts automatically scale as your FTP changes.</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn btn-ghost btn-sm" id="bv-btn-reset">Reset</button>
              <button class="btn btn-ghost btn-sm" id="bv-btn-export">⬇ Export .zwo</button>
              <button class="btn btn-primary" id="bv-btn-save">💾 Save to Library</button>
              <button class="btn btn-success" id="bv-btn-ride">⚡ Save & Ride Now</button>
            </div>
          </div>

          <div class="form-grid">
            <div class="field">
              <label for="bv-name">Workout Name</label>
              <input class="input" id="bv-name" value="${esc(this.draft.name)}" />
            </div>
            <div class="field">
              <label for="bv-cat">Category</label>
              <select class="select" id="bv-cat">
                ${['Custom', 'Recovery', 'Endurance', 'Tempo', 'Sweet Spot', 'Threshold', 'VO2 Max', 'Anaerobic', 'Sprint', 'Test'].map(
                  (c) => `<option value="${c}" ${this.draft.category === c ? 'selected' : ''}>${c}</option>`
                ).join('')}
              </select>
            </div>
            <div class="field" style="grid-column: span 2">
              <label for="bv-desc">Description</label>
              <input class="input" id="bv-desc" value="${esc(this.draft.description)}" />
            </div>
          </div>
        </div>

        <!-- Live Profile Preview -->
        <div class="card">
          <div class="card-header" style="margin-bottom:10px">
            <h3 class="card-title">Live Workout Preview (FTP ${ftp} W)</h3>
            <div class="workout-stats-row">
              <span>Duration <strong>${formatDurationLong(stats.duration)}</strong></span>
              <span>TSS <strong>${stats.tss}</strong></span>
              <span>IF <strong>${stats.ifactor.toFixed(2)}</strong></span>
              <span>NP <strong>${stats.np} W</strong></span>
              <span>Work <strong>${stats.kj} kJ</strong></span>
            </div>
          </div>
          <div style="height:150px;background:var(--bg-0);border:1px solid var(--border);border-radius:var(--radius-sm);overflow:hidden">
            <canvas id="bv-preview-canvas" style="width:100%;height:100%;display:block"></canvas>
          </div>
        </div>

        <!-- Block Palette & Editable List -->
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Interval Blocks (${this.draft.blocks.length})</h3>
            <div class="block-palette">
              <button class="btn btn-sm" data-add="warmup">+ Warmup</button>
              <button class="btn btn-sm" data-add="steady">+ Steady</button>
              <button class="btn btn-sm" data-add="intervals">+ Intervals (On/Off)</button>
              <button class="btn btn-sm" data-add="ramp">+ Ramp</button>
              <button class="btn btn-sm" data-add="freeride">+ Free Ride</button>
              <button class="btn btn-sm" data-add="cooldown">+ Cooldown</button>
            </div>
          </div>

          <div class="block-list" id="bv-blocks">
            ${this.draft.blocks.length === 0 ? `<div class="empty-state">Add blocks above to build your workout.</div>` : ''}
            ${this.draft.blocks.map((b, idx) => this._renderBlockRow(b, idx, ftp)).join('')}
          </div>
        </div>
      </div>
    `;

    requestAnimationFrame(() => {
      const canvas = this.container.querySelector('#bv-preview-canvas');
      drawWorkoutThumb(canvas, segments, ftp, { showFtpLabel: true, padX: 12, padTop: 16, padBot: 10 });
    });

    this._bindEvents();
  }

  _renderBlockRow(b, idx, ftp) {
    const avgFrac = b.type === 'intervals'
      ? b.onPower
      : b.type === 'steady'
        ? b.power
        : ((b.powerLow ?? 0.5) + (b.powerHigh ?? 0.6)) / 2;
    const color = b.type === 'freeride' ? '#64748b' : getPowerZoneByFraction(avgFrac).color;

    let fieldsHtml = '';
    if (b.type === 'warmup' || b.type === 'cooldown' || b.type === 'ramp') {
      const lowPct = Math.round((b.powerLow ?? 0.45) * 100);
      const highPct = Math.round((b.powerHigh ?? 0.75) * 100);
      fieldsHtml = `
        <label class="inline-field">Min <input type="number" step="0.5" min="0.5" max="180" data-idx="${idx}" data-field="durationMin" value="${(b.duration / 60).toFixed(1)}" /></label>
        <label class="inline-field">Start % <input type="number" min="25" max="250" data-idx="${idx}" data-field="powerLowPct" value="${lowPct}" /> <span class="mono">(${Math.round(ftp * lowPct / 100)}W)</span></label>
        <label class="inline-field">End % <input type="number" min="25" max="250" data-idx="${idx}" data-field="powerHighPct" value="${highPct}" /> <span class="mono">(${Math.round(ftp * highPct / 100)}W)</span></label>
      `;
    } else if (b.type === 'intervals') {
      const onPct = Math.round((b.onPower ?? 1.05) * 100);
      const offPct = Math.round((b.offPower ?? 0.55) * 100);
      fieldsHtml = `
        <label class="inline-field">Reps <input type="number" min="1" max="30" data-idx="${idx}" data-field="repeat" value="${b.repeat}" style="width:56px" /></label>
        <label class="inline-field">On (s) <input type="number" min="5" max="3600" step="5" data-idx="${idx}" data-field="onDuration" value="${b.onDuration}" /></label>
        <label class="inline-field">On % <input type="number" min="30" max="250" data-idx="${idx}" data-field="onPowerPct" value="${onPct}" /> <span class="mono">(${Math.round(ftp * onPct / 100)}W)</span></label>
        <label class="inline-field">Off (s) <input type="number" min="5" max="3600" step="5" data-idx="${idx}" data-field="offDuration" value="${b.offDuration}" /></label>
        <label class="inline-field">Off % <input type="number" min="25" max="150" data-idx="${idx}" data-field="offPowerPct" value="${offPct}" /></label>
      `;
    } else if (b.type === 'freeride') {
      fieldsHtml = `
        <label class="inline-field">Min <input type="number" step="0.5" min="0.5" max="180" data-idx="${idx}" data-field="durationMin" value="${(b.duration / 60).toFixed(1)}" /></label>
        <span style="font-size:12px;color:var(--text-2)">ERG pauses during Free Ride blocks</span>
      `;
    } else {
      const pct = Math.round((b.power ?? 0.75) * 100);
      fieldsHtml = `
        <label class="inline-field">Min <input type="number" step="0.5" min="0.5" max="180" data-idx="${idx}" data-field="durationMin" value="${(b.duration / 60).toFixed(1)}" /></label>
        <label class="inline-field">Power % <input type="number" min="25" max="250" data-idx="${idx}" data-field="powerPct" value="${pct}" /> <span class="mono">(${Math.round(ftp * pct / 100)}W)</span></label>
      `;
    }

    return `
      <div class="block-row" style="border-left-color:${color}">
        <span class="mono" style="color:var(--text-2);text-align:center">${idx + 1}</span>
        <div>
          <strong style="text-transform:uppercase;font-size:11px;color:${color}">${b.type}</strong>
          <input class="input" style="margin-top:4px;padding:4px 7px;font-size:12px" data-idx="${idx}" data-field="label" value="${esc(b.label || '')}" placeholder="Label" />
        </div>
        <div class="block-fields">
          ${fieldsHtml}
          <label class="inline-field">Cue <input class="wide" type="text" data-idx="${idx}" data-field="message" value="${esc(b.message || '')}" placeholder="Optional on-screen text" /></label>
        </div>
        <div class="block-actions">
          <button class="icon-btn" data-move="${idx}" data-dir="-1" title="Move Up">↑</button>
          <button class="icon-btn" data-move="${idx}" data-dir="1" title="Move Down">↓</button>
          <button class="icon-btn" data-dup="${idx}" title="Duplicate">⧉</button>
          <button class="icon-btn" data-del="${idx}" title="Remove" style="color:#fca5a5">✕</button>
        </div>
      </div>
    `;
  }

  _bindEvents() {
    this.container.querySelector('#bv-ai-signin')?.addEventListener('click', () => {
      this.app.openAuthModal('signin');
    });

    const aiInput = this.container.querySelector('#bv-ai-prompt');
    aiInput?.addEventListener('input', (e) => { this.aiPrompt = e.target.value; });

    this.container.querySelectorAll('[data-bv-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.aiPrompt = btn.dataset.bvChip;
        if (aiInput) aiInput.value = this.aiPrompt;
      });
    });

    const runAiGenerate = async () => {
      const prompt = (aiInput?.value || this.aiPrompt || '').trim();
      this.aiPrompt = prompt;
      if (!prompt) {
        this.aiError = 'Describe the workout you want to generate first.';
        this.render();
        return;
      }
      this.aiBusy = true;
      this.aiError = null;
      this.render();
      try {
        const res = await this.app.generateAiWorkout(prompt);
        this.draft = {
          id: null,
          name: res.workout.name,
          category: res.workout.category,
          description: res.workout.description,
          blocks: res.workout.blocks,
        };
        this.aiBusy = false;
        this.aiError = null;
        this.render();
        this.app.toast(`Generated "${res.workout.name}" — review, save, or ride now!`, 'success');
      } catch (err) {
        this.aiBusy = false;
        this.aiError = err?.message || 'Could not generate workout.';
        this.render();
      }
    };

    this.container.querySelector('#bv-ai-generate')?.addEventListener('click', runAiGenerate);
    aiInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !this.aiBusy) {
        e.preventDefault();
        runAiGenerate();
      }
    });

    this.container.querySelector('#bv-name').addEventListener('input', (e) => { this.draft.name = e.target.value; });
    this.container.querySelector('#bv-cat').addEventListener('change', (e) => { this.draft.category = e.target.value; });
    this.container.querySelector('#bv-desc').addEventListener('input', (e) => { this.draft.description = e.target.value; });

    this.container.querySelector('#bv-btn-reset').addEventListener('click', () => {
      this.draft = defaultDraft();
      this.render();
    });

    this.container.querySelector('#bv-btn-export').addEventListener('click', async () => {
      const xml = serializeToZWO(this._buildWorkoutObject());
      const blob = new Blob([xml], { type: 'application/xml' });
      const filename = `${(this.draft.name || 'custom').replace(/[^a-z0-9-_]+/gi, '_')}.zwo`;
      await downloadBlob(blob, filename);
      this.app.toast('Exported workout to .zwo file!', 'success');
    });

    this.container.querySelector('#bv-btn-save').addEventListener('click', async () => {
      const w = this._buildWorkoutObject();
      await this.app.saveCustomWorkout(w);
      this.draft.id = w.id;
      this.app.toast(`Saved "${w.name}" to your Workout Library!`, 'success');
    });

    this.container.querySelector('#bv-btn-ride').addEventListener('click', async () => {
      const w = this._buildWorkoutObject();
      await this.app.saveCustomWorkout(w);
      this.draft.id = w.id;
      this.app.loadWorkoutAndGoToRide(w);
    });

    // Add block buttons
    this.container.querySelectorAll('[data-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.add;
        if (t === 'warmup') this.draft.blocks.push({ type: 'warmup', duration: 300, powerLow: 0.45, powerHigh: 0.75, label: 'Warmup' });
        else if (t === 'cooldown') this.draft.blocks.push({ type: 'cooldown', duration: 300, powerLow: 0.65, powerHigh: 0.40, label: 'Cooldown' });
        else if (t === 'ramp') this.draft.blocks.push({ type: 'ramp', duration: 240, powerLow: 0.65, powerHigh: 1.05, label: 'Ramp' });
        else if (t === 'intervals') this.draft.blocks.push({ type: 'intervals', repeat: 4, onDuration: 120, onPower: 1.10, offDuration: 120, offPower: 0.55, label: 'Intervals' });
        else if (t === 'freeride') this.draft.blocks.push({ type: 'freeride', duration: 300, label: 'Free Ride' });
        else this.draft.blocks.push({ type: 'steady', duration: 300, power: 0.85, label: 'Steady Block' });
        this.render();
      });
    });

    // Field updates
    this.container.querySelectorAll('[data-field]').forEach((input) => {
      const handler = () => {
        const idx = Number(input.dataset.idx);
        const field = input.dataset.field;
        const b = this.draft.blocks[idx];
        if (!b) return;

        if (field === 'label' || field === 'message') {
          b[field] = input.value;
          return;
        }
        const val = parseFloat(input.value);
        if (!Number.isFinite(val)) return;

        if (field === 'durationMin') b.duration = Math.max(15, Math.round(val * 60));
        else if (field === 'powerPct') b.power = Math.max(0.2, val / 100);
        else if (field === 'powerLowPct') b.powerLow = Math.max(0.2, val / 100);
        else if (field === 'powerHighPct') b.powerHigh = Math.max(0.2, val / 100);
        else if (field === 'onPowerPct') b.onPower = Math.max(0.2, val / 100);
        else if (field === 'offPowerPct') b.offPower = Math.max(0.2, val / 100);
        else if (field === 'repeat') b.repeat = Math.max(1, Math.round(val));
        else if (field === 'onDuration') b.onDuration = Math.max(5, Math.round(val));
        else if (field === 'offDuration') b.offDuration = Math.max(5, Math.round(val));

        this._refreshPreviewOnly();
      };
      input.addEventListener('change', () => { handler(); this.render(); });
      input.addEventListener('input', handler);
    });

    // Move / Duplicate / Delete
    this.container.querySelectorAll('[data-move]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.move);
        const dir = Number(btn.dataset.dir);
        const target = idx + dir;
        if (target < 0 || target >= this.draft.blocks.length) return;
        const [item] = this.draft.blocks.splice(idx, 1);
        this.draft.blocks.splice(target, 0, item);
        this.render();
      });
    });

    this.container.querySelectorAll('[data-dup]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.dup);
        const copy = JSON.parse(JSON.stringify(this.draft.blocks[idx]));
        this.draft.blocks.splice(idx + 1, 0, copy);
        this.render();
      });
    });

    this.container.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.del);
        this.draft.blocks.splice(idx, 1);
        this.render();
      });
    });
  }

  _refreshPreviewOnly() {
    const ftp = this.app.settings.ftp || 250;
    const canvas = this.container.querySelector('#bv-preview-canvas');
    if (canvas) {
      drawWorkoutThumb(canvas, expandWorkoutBlocks(this.draft.blocks), ftp, { showFtpLabel: true, padX: 12, padTop: 16, padBot: 10 });
    }
  }

  _buildWorkoutObject() {
    return {
      id: this.draft.id || `custom-${Date.now()}`,
      name: (this.draft.name || 'Custom Workout').trim(),
      category: this.draft.category || 'Custom',
      author: 'You',
      description: (this.draft.description || '').trim(),
      builtin: false,
      blocks: JSON.parse(JSON.stringify(this.draft.blocks)),
    };
  }
}

function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
