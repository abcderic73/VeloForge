// ============================================================================
// VeloForge Desktop (Electron Main Process)
// Thin Chromium shell around https://veloforge.xyz with:
//   - Native Web Bluetooth device picker bridge + Windows BLE pairing handler
//   - System-browser Google Sign-In via RFC 8252 127.0.0.1 loopback server
//   - Seamless Strava & Intervals.icu OAuth inside the app window
//   - Clean offline fallback & window geometry persistence
// ============================================================================

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const {
  app,
  BrowserWindow,
  Menu,
  ipcMain,
  session,
  shell,
  powerSaveBlocker,
  screen,
  dialog,
} = require('electron');

const DEFAULT_APP_URL = 'https://veloforge.xyz';
const IS_LOCAL_DEV = process.argv.includes('--local');
const APP_URL = (
  process.env.VELOFORGE_URL ||
  (IS_LOCAL_DEV ? 'http://localhost:8080' : DEFAULT_APP_URL)
).replace(/\/+$/, '');
const APP_ORIGIN = new URL(APP_URL).origin;

const ALLOWED_IN_APP_HOSTS = new Set([
  new URL(APP_URL).hostname,
  'veloforge.xyz',
  'www.veloforge.xyz',
  'www.strava.com',
  'strava.com',
  'intervals.icu',
  'www.intervals.icu',
]);

function isAllowedInAppHost(hostname = '') {
  const h = String(hostname || '').toLowerCase();
  if (ALLOWED_IN_APP_HOSTS.has(h)) return true;
  if (h.endsWith('.veloforge.xyz')) return true;
  if (h.endsWith('.strava.com')) return true;
  if (h.endsWith('.intervals.icu')) return true;
  return false;
}

let mainWindow = null;
let btSelectCallback = null;
let btCancelPending = false;
let activeAuthFlow = null; // { server, timeout, reject }
let activeOAuthFlow = null; // { server, timeout, reject }
let wakeBlockerId = null;

// ---- Single-instance lock (prevents duplicate windows & BLE conflicts) ----
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

// ---- Window state persistence ----
function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function isBoundsVisibleOnAnyDisplay(bounds) {
  if (typeof bounds.x !== 'number' || typeof bounds.y !== 'number') return false;
  try {
    const displays = screen.getAllDisplays();
    return displays.some((d) => {
      const wa = d.workArea;
      const overlapX = Math.min(bounds.x + bounds.width, wa.x + wa.width) - Math.max(bounds.x, wa.x);
      const overlapY = Math.min(bounds.y + bounds.height, wa.y + wa.height) - Math.max(bounds.y, wa.y);
      const titlebarVisible = bounds.y >= wa.y - 20 && bounds.y <= wa.y + wa.height - 60;
      return overlapX >= 120 && overlapY >= 80 && titlebarVisible;
    });
  } catch {
    return false;
  }
}

function loadWindowState() {
  const defaults = { width: 1360, height: 860, maximized: false };
  try {
    const raw = fs.readFileSync(getWindowStatePath(), 'utf8');
    const parsed = JSON.parse(raw);
    let width = Math.max(960, Number(parsed.width) || defaults.width);
    let height = Math.max(640, Number(parsed.height) || defaults.height);
    let x = typeof parsed.x === 'number' ? parsed.x : undefined;
    let y = typeof parsed.y === 'number' ? parsed.y : undefined;
    const maximized = Boolean(parsed.maximized);

    // Prevent reopening off-screen when an external monitor was unplugged
    if (x !== undefined && y !== undefined && !isBoundsVisibleOnAnyDisplay({ x, y, width, height })) {
      x = undefined;
      y = undefined;
      try {
        const primary = screen.getPrimaryDisplay().workAreaSize;
        width = Math.min(width, Math.max(960, primary.width));
        height = Math.min(height, Math.max(640, primary.height));
      } catch {}
    }

    return { width, height, x, y, maximized };
  } catch {
    return defaults;
  }
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    fs.writeFileSync(
      getWindowStatePath(),
      JSON.stringify({ ...bounds, maximized }),
      'utf8'
    );
  } catch {
    // Ignore disk write failures
  }
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ---- Safe external URL helper ----
function openExternalSafe(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      shell.openExternal(url);
    }
  } catch {
    // Ignore invalid URLs
  }
}

// ---- Allowed CORS origin check for loopback auth callback ----
function isAllowedAuthOrigin(origin) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (u.origin === APP_ORIGIN) return true;
    if (u.hostname === 'veloforge.xyz' || u.hostname === 'www.veloforge.xyz') {
      return u.protocol === 'https:';
    }
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') {
      return u.protocol === 'http:';
    }
    return false;
  } catch {
    return false;
  }
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// ---- Loopback Google Sign-In flow (opens real system browser) ----
function cancelActiveAuthFlow(reason = 'Google sign-in was cancelled.') {
  if (!activeAuthFlow) return;
  const flow = activeAuthFlow;
  activeAuthFlow = null;
  clearTimeout(flow.timeout);
  try {
    flow.server.close();
  } catch {}
  flow.reject(new Error(reason));
}

function startSystemBrowserGoogleSignIn() {
  // Replace any stale auth attempt cleanly
  if (activeAuthFlow) {
    cancelActiveAuthFlow('Replaced by a newer Google sign-in attempt.');
  }

  return new Promise((resolve, reject) => {
    const state = crypto.randomBytes(32).toString('hex');
    let settled = false;

    const finish = (err, payload) => {
      if (settled) return;
      settled = true;
      if (activeAuthFlow && activeAuthFlow.server === server) {
        clearTimeout(activeAuthFlow.timeout);
        activeAuthFlow = null;
      }
      try {
        server.close();
      } catch {}
      focusMainWindow();
      if (err) reject(err);
      else resolve(payload);
    };

    const server = http.createServer((req, res) => {
      const origin = req.headers.origin || '';
      const allowedOrigin = isAllowedAuthOrigin(origin) ? origin : APP_ORIGIN;

      const setCors = () => {
        res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
        res.setHeader('Vary', 'Origin');
      };

      const reqPath = (req.url || '/').split('?')[0];

      if (req.method === 'OPTIONS' && reqPath === '/callback') {
        setCors();
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method !== 'POST' || reqPath !== '/callback') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }

      setCors();

      let rawBody = '';
      let tooLarge = false;
      req.on('data', (chunk) => {
        rawBody += chunk.toString('utf8');
        if (rawBody.length > 65536) {
          tooLarge = true;
          req.destroy();
        }
      });

      req.on('end', () => {
        if (tooLarge) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
          return;
        }

        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        const isJson = contentType.includes('application/json');
        let data = {};

        try {
          if (isJson) {
            data = JSON.parse(rawBody || '{}');
          } else {
            const params = new URLSearchParams(rawBody);
            data = {
              state: params.get('state') || '',
              idToken: params.get('idToken') || '',
              accessToken: params.get('accessToken') || '',
              error: params.get('error') || '',
            };
          }
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid request body' }));
          return;
        }

        if (!safeEqual(data.state, state)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid state parameter' }));
          return;
        }

        if (data.error) {
          if (isJson) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } else {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(renderCallbackHtml(false, data.error));
          }
          finish(new Error(String(data.error)));
          return;
        }

        const idToken = data.idToken ? String(data.idToken) : '';
        const accessToken = data.accessToken ? String(data.accessToken) : '';

        if (!idToken && !accessToken) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Missing Google OAuth token' }));
          return;
        }

        if (isJson) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } else {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderCallbackHtml(true));
        }

        finish(null, { idToken: idToken || null, accessToken: accessToken || null });
      });
    });

    server.on('error', (err) => {
      finish(new Error(`Could not start local sign-in listener: ${err.message}`));
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      if (!port) {
        finish(new Error('Could not bind local sign-in port.'));
        return;
      }

      const timeout = setTimeout(() => {
        finish(new Error('Google sign-in timed out — please try again.'));
      }, 5 * 60 * 1000);

      activeAuthFlow = { server, timeout, reject: (err) => finish(err) };

      const authUrl = `${APP_URL}/desktop-auth.html?port=${encodeURIComponent(port)}&state=${encodeURIComponent(state)}`;
      shell.openExternal(authUrl);
    });
  });
}

function cancelActiveOAuthFlow(reason = 'Authorization was cancelled.') {
  if (!activeOAuthFlow) return;
  const flow = activeOAuthFlow;
  activeOAuthFlow = null;
  clearTimeout(flow.timeout);
  try {
    flow.server.close();
  } catch {}
  flow.reject(new Error(reason));
}

function isAllowedExternalOAuthUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return (
      (h === 'www.strava.com' && u.pathname.startsWith('/oauth/authorize')) ||
      (h === 'intervals.icu' && u.pathname.startsWith('/oauth/authorize'))
    );
  } catch {
    return false;
  }
}

// ---- Loopback external OAuth flow for Strava & Intervals.icu ----
// Runs in the user's real browser so "Sign in with Google", Apple, passkeys,
// and existing browser sessions work cleanly, then hands the OAuth code back.
function startSystemBrowserExternalOAuth({ provider, authorizeUrlTemplate } = {}) {
  const safeProvider = provider === 'intervals' ? 'intervals' : 'strava';
  const providerLabel = safeProvider === 'intervals' ? 'Intervals.icu' : 'Strava';

  if (typeof authorizeUrlTemplate !== 'string' || !isAllowedExternalOAuthUrl(authorizeUrlTemplate)) {
    return Promise.reject(new Error('Unsupported OAuth authorization URL.'));
  }

  if (activeOAuthFlow) {
    cancelActiveOAuthFlow(`Replaced by a newer ${providerLabel} sign-in attempt.`);
  }

  return new Promise((resolve, reject) => {
    const nonce = crypto.randomBytes(24).toString('hex');
    let settled = false;

    const finish = (err, payload) => {
      if (settled) return;
      settled = true;
      if (activeOAuthFlow && activeOAuthFlow.server === server) {
        clearTimeout(activeOAuthFlow.timeout);
        activeOAuthFlow = null;
      }
      try {
        server.close();
      } catch {}
      focusMainWindow();
      if (err) reject(err);
      else resolve(payload);
    };

    const server = http.createServer((req, res) => {
      const origin = req.headers.origin || '';
      const allowedOrigin = isAllowedAuthOrigin(origin) ? origin : APP_ORIGIN;

      const setCors = () => {
        res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
        res.setHeader('Vary', 'Origin');
      };

      const reqPath = (req.url || '/').split('?')[0];

      if (req.method === 'OPTIONS' && reqPath === '/callback') {
        setCors();
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method !== 'POST' || reqPath !== '/callback') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }

      setCors();

      let rawBody = '';
      let tooLarge = false;
      req.on('data', (chunk) => {
        rawBody += chunk.toString('utf8');
        if (rawBody.length > 65536) {
          tooLarge = true;
          req.destroy();
        }
      });

      req.on('end', () => {
        if (tooLarge) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
          return;
        }

        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        const isJson = contentType.includes('application/json');
        let data = {};

        try {
          if (isJson) {
            data = JSON.parse(rawBody || '{}');
          } else {
            const params = new URLSearchParams(rawBody);
            data = {
              state: params.get('state') || '',
              code: params.get('code') || '',
              error: params.get('error') || '',
            };
          }
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid request body' }));
          return;
        }

        if (!safeEqual(data.state, nonce)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid state parameter' }));
          return;
        }

        if (data.error) {
          if (isJson) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } else {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(renderCallbackHtml(false, data.error));
          }
          finish(null, { error: String(data.error) });
          return;
        }

        const code = data.code ? String(data.code) : '';
        if (!code) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Missing OAuth authorization code' }));
          return;
        }

        if (isJson) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } else {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderCallbackHtml(true));
        }

        finish(null, { code });
      });
    });

    server.on('error', (err) => {
      finish(new Error(`Could not start local ${providerLabel} sign-in listener: ${err.message}`));
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      if (!port) {
        finish(new Error(`Could not bind local port for ${providerLabel} sign-in.`));
        return;
      }

      const timeout = setTimeout(() => {
        finish(new Error(`${providerLabel} sign-in timed out — please try again.`));
      }, 5 * 60 * 1000);

      activeOAuthFlow = { server, timeout, reject: (err) => finish(err) };

      const state = `vfdesk_${safeProvider}_${port}_${nonce}`;
      const finalUrl = authorizeUrlTemplate.replace('__VF_STATE__', encodeURIComponent(state));
      shell.openExternal(finalUrl);
    });
  });
}

function renderCallbackHtml(success, errMsg = '') {
  const safeErr = String(errMsg || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>VeloForge Desktop Sign-In</title>
  <style>
    body { margin:0; min-height:100vh; display:grid; place-items:center; background:#090d14; color:#f8fafc; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; }
    .card { max-width:420px; padding:28px; border-radius:16px; background:#0f1623; border:1px solid rgba(148,163,184,0.2); text-align:center; }
    h1 { margin:0 0 8px; font-size:20px; }
    p { margin:0; color:#cbd5e1; font-size:14px; line-height:1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${success ? '✅ Signed in to VeloForge' : '⚠️ Sign-In Not Completed'}</h1>
    <p>${success ? 'You can close this browser tab and return to VeloForge Desktop.' : safeErr || 'Please return to VeloForge Desktop and try again.'}</p>
  </div>
  ${success ? '<script>setTimeout(() => window.close(), 1200);</script>' : ''}
</body>
</html>`;
}

// ---- Create main application window ----
function createMainWindow() {
  const state = loadWindowState();

  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 960,
    minHeight: 640,
    title: 'VeloForge — Cycling Trainer Studio',
    backgroundColor: '#090d14',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  if (state.maximized) {
    mainWindow.maximize();
  }

  // Remove default Electron/browser menu bar cleanly
  Menu.setApplicationMenu(null);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('close', () => {
    saveWindowState(mainWindow);
    cancelActiveAuthFlow('Window closed.');
    cancelActiveOAuthFlow('Window closed.');
    if (btSelectCallback) {
      try { btSelectCallback(''); } catch {}
      btSelectCallback = null;
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Allow VeloForge's floating Mini-HUD as a native always-on-top window;
  // open all other target="_blank" / window.open links in the user's real browser.
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === 'veloforge_minihud') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 460,
          height: 162,
          minWidth: 340,
          minHeight: 132,
          alwaysOnTop: true,
          autoHideMenuBar: true,
          resizable: true,
          title: 'VeloForge Mini-HUD',
          backgroundColor: '#090d14',
          icon: path.join(__dirname, 'assets', 'icon.png'),
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    openExternalSafe(url);
    return { action: 'deny' };
  });

  // Keep VeloForge + Strava/Intervals OAuth in-window; open everything else externally
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'file:') return; // offline.html
      if (isAllowedInAppHost(parsed.hostname)) return;
      event.preventDefault();
      openExternalSafe(url);
    } catch {
      // Ignore malformed URLs
    }
  });

  // Handle offline first-launch gracefully
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _errorDesc, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    if (errorCode === -3) return; // ERR_ABORTED (normal redirect / reload)
    if (validatedURL && validatedURL.startsWith('file:')) return;
    mainWindow.loadFile(path.join(__dirname, 'offline.html'));
  });

  // Confirm before closing or reloading when an active ride triggers beforeunload
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['Stay on Ride', 'Leave / Reload Anyway'],
      defaultId: 0,
      cancelId: 0,
      title: 'Ride in Progress',
      message: 'You currently have an active ride recording.',
      detail: 'Your progress is autosaved locally, or stay on this screen to keep riding without interruption.',
    });
    if (choice === 1) {
      event.preventDefault();
    }
  });

  // Helpful keyboard shortcuts (F11 fullscreen, F12 DevTools, Ctrl+R reload)
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      event.preventDefault();
      mainWindow.webContents.toggleDevTools();
    } else if (input.key === 'F11') {
      event.preventDefault();
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
    } else if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) {
      event.preventDefault();
      mainWindow.webContents.reload();
    }
  });

  // ---- Web Bluetooth device picker bridge ----
  mainWindow.webContents.on('select-bluetooth-device', (event, deviceList, callback) => {
    event.preventDefault();

    if (btCancelPending) {
      btCancelPending = false;
      btSelectCallback = null;
      callback('');
      return;
    }

    btSelectCallback = callback;

    const sanitized = (deviceList || []).map((d) => ({
      deviceId: String(d.deviceId || ''),
      deviceName: String(d.deviceName || '').trim() || 'Unnamed BLE Sensor',
    }));

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vf-bt-devices', sanitized);
    }
  });

  mainWindow.loadURL(APP_URL);
}

// ---- App lifecycle & IPC ----
if (gotLock) {
app.whenReady().then(() => {
  // Handle Windows BLE pairing confirmations so trainers/shifters don't stall
  session.defaultSession.setBluetoothPairingHandler((details, callback) => {
    if (details.pairingKind === 'confirm' || details.pairingKind === 'confirmPin') {
      callback({ confirmed: true });
    } else {
      callback({ confirmed: false });
    }
  });

  // Allow Bluetooth & media permissions for VeloForge origin
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (permission === 'bluetooth' || permission === 'clipboard-sanitized-write') {
      return isAllowedAuthOrigin(requestingOrigin);
    }
    return true;
  });

  // IPC: Bluetooth picker
  ipcMain.on('vf-bt-start', () => {
    btCancelPending = false;
  });

  ipcMain.on('vf-bt-select', (_event, deviceId) => {
    btCancelPending = false;
    if (btSelectCallback) {
      const cb = btSelectCallback;
      btSelectCallback = null;
      cb(String(deviceId || ''));
    }
  });

  ipcMain.on('vf-bt-cancel', () => {
    if (btSelectCallback) {
      const cb = btSelectCallback;
      btSelectCallback = null;
      btCancelPending = false;
      cb('');
    } else {
      btCancelPending = true;
    }
  });

  // IPC: System-browser Google Sign-In
  ipcMain.handle('vf-google-signin', async () => {
    return startSystemBrowserGoogleSignIn();
  });

  ipcMain.on('vf-google-signin-cancel', () => {
    cancelActiveAuthFlow('Google sign-in cancelled.');
  });

  // IPC: System-browser Strava & Intervals.icu OAuth
  ipcMain.handle('vf-external-oauth', async (_event, opts) => {
    return startSystemBrowserExternalOAuth(opts);
  });

  ipcMain.on('vf-external-oauth-cancel', () => {
    cancelActiveOAuthFlow('Authorization cancelled.');
  });

  // IPC: Expose packaged app version safely to sandboxed preload
  ipcMain.on('vf-get-app-version', (event) => {
    event.returnValue = app.getVersion();
  });

  // IPC: Offline retry & external links
  ipcMain.on('vf-retry-load', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadURL(APP_URL);
    }
  });

  ipcMain.on('vf-open-external', (_event, url) => {
    openExternalSafe(url);
  });

  // IPC: Optional native display wake lock helper
  ipcMain.on('vf-set-wakelock', (_event, enabled) => {
    if (enabled) {
      if (wakeBlockerId == null || !powerSaveBlocker.isStarted(wakeBlockerId)) {
        wakeBlockerId = powerSaveBlocker.start('prevent-display-sleep');
      }
    } else if (wakeBlockerId != null && powerSaveBlocker.isStarted(wakeBlockerId)) {
      powerSaveBlocker.stop(wakeBlockerId);
      wakeBlockerId = null;
    }
  });

  createMainWindow();
});

app.on('before-quit', () => {
  cancelActiveAuthFlow('Application exiting.');
  cancelActiveOAuthFlow('Application exiting.');
  if (wakeBlockerId != null && powerSaveBlocker.isStarted(wakeBlockerId)) {
    powerSaveBlocker.stop(wakeBlockerId);
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
}
