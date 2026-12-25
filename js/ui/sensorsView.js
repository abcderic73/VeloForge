// ============================================================================
// Sensors & Virtual Simulator Hub View (with Live BLE Diagnostics Log)
// ============================================================================

export class SensorsView {
  constructor(container, app) {
    this.container = container;
    this.app = app;
  }

  render() {
    const devices = this.app.devices;
    const status = devices.getStatus();
    const s = devices.sources;
    const supported = devices.isWebBluetoothSupported;

    const hrLiveHtml = (() => {
      if (!status.hr.connected) return 'Not paired';
      const pkts = s.hr.packetCount || 0;
      if (pkts === 0) {
        return `<span style="color:#fde68a">Connected — 0 packets yet (waiting for strap...)</span>`;
      }
      if (s.hr.contactSupported && !s.hr.contactDetected) {
        return `<span style="color:#fde68a">${s.hr.hr ?? 0} bpm • No skin contact detected (wet electrodes)</span>`;
      }
      return `<span><strong>${s.hr.hr ?? '--'} bpm</strong></span><span style="color:var(--text-2)">${pkts} pkts</span>`;
    })();

    const isNativeMobile = Boolean(window.veloforgeMobile?.isNative);
    const isWindows = !isNativeMobile && /Windows/i.test(navigator.userAgent || '');

    this.container.innerHTML = `
      ${!supported ? `
        <div class="alert alert-warn" style="margin-bottom:16px">
          <strong>${isNativeMobile ? 'Bluetooth is not available.' : 'Web Bluetooth is not available in this browser.'}</strong>
          ${isNativeMobile
            ? 'Make sure Bluetooth and Nearby Devices permissions are enabled for VeloForge in your device settings.'
            : 'To pair real BLE trainers and sensors, open VeloForge in <strong>Chrome, Edge, or Brave</strong> over HTTPS (or localhost).'}
          You can still test every feature right now using the <strong>Virtual Trainer Simulator</strong> below!
        </div>
      ` : isWindows ? `
        <div class="alert alert-info" style="margin-bottom:16px">
          <strong>Web Bluetooth Tip (Windows + Wahoo):</strong> Do <em>not</em> pair your HR strap or trainer in Windows Bluetooth Settings — if it's already paired there, remove it in Windows Settings first so Chrome can take direct GATT control. Also make sure your phone/watch isn't already connected to it.
        </div>
      ` : ''}

      <!-- Passive / Dual-Record Mode (Zwift Companion Recording) -->
      <div class="card" style="margin-bottom:16px;border-color:${status.passiveMode ? 'rgba(56,189,248,0.55)' : 'var(--border)'};background:${status.passiveMode ? 'rgba(56,189,248,0.06)' : 'var(--bg-1)'}">
        <div class="card-header" style="margin-bottom:0">
          <div>
            <h3 class="card-title">🛡️ Passive / Dual-Record Mode (Read-Only Trainer) ${status.passiveMode ? '<span class="badge" style="background:rgba(56,189,248,0.2);color:#7dd3fc;margin-left:6px">ACTIVE</span>' : ''}</h3>
            <div class="card-sub">
              Turn this <strong>ON</strong> when running alongside <strong>Zwift</strong>, TrainerRoad, or Rouvy. VeloForge will read live power, cadence, speed, and HR for analysis and <code>.FIT</code>/<code>.TCX</code> backups <em>without</em> requesting FTMS control or changing trainer resistance.
            </div>
          </div>
          <label style="display:inline-flex;align-items:center;gap:10px;cursor:pointer;font-weight:700;white-space:nowrap;padding:6px 12px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border-strong)">
            <input type="checkbox" id="sv-chk-passive" ${status.passiveMode ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--accent);cursor:pointer" />
            <span>${status.passiveMode ? 'Read-Only ON' : 'Full Control'}</span>
          </label>
        </div>
      </div>

      <!-- Virtual Simulator Card -->
      <div class="card" style="margin-bottom:16px;border-color:${status.simulatorRunning ? 'rgba(168,85,247,0.55)' : 'var(--border)'}">
        <div class="card-header">
          <div>
            <h3 class="card-title">🎮 Built-in Virtual Trainer Simulator</h3>
            <div class="card-sub">Simulates an FTMS smart trainer + heart rate monitor + power/cadence sensor so you can test workouts, ERG mode, charts, and .FIT/.TCX exports without hardware.</div>
          </div>
          <button class="btn ${status.simulatorRunning ? 'btn-danger' : 'btn-primary'}" id="sv-btn-sim">
            ${status.simulatorRunning ? 'Stop Simulator' : 'Start Simulator'}
          </button>
        </div>
        <div class="sensor-live-box ${status.simulatorRunning ? '' : 'hidden'}" id="sv-live-sim">
          <span>Power: <strong>${s.sim.power ?? 0} W</strong></span>
          <span>HR: <strong>${s.sim.hr ?? '--'} bpm</strong></span>
          <span>Cadence: <strong>${s.sim.cadence ?? 0} rpm</strong></span>
          <span>Speed: <strong>${(s.sim.speedKmh ?? 0).toFixed(1)} km/h</strong></span>
        </div>
      </div>

      <!-- BLE Hardware Sensors Grid -->
      <div class="sensor-grid">
        ${this._sensorCard({
          type: 'trainer',
          icon: '🚲',
          title: 'Smart Trainer (FTMS)',
          protocol: 'Fitness Machine Service (0x1826)',
          desc: status.passiveMode
            ? 'Read-Only Dual-Record Mode active: reads live watts, cadence & speed without sending ERG/Sim resistance commands.'
            : 'Wahoo KICKR, Tacx Neo/Flux, Elite Direto/Suito, Saris H3, JetBlack, etc. Enables ERG, Resistance, and Sim Slope control.',
          connected: status.trainer.connected,
          reconnecting: status.trainer.reconnecting,
          statusText: status.trainer.connected ? (status.passiveMode ? 'Connected (Read-Only)' : 'Connected (Control)') : status.trainer.reconnecting ? 'Reconnecting…' : 'Offline',
          deviceName: status.trainer.name,
          supported,
          liveHtml: status.trainer.connected
            ? `<span>${s.trainer.power ?? '--'} W</span><span>${s.trainer.cadence ?? '--'} rpm</span><span>${(s.trainer.speedKmh ?? 0).toFixed(1)} km/h</span>`
            : status.trainer.reconnecting
              ? `<span style="color:#fde68a">Signal lost — attempting automatic reconnect…</span>`
              : 'Not paired',
        })}

        ${this._sensorCard({
          type: 'hr',
          icon: '❤️',
          title: 'Heart Rate Monitor',
          protocol: 'Heart Rate Service (0x180D)',
          desc: 'Chest straps and optical armbands (Wahoo TICKR, Polar H10, Garmin HRM-Dual/Pro, Coospo, etc.).',
          connected: status.hr.connected,
          reconnecting: status.hr.reconnecting,
          deviceName: status.hr.name,
          supported,
          liveHtml: status.hr.reconnecting ? `<span style="color:#fde68a">Signal lost — attempting automatic reconnect…</span>` : hrLiveHtml,
        })}

        ${this._sensorCard({
          type: 'power',
          icon: '⚡',
          title: 'Standalone Power Meter',
          protocol: 'Cycling Power Service (0x1818)',
          desc: status.powerMatchActive
            ? `PowerMatch ON — automatically trimming trainer ERG target (${status.powerMatchOffset >= 0 ? '+' : ''}${status.powerMatchOffset}W) to match your power meter.`
            : 'Crank, spider, or pedal power meters (Assioma, Rally, Quarq, Stages, 4iiii). Overrides trainer power when connected (enable PowerMatch in Settings for ERG control).',
          connected: status.power.connected,
          reconnecting: status.power.reconnecting,
          statusText: status.power.connected && status.powerMatchActive ? `Connected (PowerMatch ${status.powerMatchOffset >= 0 ? '+' : ''}${status.powerMatchOffset}W)` : undefined,
          deviceName: status.power.name,
          supported,
          liveHtml: status.power.connected
            ? `<span>${s.power.power ?? '--'} W</span><span>${s.power.cadence ?? '--'} rpm</span>${s.power.balanceRight != null ? `<span>R ${Math.round(s.power.balanceRight)}%</span>` : ''}`
            : status.power.reconnecting
              ? `<span style="color:#fde68a">Signal lost — attempting automatic reconnect…</span>`
              : 'Not paired',
        })}

        ${this._sensorCard({
          type: 'csc',
          icon: '🔄',
          title: 'Speed & Cadence Sensor',
          protocol: 'CSC Service (0x1816)',
          desc: 'Standalone wheel speed or crank cadence BLE sensors (Wahoo RPM, Garmin Speed/Cadence 2, Magene, etc.).',
          connected: status.csc.connected,
          reconnecting: status.csc.reconnecting,
          deviceName: status.csc.name,
          supported,
          liveHtml: status.csc.connected
            ? `<span>${s.csc.cadence ?? '--'} rpm</span><span>${(s.csc.speedKmh ?? 0).toFixed(1)} km/h</span>`
            : status.csc.reconnecting
              ? `<span style="color:#fde68a">Signal lost — attempting automatic reconnect…</span>`
              : 'Not paired',
        })}

        ${this._shifterCard(status.shifter, supported)}

        ${this._riserCard(status.riser, status.trainer, supported)}
      </div>

      <!-- BLE Diagnostic Log -->
      <div class="card" style="margin-top:16px">
        <div class="card-header" style="margin-bottom:8px">
          <div>
            <h3 class="card-title">BLE Connection & Packet Log</h3>
            <div class="card-sub">Live trace of GATT connection steps and incoming Bluetooth notifications.</div>
          </div>
          <button class="btn btn-ghost btn-sm" id="sv-btn-clear-log">Clear Log</button>
        </div>
        <pre id="sv-ble-log" class="mono" style="margin:0;padding:10px 12px;background:var(--bg-0);border:1px solid var(--border);border-radius:var(--radius-sm);font-size:11px;color:var(--text-1);max-height:170px;overflow-y:auto;white-space:pre-wrap">${
          devices.bleLogs.length ? esc(devices.bleLogs.join('\n')) : 'No BLE activity yet. Click a Pair button above to connect.'
        }</pre>
      </div>
    `;

    this.container.querySelector('#sv-chk-passive').addEventListener('change', async (e) => {
      await this.app.togglePassiveDualRecord(e.target.checked);
      this.render();
    });

    this.container.querySelector('#sv-btn-sim').addEventListener('click', () => {
      devices.toggleSimulator();
      this.render();
    });

    this.container.querySelector('#sv-btn-clear-log').addEventListener('click', () => {
      devices.bleLogs = [];
      this.updateLive();
    });

    this.container.querySelectorAll('[data-ble-connect]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const type = btn.dataset.bleConnect;
        btn.disabled = true;
        btn.textContent = 'Connecting…';
        try {
          await devices.connect(type);
        } catch (err) {
          devices.addLog(`[${type.toUpperCase()}] ERROR: ${err?.name || ''} ${err?.message || err}`);
          if (err?.name !== 'NotFoundError') {
            this.app.toast(`Pairing failed: ${err.message}`, 'error');
          }
        } finally {
          this.render();
        }
      });
    });

    this.container.querySelectorAll('[data-ble-disconnect]').forEach((btn) => {
      btn.addEventListener('click', () => {
        devices.disconnect(btn.dataset.bleDisconnect);
        this.render();
      });
    });

    this.container.querySelector('#sv-btn-riser-level')?.addEventListener('click', async () => {
      await devices.riser.level();
      this.updateLive();
      this.app.toast('Riser leveled to 0.0%.', 'info');
    });

    this.container.querySelector('#sv-btn-riser-test')?.addEventListener('click', async () => {
      const next = devices.riser.currentGradePct >= 4.5 ? 0 : 5;
      await devices.riser.setGrade(next);
      this.updateLive();
      this.app.toast(`Sent ${next > 0 ? '+5.0%' : '0.0%'} test grade to riser.`, 'info');
    });

    this.container.querySelector('#sv-btn-map-buttons')?.addEventListener('click', () => {
      this.app.openControllerMappingModal();
    });
  }

  /**
   * Lightweight in-place live readout update (called every second so buttons stay clickable)
   */
  updateLive() {
    const devices = this.app.devices;
    const status = devices.getStatus();
    const s = devices.sources;

    const setHtml = (id, html) => {
      const el = this.container.querySelector(`#${id}`);
      if (el) el.innerHTML = html;
    };

    if (status.simulatorRunning) {
      setHtml('sv-live-sim', `
        <span>Power: <strong>${s.sim.power ?? 0} W</strong></span>
        <span>HR: <strong>${s.sim.hr ?? '--'} bpm</strong></span>
        <span>Cadence: <strong>${s.sim.cadence ?? 0} rpm</strong></span>
        <span>Speed: <strong>${(s.sim.speedKmh ?? 0).toFixed(1)} km/h</strong></span>
      `);
    }

    if (status.trainer.connected) {
      setHtml('sv-live-trainer', `<span style="color:#86efac">${esc(status.trainer.name)}</span><span>${s.trainer.power ?? '--'} W</span><span>${s.trainer.cadence ?? '--'} rpm</span><span>${(s.trainer.speedKmh ?? 0).toFixed(1)} km/h</span>`);
    }

    if (status.hr.connected) {
      const pkts = s.hr.packetCount || 0;
      let hrBody = `<span style="color:#fde68a">Connected — 0 packets yet (waiting for strap...)</span>`;
      if (pkts > 0) {
        hrBody = s.hr.contactSupported && !s.hr.contactDetected
          ? `<span style="color:#fde68a">${s.hr.hr ?? 0} bpm • No skin contact (wet electrodes)</span>`
          : `<span><strong>${s.hr.hr ?? '--'} bpm</strong></span><span style="color:var(--text-2)">${pkts} pkts</span>`;
      }
      setHtml('sv-live-hr', `<span style="color:#86efac">${esc(status.hr.name)}</span>${hrBody}`);
    }

    if (status.power.connected) {
      setHtml('sv-live-power', `<span style="color:#86efac">${esc(status.power.name)}</span><span>${s.power.power ?? '--'} W</span><span>${s.power.cadence ?? '--'} rpm</span>`);
    }

    if (status.csc.connected) {
      setHtml('sv-live-csc', `<span style="color:#86efac">${esc(status.csc.name)}</span><span>${s.csc.cadence ?? '--'} rpm</span><span>${(s.csc.speedKmh ?? 0).toFixed(1)} km/h</span>`);
    }

    if (status.shifter.connected) {
      setHtml('sv-live-shifter', this._shifterLiveHtml(status.shifter));
    }

    if (status.riser.connected) {
      setHtml('sv-live-riser', this._riserLiveHtml(status.riser));
    }

    const logEl = this.container.querySelector('#sv-ble-log');
    if (logEl) {
      logEl.textContent = devices.bleLogs.length
        ? devices.bleLogs.join('\n')
        : 'No BLE activity yet. Click a Pair button above to connect.';
      logEl.scrollTop = logEl.scrollHeight;
    }
  }

  _riserLiveHtml(r) {
    if (!r.connected) return 'Optional direct-BLE pairing (not needed for KICKR CLIMB / Elite Rizer)';
    const sign = r.gradePct > 0 ? '+' : '';
    return `<span style="color:#86efac">${esc(r.name)}</span><span>Incline: <strong>${sign}${Number(r.gradePct || 0).toFixed(1)}%</strong></span>`;
  }

  _riserCard(r, trainer, supported) {
    const trainerRelayReady = trainer.connected && !trainer.passive;
    return `
      <div class="sensor-card ${r.connected ? 'connected' : ''}">
        <div class="sensor-card-head">
          <div>
            <div style="font-size:15px;font-weight:700">⛰️ Front-End Grade Riser</div>
            <div style="font-size:11px;color:var(--text-2);font-family:var(--font-mono)">KICKR CLIMB • Elite Rizer • FTMS (0x1826)</div>
          </div>
          <span class="badge" style="${r.connected ? 'background:rgba(34,197,94,0.2);color:#4ade80' : r.reconnecting ? 'background:rgba(234,179,8,0.2);color:#fde047' : trainerRelayReady ? 'background:rgba(56,189,248,0.16);color:var(--accent)' : ''}">
            ${r.connected ? 'Direct BLE Connected' : r.reconnecting ? 'Reconnecting…' : trainerRelayReady ? 'Auto via Trainer' : 'Optional'}
          </span>
        </div>
        <p style="margin:0;font-size:12px;color:var(--text-2)">
          <strong>Wahoo KICKR CLIMB &amp; Elite Rizer:</strong> Pair directly to your smart trainer — they automatically follow VeloForge's Sim &amp; Route grade. Pick <strong>Physical Cassette / Riser</strong> in the Route gearbox for pure hill tilt.
          <span style="display:block;margin-top:4px;font-size:11px;opacity:0.9">
            Have a standalone BLE riser (e.g. DIY Simcline / FTMS actuator)? Pair it directly below to follow true road gradient independent of virtual gears.
          </span>
        </p>
        <div class="sensor-live-box" id="sv-live-riser">
          ${r.reconnecting ? `<span style="color:#fde68a">Signal lost — attempting automatic reconnect…</span>` : this._riserLiveHtml(r)}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${r.connected ? `
            <button class="btn btn-ghost btn-sm" id="sv-btn-riser-test">↕ Test +5% / 0%</button>
            <button class="btn btn-ghost btn-sm" id="sv-btn-riser-level">Level (0%)</button>
            <button class="btn btn-danger btn-sm" data-ble-disconnect="riser">Disconnect</button>
          ` : r.reconnecting ? `
            <button class="btn btn-danger btn-sm" data-ble-disconnect="riser">Cancel Reconnect</button>
          ` : `
            <button class="btn btn-primary btn-sm" data-ble-connect="riser" ${!supported ? 'disabled' : ''}>Pair Standalone BLE Riser</button>
          `}
        </div>
      </div>
    `;
  }

  _shifterLiveHtml(sh) {
    if (sh.reconnecting && !sh.connected) return `<span style="color:#fde68a">Signal lost — attempting automatic reconnect…</span>`;
    if (!sh.connected) return 'Not paired';
    const names = [];
    if (sh.primaryConnected) names.push(esc(sh.name));
    if (sh.secondConnected) names.push(esc(sh.secondName));
    const bat = sh.batteryPct != null ? `<span>🔋 ${sh.batteryPct}%</span>` : '';
    const last = sh.lastButton
      ? `<span>Last: <strong>${esc(sh.lastButton)}</strong></span>`
      : `<span style="color:var(--text-2)">Press any button to test…</span>`;
    return `<span style="color:#86efac">${names.join(' + ')}</span>${bat}${last}`;
  }

  _shifterCard(sh, supported) {
    const podCount = (sh.primaryConnected ? 1 : 0) + (sh.secondConnected ? 1 : 0);
    return `
      <div class="sensor-card ${sh.connected ? 'connected' : ''}">
        <div class="sensor-card-head">
          <div>
            <div style="font-size:15px;font-weight:700">🎮 Zwift Click (v1 / v2)</div>
            <div style="font-size:11px;color:var(--text-2);font-family:var(--font-mono)">Zwift Controller (0xFC82 / RC1)</div>
          </div>
          <span class="badge" style="${sh.connected ? 'background:rgba(34,197,94,0.2);color:#4ade80' : sh.reconnecting ? 'background:rgba(234,179,8,0.2);color:#fde047' : ''}">
            ${sh.connected ? (podCount === 2 ? '2 Pods Connected' : 'Connected') : sh.reconnecting ? 'Reconnecting…' : 'Offline'}
          </span>
        </div>
        <p style="margin:0;font-size:12px;color:var(--text-2)">
          Shifts virtual gears &amp; chainrings in Route Sim, adjusts workout bias in ERG, and controls trainer resistance.
          <span style="display:block;margin-top:4px;font-size:11px;opacity:0.9">
            Click v2 tip: the Left (Arrows) pod automatically bridges the Right (Letters) pod. Pairing 1 or 2 pods both work cleanly with duplicate-press filtering.
          </span>
        </p>
        <div class="sensor-live-box" id="sv-live-shifter">
          ${this._shifterLiveHtml(sh)}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${sh.connected ? `
            ${podCount < 2 ? `<button class="btn btn-ghost btn-sm" data-ble-connect="${sh.primaryConnected ? 'shifter2' : 'shifter'}" ${!supported ? 'disabled' : ''}>+ Pair 2nd Pod</button>` : ''}
            <button class="btn btn-ghost btn-sm" id="sv-btn-map-buttons">🎛️ Map Buttons</button>
            <button class="btn btn-danger btn-sm" data-ble-disconnect="shifter">Disconnect${podCount === 2 ? ' Both' : ''}</button>
          ` : sh.reconnecting ? `
            <button class="btn btn-ghost btn-sm" id="sv-btn-map-buttons">🎛️ Map Buttons</button>
            <button class="btn btn-danger btn-sm" data-ble-disconnect="shifter">Cancel Reconnect</button>
          ` : `
            <button class="btn btn-primary btn-sm" data-ble-connect="shifter" ${!supported ? 'disabled' : ''}>Pair Zwift Click</button>
            <button class="btn btn-ghost btn-sm" id="sv-btn-map-buttons">🎛️ Map Buttons</button>
          `}
        </div>
      </div>
    `;
  }

  _sensorCard({ type, icon, title, protocol, desc, connected, reconnecting = false, statusText, deviceName, supported, liveHtml }) {
    return `
      <div class="sensor-card ${connected ? 'connected' : ''}">
        <div class="sensor-card-head">
          <div>
            <div style="font-size:15px;font-weight:700">${icon} ${title}</div>
            <div style="font-size:11px;color:var(--text-2);font-family:var(--font-mono)">${protocol}</div>
          </div>
          <span class="badge" style="${connected ? 'background:rgba(34,197,94,0.2);color:#4ade80' : reconnecting ? 'background:rgba(234,179,8,0.2);color:#fde047' : ''}">
            ${statusText || (connected ? 'Connected' : reconnecting ? 'Reconnecting…' : 'Offline')}
          </span>
        </div>
        <p style="margin:0;font-size:12px;color:var(--text-2)">${desc}</p>
        <div class="sensor-live-box" id="sv-live-${type}">
          ${connected ? `<span style="color:#86efac">${esc(deviceName)}</span>` : ''}
          ${liveHtml}
        </div>
        <div>
          ${connected
            ? `<button class="btn btn-danger btn-sm" data-ble-disconnect="${type}">Disconnect</button>`
            : reconnecting
              ? `<button class="btn btn-danger btn-sm" data-ble-disconnect="${type}">Cancel Reconnect</button>`
              : `<button class="btn btn-primary btn-sm" data-ble-connect="${type}" ${!supported ? 'disabled' : ''}>Pair ${title.split(' ')[0]}</button>`
          }
        </div>
      </div>
    `;
  }
}

function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
