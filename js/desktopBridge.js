// ============================================================================
// VeloForge Desktop (Electron) Bridge
// - Relays Strava & Intervals.icu OAuth callbacks from system browser to 127.0.0.1
// - Bridges Web Bluetooth navigator.bluetooth.requestDevice() to an in-app modal
// ============================================================================

function escHtml(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

/**
 * When VeloForge Desktop initiates Strava or Intervals.icu OAuth in the user's real browser,
 * the provider redirects back to https://veloforge.xyz/?state=vfdesk_<provider>_<port>_<nonce>&code=...
 * This relays the authorization code back to the local desktop listener on 127.0.0.1.
 */
export async function handleDesktopOAuthRelay(app) {
  if (window.veloforgeDesktop?.isDesktop) return false;
  const params = new URLSearchParams(window.location.search);
  const state = params.get('state') || '';
  const match = state.match(/^vfdesk_(strava|intervals)_(\d{4,5})_([a-f0-9]{16,128})$/i);
  if (!match) return false;

  const provider = match[1].toLowerCase();
  const providerLabel = provider === 'intervals' ? 'Intervals.icu' : 'Strava';
  const port = Number(match[2]);
  const nonce = match[3];

  if (!Number.isInteger(port) || port < 1024 || port > 65535) return false;

  const code = params.get('code') || '';
  const error = params.get('error_description') || params.get('error') || '';

  // Clean OAuth params out of the browser URL right away
  try {
    const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
    window.history.replaceState({}, document.title, cleanUrl);
  } catch {}

  const callbackUrl = `http://127.0.0.1:${port}/callback`;
  const payload = { state: nonce, code, error };

  let sentViaFetch = false;
  try {
    const res = await fetch(callbackUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    sentViaFetch = true;
  } catch {
    // Fallback for browsers/extensions that restrict localhost fetch from HTTPS
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = callbackUrl;
    form.style.display = 'none';
    for (const [k, v] of Object.entries(payload)) {
      if (!v) continue;
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = k;
      input.value = String(v);
      form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
    return true;
  }

  if (sentViaFetch) {
    const ok = Boolean(code && !error);
    app.openModal({
      title: ok ? `✅ ${providerLabel} Connected` : `${providerLabel} Sign-In Not Completed`,
      bodyHtml: `
        <p style="margin:0;font-size:14px;color:var(--text-1);line-height:1.55">
          ${ok
            ? `Your ${providerLabel} authorization has been sent back to <strong>VeloForge Desktop</strong>. You can close this browser tab.`
            : `Authorization was not completed (${String(error).replace(/[&<>"']/g, '')}). Return to VeloForge Desktop to try again.`}
        </p>
      `,
      footerButtons: [
        { label: 'Close Tab', className: 'btn btn-primary', onClick: () => window.close() },
      ],
    });
    if (ok) {
      setTimeout(() => window.close(), 1200);
    }
  }

  return true;
}

/**
 * Initialize Electron desktop enhancements (CSS flag & in-app BLE device picker bridge).
 */
export function initDesktopBridge(app) {
  const desktop = window.veloforgeDesktop;
  if (!desktop?.isDesktop) return;

  document.documentElement.classList.add('desktop-app');

  // Bridge Chromium Web Bluetooth requestDevice() to an in-app sensor picker modal
  if (navigator.bluetooth && typeof navigator.bluetooth.requestDevice === 'function') {
    const origRequestDevice = navigator.bluetooth.requestDevice.bind(navigator.bluetooth);

    navigator.bluetooth.requestDevice = (options) => {
      desktop.notifyBluetoothScanStart?.();

      let settled = false;
      let choosing = false;
      let unsubscribe = null;
      let rejectCancel = null;

      const cancelPromise = new Promise((_resolve, reject) => {
        rejectCancel = reject;
      });

      const cleanup = (closeUi = true) => {
        if (unsubscribe) {
          try { unsubscribe(); } catch {}
          unsubscribe = null;
        }
        if (closeUi && !document.getElementById('modal-backdrop')?.classList.contains('hidden')) {
          app._onModalClose = null;
          app.closeModal();
        }
      };

      const cancelScan = () => {
        if (settled) return;
        settled = true;
        desktop.cancelBluetoothScan?.();
        cleanup(false);
        if (rejectCancel) {
          rejectCancel(new DOMException('User cancelled the Bluetooth device chooser.', 'NotFoundError'));
        }
      };

      const renderDevices = (devices = []) => {
        const listEl = document.getElementById('vf-bt-device-list');
        const statusEl = document.getElementById('vf-bt-status-text');
        if (!listEl) return;

        if (choosing) return;

        if (!devices.length) {
          if (statusEl) statusEl.textContent = 'Scanning for nearby Bluetooth sensors…';
          listEl.innerHTML = `
            <div class="bt-device-empty">
              No matching sensors found yet.<br />
              Spin your trainer pedals, wet your HR strap, or tap your Zwift Click button to wake it up.
            </div>
          `;
          return;
        }

        if (statusEl) {
          statusEl.textContent = `Found ${devices.length} Bluetooth ${devices.length === 1 ? 'device' : 'devices'} — click one to connect:`;
        }

        listEl.innerHTML = devices.map((d) => `
          <button type="button" class="bt-device-row" data-bt-id="${escHtml(d.deviceId)}">
            <div>
              <div class="bt-device-name">${escHtml(d.deviceName || 'Unnamed BLE Sensor')}</div>
              <div class="bt-device-id">${escHtml(d.deviceId)}</div>
            </div>
            <span class="bt-device-cta">Connect →</span>
          </button>
        `).join('');

        listEl.querySelectorAll('[data-bt-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (settled || choosing) return;
            choosing = true;
            const id = btn.getAttribute('data-bt-id') || '';
            if (statusEl) statusEl.textContent = 'Connecting to selected sensor…';
            listEl.querySelectorAll('button').forEach((b) => { b.disabled = true; });
            desktop.selectBluetoothDevice?.(id);
          });
        });
      };

      app.openModal({
        title: '📡 Connect Bluetooth Sensor',
        bodyHtml: `
          <div class="bt-picker-status">
            <span class="bt-spinner" aria-hidden="true"></span>
            <span id="vf-bt-status-text">Scanning for nearby Bluetooth sensors…</span>
          </div>
          <div class="bt-device-list" id="vf-bt-device-list">
            <div class="bt-device-empty">
              Searching for compatible BLE devices…<br />
              Make sure Bluetooth is turned on in Windows and your sensor is awake.
            </div>
          </div>
        `,
        footerButtons: [
          { label: 'Cancel', className: 'btn btn-ghost', onClick: () => app.closeModal() },
        ],
        onClose: () => cancelScan(),
      });

      unsubscribe = desktop.onBluetoothDevices?.((devices) => renderDevices(devices)) || null;

      const nativePromise = origRequestDevice(options);
      nativePromise.catch(() => {});

      return Promise.race([nativePromise, cancelPromise]).finally(() => {
        settled = true;
        cleanup(true);
      });
    };
  }
}
