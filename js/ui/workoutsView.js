// ============================================================================
// Workouts Library & File Importer (.zwo, .mrc, .erg) View
// ============================================================================

import { expandWorkoutBlocks, parseWorkoutFile, serializeToZWO } from '../workouts/parser.js';
import { summarizeWorkoutSegments, formatDurationLong } from '../utils/metrics.js';
import { drawWorkoutThumb } from '../charts/canvasCharts.js';

export class WorkoutsView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this.activeCategory = 'All';
    this.searchQuery = '';
  }

  render() {
    const allWorkouts = this.app.getAllWorkouts();
    const categories = ['All', ...new Set(allWorkouts.map((w) => w.category || 'Custom'))];
    const ftp = this.app.settings.ftp || 250;

    const filtered = allWorkouts.filter((w) => {
      const catOk = this.activeCategory === 'All' || (w.category || 'Custom') === this.activeCategory;
      const q = this.searchQuery.trim().toLowerCase();
      const qOk = !q || w.name.toLowerCase().includes(q) || (w.description || '').toLowerCase().includes(q);
      return catOk && qOk;
    });

    this.container.innerHTML = `
      <div class="dropzone" id="wv-dropzone">
        <strong>Import Workout File</strong> — Drag & drop a <code>.zwo</code> (Zwift), <code>.mrc</code>, or <code>.erg</code> file here, or click to browse.
        <input type="file" id="wv-file-input" accept=".zwo,.mrc,.erg,.xml,.txt" class="hidden" multiple />
      </div>

      <div class="toolbar">
        <div class="filter-pills" id="wv-cats">
          ${categories.map((c) => `
            <button class="filter-pill ${c === this.activeCategory ? 'active' : ''}" data-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>
          `).join('')}
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          <input type="search" class="input" id="wv-search" placeholder="Search workouts…" value="${escapeHtml(this.searchQuery)}" style="width:210px" />
          <button class="btn btn-primary" id="wv-btn-new">+ Build Workout</button>
        </div>
      </div>

      <div class="workout-grid" id="wv-grid">
        ${filtered.length === 0 ? `<div class="empty-state" style="grid-column:1/-1">No workouts match your filter. Try importing a .zwo file or building one!</div>` : ''}
        ${filtered.map((w) => {
          const segs = expandWorkoutBlocks(w.blocks);
          const stats = summarizeWorkoutSegments(segs, ftp);
          return `
            <article class="workout-card" data-id="${escapeHtml(w.id)}">
              <div class="workout-card-top">
                <div>
                  <h3 class="workout-card-title">${escapeHtml(w.name)}</h3>
                  <div style="font-size:11px;color:var(--text-2);margin-top:2px">${escapeHtml(w.category || 'Custom')} • ${escapeHtml(w.author || 'You')}</div>
                </div>
                <span class="badge">${formatDurationLong(stats.duration)}</span>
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
      for (const w of filtered) {
        const canvas = this.container.querySelector(`canvas[data-thumb="${CSS.escape(w.id)}"]`);
        if (canvas) {
          drawWorkoutThumb(canvas, expandWorkoutBlocks(w.blocks), ftp, { showFtpLabel: true });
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
