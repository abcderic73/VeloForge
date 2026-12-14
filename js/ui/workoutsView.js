// ============================================================================
// Workouts Library & File Importer (.zwo, .mrc, .erg) View
// ============================================================================

import { expandWorkoutBlocks, parseWorkoutFile, serializeToZWO } from '../workouts/parser.js';
import { summarizeWorkoutSegments, formatDurationLong } from '../utils/metrics.js';
import { drawWorkoutThumb } from '../charts/canvasCharts.js';

const DURATION_BUCKETS = [
  { id: 'all',  label: 'All Lengths', match: () => true },
  { id: '30',   label: '≤30m',        match: (sec) => sec <= 32 * 60 },
  { id: '45',   label: '45m',         match: (sec) => sec > 32 * 60 && sec <= 52 * 60 },
  { id: '60',   label: '60m',         match: (sec) => sec > 52 * 60 && sec <= 68 * 60 },
  { id: '75+',  label: '75m+',        match: (sec) => sec > 68 * 60 },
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
  Test:        '#c084fc',
  Custom:      '#38bdf8',
};

export class WorkoutsView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this.activeCategory = 'All';
    this.activeDuration = 'all';
    this.sortBy = 'default';
    this.searchQuery = '';
  }

  render() {
    const allWorkouts = this.app.getAllWorkouts();
    const categories = ['All', ...new Set(allWorkouts.map((w) => w.category || 'Custom'))];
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

    this.container.innerHTML = `
      <div class="dropzone" id="wv-dropzone">
        <strong>Import Workout File</strong> — Drag & drop a <code>.zwo</code> (Zwift), <code>.mrc</code>, or <code>.erg</code> file here, or click to browse.
        <input type="file" id="wv-file-input" accept=".zwo,.mrc,.erg,.xml,.txt" class="hidden" multiple />
      </div>

      <div class="workout-filters-bar">
        <div class="toolbar" style="margin-bottom:0">
          <div class="filter-pills" id="wv-cats">
            ${categories.map((c) => `
              <button class="filter-pill ${c === this.activeCategory ? 'active' : ''}" data-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>
            `).join('')}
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

    // Draw thumbnails
    requestAnimationFrame(() => {
      for (const { workout: w, segs } of sorted) {
        const canvas = this.container.querySelector(`canvas[data-thumb="${CSS.escape(w.id)}"]`);
        if (canvas) {
          drawWorkoutThumb(canvas, segs, ftp, { showFtpLabel: true });
        }
      }
    });

    this._bindEvents();
  }

  _bindEvents() {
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
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `${workout.name.replace(/[^a-z0-9-_]+/gi, '_')}.zwo`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 200);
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
