// ============================================================================
// Workouts Library & File Importer (.zwo, .mrc, .erg) View
// ============================================================================

import { expandWorkoutBlocks, parseWorkoutFile, serializeToZWO } from '../workouts/parser.js';
import { summarizeWorkoutSegments, formatDurationLong } from '../utils/metrics.js';
import { drawWorkoutThumb } from '../charts/canvasCharts.js';
import { formatLocalDateYmd } from '../integrations/intervals.js';
import { downloadBlob } from '../utils/download.js';

const DURATION_BUCKETS = [
  { id: 'all',  label: 'All Lengths', match: () => true },
  { id: '30',   label: '≤30m',        match: (sec) => sec <= 32 * 60 },
  { id: '45',   label: '45m',         match: (sec) => sec > 32 * 60 && sec <= 52 * 60 },
  { id: '60',   label: '60m',         match: (sec) => sec > 52 * 60 && sec <= 68 * 60 },
  { id: '75',   label: '75m',         match: (sec) => sec > 68 * 60 && sec <= 82 * 60 },
  { id: '90+',  label: '90m+',        match: (sec) => sec > 82 * 60 },
];

const CATEGORY_ORDER = [
  'Recovery',
  'Endurance',
  'Tempo',
  'Sweet Spot',
  'Threshold',
  'VO2 Max',
  'Anaerobic',
  'Sprint',
  'Test',
];

const SORT_OPTIONS = [
  { id: 'default',       label: 'Sort: Zone Order' },
  { id: 'duration-asc',  label: 'Duration: Shortest' },
  { id: 'duration-desc', label: 'Duration: Longest' },
  { id: 'level-asc',     label: 'Level: Easiest → Hardest' },
  { id: 'level-desc',    label: 'Level: Hardest → Easiest' },
  { id: 'tss-asc',       label: 'TSS: Low → High' },
  { id: 'tss-desc',      label: 'TSS: High → Low' },
  { id: 'if-desc',       label: 'Intensity (IF): High → Low' },
  { id: 'name-asc',      label: 'Name: A → Z' },
];

const CATEGORY_COLORS = {
  Recovery:    '#94a3b8',
  Endurance:   '#38bdf8',
  Tempo:       '#22c55e',
  'Sweet Spot':'#84cc16',
  Threshold:   '#eab308',
  'VO2 Max':   '#f97316',
  Anaerobic:   '#ef4444',
  Sprint:      '#c084fc',
  Test:        '#ec4899',
  Custom:      '#38bdf8',
  Imported:    '#38bdf8',
};

export class WorkoutsView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this.activeCategory = 'All';
    this.activeDuration = 'all';
    this.sortBy = 'default';
    this.searchQuery = '';
    this.selectedPlanDate = null;
  }

  render() {
    const allWorkouts = this.app.getAllWorkouts();
    const catCounts = new Map();
    for (const w of allWorkouts) {
      const cat = w.category || 'Custom';
      catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
    }
    const orderedCats = CATEGORY_ORDER.filter((c) => catCounts.has(c));
    const extraCats = [...catCounts.keys()].filter((c) => !CATEGORY_ORDER.includes(c));
    const categories = ['All', ...orderedCats, ...extraCats];
    const ftp = this.app.settings.ftp || 250;

    // Precompute segments & stats once per workout for fast filtering, sorting, and rendering
    const enriched = allWorkouts.map((w, idx) => {
      const segs = expandWorkoutBlocks(w.blocks);
      const stats = summarizeWorkoutSegments(segs, ftp);
      return { workout: w, segs, stats, idx };
    });

    const durBucket = DURATION_BUCKETS.find((b) => b.id === this.activeDuration) || DURATION_BUCKETS[0];
    const q = this.searchQuery.trim().toLowerCase();

    const filtered = enriched.filter(({ workout: w, stats }) => {
      const catOk = this.activeCategory === 'All' || (w.category || 'Custom') === this.activeCategory;
      const durOk = durBucket.match(stats.duration);
      const qOk = !q
        || w.name.toLowerCase().includes(q)
        || (w.description || '').toLowerCase().includes(q)
        || (w.category || '').toLowerCase().includes(q);
      return catOk && durOk && qOk;
    });

    // Apply sort
    const sorted = [...filtered];
    if (this.sortBy === 'duration-asc') {
      sorted.sort((a, b) => a.stats.duration - b.stats.duration || a.idx - b.idx);
    } else if (this.sortBy === 'duration-desc') {
      sorted.sort((a, b) => b.stats.duration - a.stats.duration || a.idx - b.idx);
    } else if (this.sortBy === 'level-asc') {
      sorted.sort((a, b) => (a.workout.level ?? 99) - (b.workout.level ?? 99) || a.stats.tss - b.stats.tss);
    } else if (this.sortBy === 'level-desc') {
      sorted.sort((a, b) => (b.workout.level ?? -1) - (a.workout.level ?? -1) || b.stats.tss - a.stats.tss);
    } else if (this.sortBy === 'tss-asc') {
      sorted.sort((a, b) => a.stats.tss - b.stats.tss || a.idx - b.idx);
    } else if (this.sortBy === 'tss-desc') {
      sorted.sort((a, b) => b.stats.tss - a.stats.tss || a.idx - b.idx);
    } else if (this.sortBy === 'if-desc') {
      sorted.sort((a, b) => b.stats.ifactor - a.stats.ifactor || b.stats.tss - a.stats.tss);
    } else if (this.sortBy === 'name-asc') {
      sorted.sort((a, b) => a.workout.name.localeCompare(b.workout.name));
    }

    const isFiltered = this.activeCategory !== 'All' || this.activeDuration !== 'all' || Boolean(q) || this.sortBy !== 'default';

    // Build 7-day Intervals.icu Coach Training Plan section (Today + next 6 days)
    const intervalsConnected = this.app.intervals.isConnected;
    const planDays = intervalsConnected ? this._buildPlanDays(ftp) : [];
    const todayYmd = formatLocalDateYmd(new Date());
    if (intervalsConnected) {
      if (!this.selectedPlanDate || !planDays.some((d) => d.ymd === this.selectedPlanDate)) {
        const firstWithWorkout = planDays.find((d) => d.workouts.length > 0);
        this.selectedPlanDate = planDays[0]?.workouts.length > 0
          ? todayYmd
          : (firstWithWorkout?.ymd || todayYmd);
      }
    }
    const activePlanDay = planDays.find((d) => d.ymd === this.selectedPlanDate) || planDays[0] || null;
    const planHtml = intervalsConnected
      ? this._renderIntervalsPlanHtml(planDays, activePlanDay, ftp)
      : `
        <div class="intervals-promo-strip">
          <div style="display:flex;align-items:center;gap:10px;min-width:0">
            <span class="intervals-mark intervals-mark-sm" aria-hidden="true">ICU</span>
            <span style="font-size:12px;color:var(--text-1)">
              Have a coach or training plan on <strong>Intervals.icu</strong>? Auto-sync your next 7 days of planned cycling workouts &amp; upload rides back.
            </span>
          </div>
          <button class="btn btn-ghost btn-sm" id="wv-btn-intervals-setup" style="flex-shrink:0">Connect in Settings →</button>
        </div>
      `;

    this.container.innerHTML = `
      ${planHtml}

      <div class="dropzone" id="wv-dropzone">
        <strong>Import Workout File</strong> — Drag & drop a <code>.zwo</code> (Zwift), <code>.mrc</code>, or <code>.erg</code> file here, or click to browse.
        <input type="file" id="wv-file-input" accept=".zwo,.mrc,.erg,.xml,.txt" class="hidden" multiple />
      </div>

      <div class="workout-filters-bar">
        <div class="toolbar" style="margin-bottom:0">
          <div class="filter-pills" id="wv-cats">
            ${categories.map((c) => {
              const count = c === 'All' ? allWorkouts.length : (catCounts.get(c) || 0);
              const dotColor = c === 'All' ? null : (CATEGORY_COLORS[c] || '#38bdf8');
              return `
                <button class="filter-pill ${c === this.activeCategory ? 'active' : ''}" data-cat="${escapeHtml(c)}">
                  ${dotColor ? `<span class="filter-pill-dot" style="background:${dotColor}" aria-hidden="true"></span>` : ''}
                  <span>${escapeHtml(c)}</span>
                  <span class="filter-pill-count">${count}</span>
                </button>
              `;
            }).join('')}
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <input type="search" class="input" id="wv-search" placeholder="Search workouts…" value="${escapeHtml(this.searchQuery)}" style="width:190px" />
            <select class="select" id="wv-sort" aria-label="Sort workouts" style="width:auto;min-width:175px;padding:7px 10px;font-size:12px">
              ${SORT_OPTIONS.map((opt) => `
                <option value="${opt.id}" ${opt.id === this.sortBy ? 'selected' : ''}>${escapeHtml(opt.label)}</option>
              `).join('')}
            </select>
            <button class="btn btn-primary" id="wv-btn-new">+ Build Workout</button>
          </div>
        </div>

        <div class="toolbar" style="margin-bottom:0">
          <div class="filter-pills" id="wv-durs">
            <span class="filter-group-label">Duration</span>
            ${DURATION_BUCKETS.map((b) => `
              <button class="filter-pill filter-pill-sm ${b.id === this.activeDuration ? 'active' : ''}" data-dur="${b.id}">${escapeHtml(b.label)}</button>
            `).join('')}
          </div>
          <div style="display:flex;align-items:center;gap:10px;font-size:12px;color:var(--text-2)">
            <span>Showing <strong style="color:var(--text-0)">${sorted.length}</strong> of ${allWorkouts.length} workouts</span>
            ${isFiltered ? `<button class="btn btn-ghost btn-sm" id="wv-btn-reset-filters" style="padding:3px 9px;font-size:11px">Reset</button>` : ''}
          </div>
        </div>
      </div>

      <div class="workout-grid" id="wv-grid">
        ${sorted.length === 0 ? `<div class="empty-state" style="grid-column:1/-1">No workouts match your filters. Try another duration/zone or build a custom workout!</div>` : ''}
        ${sorted.map(({ workout: w, stats }) => {
          const cat = w.category || 'Custom';
          const catColor = CATEGORY_COLORS[cat] || '#38bdf8';
          const hasLevel = typeof w.level === 'number';
          return `
            <article class="workout-card" data-id="${escapeHtml(w.id)}">
              <div class="workout-card-top">
                <div>
                  <h3 class="workout-card-title">${escapeHtml(w.name)}</h3>
                  <div style="font-size:11px;color:var(--text-2);margin-top:2px">${escapeHtml(cat)} • ${escapeHtml(w.author || 'You')}</div>
                </div>
                <div class="workout-card-badges">
                  ${hasLevel ? `<span class="level-badge" style="--lvl-color:${catColor}" title="${escapeHtml(cat)} Progression Level ${w.level.toFixed(1)}">Lvl ${w.level.toFixed(1)}</span>` : ''}
                  <span class="badge">${formatDurationLong(stats.duration)}</span>
                </div>
              </div>
              <p class="workout-card-desc">${escapeHtml(w.description || '')}</p>
              <div class="workout-thumb">
                <canvas data-thumb="${escapeHtml(w.id)}"></canvas>
              </div>
              <div class="workout-stats-row">
                <span>TSS <strong>${stats.tss}</strong></span>
                <span>IF <strong>${stats.ifactor.toFixed(2)}</strong></span>
                <span>NP <strong>${stats.np}W</strong></span>
                <span>${stats.kj} kJ</span>
              </div>
              <div class="workout-card-actions">
                <button class="btn btn-primary btn-sm" data-action="load" data-id="${escapeHtml(w.id)}">⚡ Ride This</button>
                <button class="btn btn-ghost btn-sm" data-action="edit" data-id="${escapeHtml(w.id)}">✏️ Edit</button>
                <button class="btn btn-ghost btn-sm" data-action="export" data-id="${escapeHtml(w.id)}" title="Download .zwo">⬇ .zwo</button>
                ${!w.builtin ? `<button class="btn btn-danger btn-sm" style="margin-left:auto" data-action="delete" data-id="${escapeHtml(w.id)}" title="Delete">🗑️</button>` : ''}
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `;

    // Draw thumbnails (library + selected Intervals.icu planned workouts)
    requestAnimationFrame(() => {
      if (activePlanDay) {
        for (const item of activePlanDay.workouts) {
          const canvas = this.container.querySelector(`canvas[data-plan-thumb="${CSS.escape(item.workout.id)}"]`);
          if (canvas) {
            drawWorkoutThumb(canvas, item.segs, ftp, { showFtpLabel: true });
          }
        }
      }
      for (const { workout: w, segs } of sorted) {
        const canvas = this.container.querySelector(`canvas[data-thumb="${CSS.escape(w.id)}"]`);
        if (canvas) {
          drawWorkoutThumb(canvas, segs, ftp, { showFtpLabel: true });
        }
      }
    });

    this._bindEvents(activePlanDay);
  }

  _buildPlanDays(ftp) {
    const today = new Date();
    const planned = this.app.getIntervalsPlannedWorkouts();
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
      const ymd = formatLocalDateYmd(d);
      const dayWorkouts = planned
        .filter((w) => w.scheduledDate === ymd)
        .map((w) => {
          const segs = expandWorkoutBlocks(w.blocks);
          const stats = summarizeWorkoutSegments(segs, ftp);
          const completed = this.app.isIntervalsWorkoutCompleted(w);
          return { workout: w, segs, stats, completed };
        });
      days.push({
        ymd,
        isToday: i === 0,
        dayShort: d.toLocaleDateString(undefined, { weekday: 'short' }),
        dateNum: d.getDate(),
        dateLong: d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
        workouts: dayWorkouts,
      });
    }
    return days;
  }

  _renderIntervalsPlanHtml(planDays, activeDay, ftp) {
    const lastSync = this.app.intervals.lastSyncedAt
      ? `Synced ${new Date(this.app.intervals.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : 'Not synced yet';
    const syncing = this.app.intervalsSyncing;
    const totalCount = planDays.reduce((sum, d) => sum + d.workouts.length, 0);

    return `
      <section class="card intervals-plan-panel" aria-label="Intervals.icu 7-day planned workouts">
        <div class="card-header" style="flex-wrap:wrap;margin-bottom:12px">
          <div>
            <h3 class="card-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span class="intervals-mark intervals-mark-sm" aria-hidden="true">ICU</span>
              <span>Coach Training Plan</span>
              <span class="badge" style="background:rgba(16,185,129,0.16);color:#10b981;font-size:11px">Next 7 Days • ${totalCount} ${totalCount === 1 ? 'workout' : 'workouts'}</span>
            </h3>
            <div class="card-sub">
              Intervals.icu (${escapeHtml(this.app.intervals.athleteDisplayName)}) • ${escapeHtml(lastSync)}
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <button class="btn btn-ghost btn-sm" id="wv-btn-plan-sync" ${syncing ? 'disabled' : ''}>
              ${syncing ? 'Syncing…' : '🔄 Sync Plan'}
            </button>
            <button class="btn btn-ghost btn-sm" id="wv-btn-plan-settings" title="Intervals.icu settings">⚙️</button>
          </div>
        </div>

        <div class="plan-week-strip">
          ${planDays.map((d) => {
            const selected = activeDay && d.ymd === activeDay.ymd;
            const first = d.workouts[0] || null;
            const allDone = d.workouts.length > 0 && d.workouts.every((x) => x.completed);
            return `
              <button type="button" class="plan-day-tile ${selected ? 'selected' : ''} ${d.isToday ? 'today' : ''} ${d.workouts.length === 0 ? 'rest' : ''}" data-plan-date="${d.ymd}">
                <div class="plan-day-head">
                  <span class="plan-day-lbl">${escapeHtml(d.dayShort)} ${d.dateNum}</span>
                  ${d.isToday ? `<span class="plan-today-pill">Today</span>` : ''}
                  ${allDone ? `<span title="Completed" style="color:#22c55e;font-weight:800">✓</span>` : ''}
                </div>
                ${first ? `
                  <div class="plan-day-title">${escapeHtml(first.workout.name)}</div>
                  <div class="plan-day-meta mono">
                    ${formatDurationLong(first.stats.duration)} • ${first.stats.tss} TSS${d.workouts.length > 1 ? ` (+${d.workouts.length - 1})` : ''}
                  </div>
                ` : `
                  <div class="plan-day-rest">Rest / Open</div>
                `}
              </button>
            `;
          }).join('')}
        </div>

        ${activeDay ? `
          <div class="plan-day-detail">
            ${activeDay.workouts.length === 0 ? `
              <div class="plan-rest-detail">
                <strong>${escapeHtml(activeDay.dateLong)}</strong> — No cycling workout scheduled on Intervals.icu. Take a rest day or pick a session from the library below.
              </div>
            ` : activeDay.workouts.map(({ workout: w, stats, completed }) => `
              <div class="plan-workout-detail" data-plan-workout-id="${escapeHtml(w.id)}">
                <div class="plan-workout-head">
                  <div>
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                      <span class="badge" style="font-size:11px">${escapeHtml(activeDay.isToday ? `Today • ${activeDay.dateLong}` : activeDay.dateLong)}</span>
                      ${completed ? `<span class="badge" style="background:rgba(34,197,94,0.16);color:#22c55e;font-size:11px">✓ Completed</span>` : ''}
                      ${!w.hasStructuredSteps ? `<span class="badge" style="background:rgba(245,158,11,0.16);color:#f59e0b;font-size:11px">Unstructured / Free Ride</span>` : ''}
                    </div>
                    <h4 class="plan-workout-title">${escapeHtml(w.name)}</h4>
                  </div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                    <button class="btn btn-primary btn-sm" data-plan-action="load" data-plan-id="${escapeHtml(w.id)}">⚡ Ride This</button>
                    <button class="btn btn-ghost btn-sm" data-plan-action="save-copy" data-plan-id="${escapeHtml(w.id)}" title="Save permanent copy in My Workouts">💾 Save Copy</button>
                    <button class="btn btn-ghost btn-sm" data-plan-action="edit" data-plan-id="${escapeHtml(w.id)}" title="Open in Workout Builder">✏️ Edit</button>
                  </div>
                </div>

                ${w.coachNotes ? `
                  <div class="plan-coach-notes">
                    <strong>Coach Notes:</strong> ${escapeHtml(w.coachNotes)}
                  </div>
                ` : ''}

                <div class="workout-thumb" style="height:96px">
                  <canvas data-plan-thumb="${escapeHtml(w.id)}"></canvas>
                </div>

                <div class="workout-stats-row">
                  <span>Duration <strong>${formatDurationLong(stats.duration)}</strong></span>
                  <span>TSS <strong>${stats.tss}</strong></span>
                  <span>IF <strong>${stats.ifactor.toFixed(2)}</strong></span>
                  <span>NP <strong>${stats.np}W</strong></span>
                  <span>${stats.kj} kJ</span>
                  <span style="margin-left:auto;color:var(--text-2)">Scaled to ${ftp}W FTP</span>
                </div>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </section>
    `;
  }

  _bindEvents(activePlanDay = null) {
    this.container.querySelector('#wv-btn-intervals-setup')?.addEventListener('click', () => {
      this.app.navigate('settings');
    });

    this.container.querySelector('#wv-btn-plan-settings')?.addEventListener('click', () => {
      this.app.navigate('settings');
    });

    this.container.querySelector('#wv-btn-plan-sync')?.addEventListener('click', async () => {
      await this.app.syncIntervalsPlan({ silent: false }).catch(() => {});
    });

    this.container.querySelectorAll('[data-plan-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedPlanDate = btn.dataset.planDate;
        this.render();
      });
    });

    this.container.querySelectorAll('[data-plan-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.planId;
        const action = btn.dataset.planAction;
        const match = (activePlanDay?.workouts || []).find((x) => x.workout.id === id);
        if (!match) return;
        const workout = match.workout;

        if (action === 'load') {
          this.app.loadWorkoutAndGoToRide(workout);
        } else if (action === 'edit') {
          this.app.openWorkoutInBuilder(workout);
        } else if (action === 'save-copy') {
          const copy = {
            ...workout,
            id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            category: 'Custom',
            author: 'Intervals.icu',
            builtin: false,
          };
          await this.app.saveCustomWorkout(copy);
          this.app.toast(`Saved "${workout.name}" to your Workout Library!`, 'success');
          this.render();
        }
      });
    });
    const dz = this.container.querySelector('#wv-dropzone');
    const fi = this.container.querySelector('#wv-file-input');

    dz.addEventListener('click', () => fi.click());
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      this._handleFiles(e.dataTransfer.files);
    });
    fi.addEventListener('change', () => {
      this._handleFiles(fi.files);
      fi.value = '';
    });

    this.container.querySelectorAll('#wv-cats button').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeCategory = btn.dataset.cat;
        this.render();
      });
    });

    this.container.querySelectorAll('#wv-durs button').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeDuration = btn.dataset.dur;
        this.render();
      });
    });

    const sortSel = this.container.querySelector('#wv-sort');
    if (sortSel) {
      sortSel.addEventListener('change', () => {
        this.sortBy = sortSel.value;
        this.render();
      });
    }

    const resetBtn = this.container.querySelector('#wv-btn-reset-filters');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        this.activeCategory = 'All';
        this.activeDuration = 'all';
        this.sortBy = 'default';
        this.searchQuery = '';
        this.render();
      });
    }

    const search = this.container.querySelector('#wv-search');
    search.addEventListener('input', () => {
      this.searchQuery = search.value;
      this.render();
      const el = this.container.querySelector('#wv-search');
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });

    this.container.querySelector('#wv-btn-new').addEventListener('click', () => {
      this.app.openWorkoutInBuilder(null);
    });

    this.container.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        const action = btn.dataset.action;
        const workout = this.app.getAllWorkouts().find((w) => w.id === id);
        if (!workout) return;

        if (action === 'load') {
          this.app.loadWorkoutAndGoToRide(workout);
        } else if (action === 'edit') {
          this.app.openWorkoutInBuilder(workout);
        } else if (action === 'export') {
          const xml = serializeToZWO(workout);
          const blob = new Blob([xml], { type: 'application/xml' });
          const filename = `${workout.name.replace(/[^a-z0-9-_]+/gi, '_')}.zwo`;
          await downloadBlob(blob, filename);
          this.app.toast(`Exported ${workout.name}.zwo`, 'success');
        } else if (action === 'delete') {
          await this.app.deleteCustomWorkout(workout.id);
          this.render();
        }
      });
    });
  }

  async _handleFiles(fileList) {
    if (!fileList || fileList.length === 0) return;
    let imported = 0;
    for (const file of fileList) {
      try {
        const text = await file.text();
        const workout = parseWorkoutFile(file.name, text, this.app.settings.ftp);
        await this.app.saveCustomWorkout(workout);
        imported++;
      } catch (err) {
        this.app.toast(`Import failed (${file.name}): ${err.message}`, 'error');
      }
    }
    if (imported > 0) {
      this.app.toast(`Imported ${imported} workout${imported > 1 ? 's' : ''}!`, 'success');
      this.render();
    }
  }
}

function escapeHtml(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
