// ============================================================================
// Route Simulation Hub (Strava GPX Importer + Built-in Courses + Virtual Gearbox)
// ============================================================================

import { parseGpxFile, fetchElevationForRoute } from '../routes/gpxParser.js';
import { GEARBOX_PRESETS } from '../routes/gearbox.js';
import { drawRouteThumb } from '../charts/canvasCharts.js';
import { formatDistance, distUnit } from '../utils/metrics.js';

export class RoutesView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
    this.activeCategory = 'All';
  }

  render() {
    const allRoutes = this.app.getAllRoutes();
    const categories = ['All', ...new Set(allRoutes.map((r) => r.category || 'Imported'))];
    const filtered = allRoutes.filter(
      (r) => this.activeCategory === 'All' || (r.category || 'Imported') === this.activeCategory
    );

    const { units, virtualGearPreset, trainerDifficultyPct } = this.app.settings;
    const activePreset = virtualGearPreset || 'zwift-24';
    const diffPct = trainerDifficultyPct ?? 50;

    this.container.innerHTML = `
      <!-- Strava GPX Dropzone -->
      <div class="dropzone" id="rt-dropzone">
        <strong>Import Strava / GPS Route (.gpx)</strong> — Drag & drop any <code>.gpx</code> file from Strava, Garmin Connect, RideWithGPS, or Komoot here, or click to browse.
        <input type="file" id="rt-file-input" accept=".gpx,.xml" class="hidden" multiple />
      </div>

      <!-- Virtual Shifting & Trainer Difficulty Setup -->
      <div class="card" style="margin-bottom:16px">
        <div class="card-header" style="flex-wrap:wrap">
          <div>
            <h3 class="card-title">⚙️ Virtual Shifting Gearbox (Zwift Cog Ready)</h3>
            <div class="card-sub">
              Choose your virtual drivetrain for route simulation. Shift anytime during a ride with <strong>[ / ]</strong> (or <strong>Q / E</strong>), on-screen buttons, or <strong>F</strong> to toggle SRAM front chainrings (works great with SwiftControl too!).
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
            <label style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600">
              <span>Trainer Difficulty</span>
              <input type="range" id="rt-diff-slider" min="0" max="100" step="5" value="${diffPct}" style="width:110px;accent-color:var(--accent)" />
              <span class="mono" id="rt-diff-val" style="min-width:36px">${diffPct}%</span>
            </label>
          </div>
        </div>

        <div class="gearbox-preset-grid" id="rt-gear-presets">
          ${Object.values(GEARBOX_PRESETS).map((p) => `
            <button class="gear-preset-card ${p.id === activePreset ? 'active' : ''}" data-preset="${p.id}">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                <strong style="font-size:13px">${esc(p.name)}</strong>
                <span class="badge" style="${p.id === activePreset ? 'background:rgba(56,189,248,0.22);color:#7dd3fc' : ''}">
                  ${p.style === 'sequential' ? '1–24' : '2×12'}
                </span>
              </div>
              <div style="font-size:11px;color:var(--text-2);margin-top:4px">${esc(p.subtitle)}</div>
            </button>
          `).join('')}
        </div>
      </div>

      <!-- Category Filter -->
      <div class="toolbar">
        <div class="filter-pills" id="rt-cats">
          ${categories.map((c) => `
            <button class="filter-pill ${c === this.activeCategory ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}</button>
          `).join('')}
        </div>
        <div class="card-sub">${filtered.length} route${filtered.length === 1 ? '' : 's'} available</div>
      </div>

      <!-- Routes Grid -->
      <div class="workout-grid">
        ${filtered.length === 0 ? `<div class="empty-state" style="grid-column:1/-1">No routes match this filter. Drop a Strava .gpx file above!</div>` : ''}
        ${filtered.map((r) => {
          const elevText = units === 'imperial'
            ? `${Math.round(r.elevationGainM * 3.28084)} ft`
            : `${r.elevationGainM} m`;
          const isLoaded = this.app.routeEngine.route?.id === r.id;
          return `
            <article class="workout-card" style="${isLoaded ? 'border-color:var(--accent)' : ''}">
              <div class="workout-card-top">
                <div>
                  <h3 class="workout-card-title">${esc(r.name)}</h3>
                  <div style="font-size:11px;color:var(--text-2);margin-top:2px">${esc(r.category || 'Route')}</div>
                </div>
                <span class="badge">${formatDistance(r.totalDistanceM, units)} ${distUnit(units)}</span>
              </div>
              <p class="workout-card-desc">${esc(r.description || '')}</p>
              <div class="workout-thumb">
                <canvas data-route-thumb="${esc(r.id)}"></canvas>
              </div>
              <div class="workout-stats-row">
                <span>⛰️ <strong>+${elevText}</strong></span>
                <span>Max <strong>${r.maxGradePct > 0 ? '+' : ''}${r.maxGradePct}%</strong></span>
                <span>Min <strong>${r.minGradePct}%</strong></span>
                ${r.hasElevation === false ? `<span style="color:#fde68a">No &lt;ele&gt; in GPX</span>` : ''}
              </div>
              <div class="workout-card-actions">
                <button class="btn btn-primary btn-sm" data-rt-action="ride" data-id="${esc(r.id)}">
                  ${isLoaded ? '⚡ Active — Go to Ride' : '🗺️ Simulate Route'}
                </button>
                ${r.hasElevation === false ? `<button class="btn btn-ghost btn-sm" data-rt-action="fetch-ele" data-id="${esc(r.id)}">⛰️ Fetch Elevation</button>` : ''}
                ${!r.builtin ? `<button class="btn btn-danger btn-sm" style="margin-left:auto" data-rt-action="delete" data-id="${esc(r.id)}" title="Delete Route">🗑️</button>` : ''}
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `;

    // Render elevation profile thumbnails
    requestAnimationFrame(() => {
      for (const r of filtered) {
        const canvas = this.container.querySelector(`canvas[data-route-thumb="${CSS.escape(r.id)}"]`);
        if (canvas) drawRouteThumb(canvas, r);
      }
    });

    this._bindEvents();
  }

  _bindEvents() {
    const dz = this.container.querySelector('#rt-dropzone');
    const fi = this.container.querySelector('#rt-file-input');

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

    this.container.querySelectorAll('#rt-gear-presets [data-preset]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await this.app.setVirtualGearPreset(btn.dataset.preset);
        this.render();
      });
    });

    const diffSlider = this.container.querySelector('#rt-diff-slider');
    const diffVal = this.container.querySelector('#rt-diff-val');
    diffSlider.addEventListener('input', () => {
      diffVal.textContent = `${diffSlider.value}%`;
    });
    diffSlider.addEventListener('change', async () => {
      await this.app.setTrainerDifficulty(Number(diffSlider.value));
    });

    this.container.querySelectorAll('#rt-cats button').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeCategory = btn.dataset.cat;
        this.render();
      });
    });

    this.container.querySelectorAll('[data-rt-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        const action = btn.dataset.rtAction;
        const route = this.app.getAllRoutes().find((r) => r.id === id);
        if (!route) return;

        if (action === 'ride') {
          this.app.loadRouteAndGoToRide(route);
        } else if (action === 'fetch-ele') {
          btn.disabled = true;
          btn.textContent = 'Fetching…';
          try {
            const enriched = await fetchElevationForRoute(route, (pct) => {
              btn.textContent = `Fetching ${pct}%…`;
            });
            await this.app.saveCustomRoute(enriched);
            if (this.app.routeEngine.route?.id === enriched.id) {
              this.app.routeEngine.load(enriched, {
                gearboxPreset: this.app.settings.virtualGearPreset,
                trainerDifficultyPct: this.app.settings.trainerDifficultyPct,
              });
            }
            this.app.toast(`Elevation loaded for "${enriched.name}" (+${enriched.elevationGainM} m climbing)!`, 'success');
          } catch (err) {
            this.app.toast(`Could not fetch elevation: ${err.message}`, 'error');
          } finally {
            this.render();
          }
        } else if (action === 'delete') {
          await this.app.deleteCustomRoute(route.id);
          this.render();
        }
      });
    });
  }

  async _handleFiles(fileList) {
    if (!fileList || fileList.length === 0) return;
    let count = 0;
    for (const file of fileList) {
      try {
        const text = await file.text();
        let route = parseGpxFile(file.name, text);
        if (!route.hasElevation) {
          this.app.toast(`"${route.name}" had no <ele> tags — fetching real elevation from GPS coordinates…`, 'info');
          try {
            route = await fetchElevationForRoute(route);
            this.app.toast(`Loaded real elevation for "${route.name}" (+${route.elevationGainM} m)!`, 'success');
          } catch (eleErr) {
            this.app.toast(`Imported "${route.name}" (elevation lookup failed: ${eleErr.message} — click Fetch Elevation on the card to retry).`, 'info');
          }
        }
        await this.app.saveCustomRoute(route);
        count++;
      } catch (err) {
        this.app.toast(`GPX import failed (${file.name}): ${err.message}`, 'error');
      }
    }
    if (count > 0) {
      this.app.toast(`Imported ${count} GPX route${count > 1 ? 's' : ''}!`, 'success');
      this.render();
    }
  }
}

function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
