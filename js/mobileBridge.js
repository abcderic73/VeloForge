// ============================================================================
// VeloForge Native Mobile Bridge (Capacitor — Android & iOS)
// - Exposes window.veloforgeMobile when running inside the Capacitor native shell
// - Installs native BLE shim (navigator.bluetooth) via @capacitor-community/bluetooth-le
// - Bridges Google Sign-In, Strava, and Intervals.icu OAuth via Chrome Custom Tab
//   (@capacitor/browser) + veloforge://oauth-callback deep link (@capacitor/app)
// - Bridges native Wake Lock (@capacitor-community/keep-awake), native StatusBar /
//   SplashScreen, hardware Back button, and native .FIT/.TCX/.ZWO/.JSON file sharing
// ============================================================================

import { createNativeBluetoothShim } from './ble/nativeBleBridge.js';

const CANONICAL_WEB_ORIGIN = 'https://veloforge.xyz';

function randomNonceHex(byteLen = 16) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const str = String(reader.result || '');
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read file data.'));
    reader.readAsDataURL(blob);
  });
}

function parseCallbackUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'veloforge:' || (parsed.hostname !== 'oauth-callback' && parsed.pathname !== '//oauth-callback')) {
      return null;
    }
    const merged = new URLSearchParams();
    for (const [k, v] of parsed.searchParams.entries()) merged.set(k, v);
    if (parsed.hash && parsed.hash.length > 1) {
      const hashParams = new URLSearchParams(parsed.hash.slice(1));
      for (const [k, v] of hashParams.entries()) merged.set(k, v);
    }
    return merged;
  } catch {
    return null;
  }
}

export function isNativeCapacitor() {
  const cap = window.VeloForgeCap?.Capacitor || window.Capacitor;
  return Boolean(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
}

/**
 * Initialize Capacitor native shell integrations. Safe no-op on web & Windows Electron.
 */
export function initMobileBridge(app) {
  if (!isNativeCapacitor()) return null;

  const cap = window.VeloForgeCap || {};
  const Capacitor = cap.Capacitor || window.Capacitor;
  const platform = typeof Capacitor.getPlatform === 'function' ? Capacitor.getPlatform() : 'android';

  const {
    BleClient,
    Browser,
    App: CapApp,
    Filesystem,
    Directory,
    Share,
    SplashScreen,
    StatusBar,
    Style,
    KeepAwake,
    FirebaseAuthentication,
  } = cap;

  document.documentElement.classList.add('native-mobile-app', `native-${platform}`);

  // Pending OAuth callback promises keyed by nonce state
  const pendingOAuth = new Map();

  if (CapApp?.addListener) {
    // 1. Handle veloforge://oauth-callback?...#... deep links returning from Chrome Custom Tab
    CapApp.addListener('appUrlOpen', async ({ url }) => {
      const params = parseCallbackUrl(url);
      if (!params) return;

      const state = params.get('state') || '';
      const waiter = pendingOAuth.get(state);
      if (!waiter) return;
      pendingOAuth.delete(state);

      try {
        await Browser?.close?.();
      } catch {}

      waiter.resolve({
        provider: params.get('provider') || waiter.provider,
        state,
        code: params.get('code') || '',
        idToken: params.get('idToken') || '',
        accessToken: params.get('accessToken') || '',
        error: params.get('error') || '',
      });
    });

    // 2. Native Android hardware/gesture Back button handler
    CapApp.addListener('backButton', () => {
      const modalBackdrop = document.getElementById('modal-backdrop');
      if (modalBackdrop && !modalBackdrop.classList.contains('hidden')) {
        app.closeModal();
        return;
      }
      if (app.cockpitMenuOpen) {
        app.closeCockpitMenu();
        return;
      }
      if (app.currentView && app.currentView !== 'home') {
        app.navigate('home', { fromPopState: true });
        return;
      }
      if (app.ride?.active) {
        app.toast('Active ride in progress — pause or finish your ride before exiting.', 'info');
        return;
      }
      CapApp.minimizeApp?.().catch?.(() => CapApp.exitApp?.());
    });
  }

  // If the user dismisses Chrome Custom Tab manually without finishing OAuth, unblock pending flow
  if (Browser?.addListener) {
    Browser.addListener('browserFinished', () => {
      // Give appUrlOpen 600ms to deliver a successful deep-link callback before treating as cancelled
      setTimeout(() => {
        for (const [state, waiter] of pendingOAuth.entries()) {
          pendingOAuth.delete(state);
          waiter.resolve({ provider: waiter.provider, state, error: 'access_denied' });
        }
      }, 600);
    });
  }

  async function awaitBrowserOAuth(provider, targetUrl, nonce) {
    if (!Browser?.open) {
      throw new Error('Native browser plugin is unavailable.');
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pendingOAuth.has(nonce)) {
          pendingOAuth.delete(nonce);
          resolve({ provider, state: nonce, error: 'Sign-in timed out. Please try again.' });
        }
      }, 5 * 60 * 1000);

      pendingOAuth.set(nonce, {
        provider,
        resolve: (payload) => {
          clearTimeout(timer);
          resolve(payload);
        },
      });

      Browser.open({
        url: targetUrl,
        presentationStyle: 'popover',
        toolbarColor: '#0b0f17',
      }).catch((err) => {
        clearTimeout(timer);
        pendingOAuth.delete(nonce);
        reject(err);
      });
    });
  }

  async function signInWithGoogle() {
    // Prefer 1-tap native Android/iOS Google Sign-In via @capacitor-firebase/authentication
    if (FirebaseAuthentication?.signInWithGoogle) {
      const result = await FirebaseAuthentication.signInWithGoogle();
      const idToken = result?.credential?.idToken || result?.idToken || '';
      const accessToken = result?.credential?.accessToken || result?.accessToken || '';
      if (!idToken && !accessToken) {
        throw new Error('Google sign-in did not return an ID token. Please try again.');
      }
      return { idToken, accessToken };
    }

    const nonce = randomNonceHex(16);
    const authUrl = `${CANONICAL_WEB_ORIGIN}/desktop-auth.html?mode=mobile&state=${encodeURIComponent(nonce)}`;
    const res = await awaitBrowserOAuth('google', authUrl, nonce);
    if (res?.error) {
      if (res.error === 'access_denied') {
        throw new Error('Google sign-in was cancelled.');
      }
      throw new Error(res.error);
    }
    return {
      idToken: res?.idToken || '',
      accessToken: res?.accessToken || '',
    };
  }

  async function signOutNativeGoogle() {
    if (FirebaseAuthentication?.signOut) {
      try {
        await FirebaseAuthentication.signOut();
      } catch {}
    }
  }

  async function startExternalOAuth({ provider, authorizeUrlTemplate }) {
    const safeProvider = provider === 'intervals' ? 'intervals' : 'strava';
    const nonce = randomNonceHex(16);
    const compositeState = `vfmobile_${safeProvider}_${nonce}`;
    const targetUrl = String(authorizeUrlTemplate || '').replace('__VF_STATE__', encodeURIComponent(compositeState));
    return awaitBrowserOAuth(safeProvider, targetUrl, nonce);
  }

  async function setWakeLock(enabled) {
    if (!KeepAwake) return false;
    try {
      if (enabled) await KeepAwake.keepAwake();
      else await KeepAwake.allowSleep();
      return true;
    } catch {
      return false;
    }
  }

  async function syncStatusBarTheme(theme = 'dark') {
    if (!StatusBar) return;
    try {
      const isLight = theme === 'light';
      if (StatusBar.setOverlaysWebView) {
        await StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
      }
      await StatusBar.setStyle({ style: isLight ? (Style?.Light || 'LIGHT') : (Style?.Dark || 'DARK') });
      if (platform === 'android' && StatusBar.setBackgroundColor) {
        await StatusBar.setBackgroundColor({ color: isLight ? '#f8fafc' : '#0b0f17' });
      }
    } catch {}
  }

  async function openExternal(url) {
    if (Browser?.open) {
      await Browser.open({ url, toolbarColor: '#0b0f17' });
    } else {
      window.open(url, '_blank', 'noopener');
    }
  }

  async function saveOrShareFile(blob, filename) {
    if (!Filesystem?.writeFile || !Share?.share) return false;
    const safeName = String(filename || 'veloforge-export.bin').replace(/[\\/:*?"<>|]+/g, '_');
    const base64Data = await blobToBase64(blob);
    const cacheDir = Directory?.Cache || 'CACHE';
    const writeRes = await Filesystem.writeFile({
      path: safeName,
      data: base64Data,
      directory: cacheDir,
    });
    await Share.share({
      title: safeName,
      url: writeRes.uri,
      dialogTitle: `Save or share ${safeName}`,
    });
    return true;
  }

  // Install native BLE shim onto navigator.bluetooth so all existing js/ble/* drivers work unchanged
  let bleShim = null;
  if (BleClient) {
    try {
      bleShim = createNativeBluetoothShim(BleClient, {
        openModal: (cfg) => app.openModal(cfg),
        closeModal: () => {
          app._onModalClose = null;
          app.closeModal();
        },
      });
      let installed = false;
      try {
        Object.defineProperty(navigator, 'bluetooth', {
          value: bleShim,
          configurable: true,
          writable: true,
        });
        installed = true;
      } catch {}
      if (!installed) {
        try {
          Object.defineProperty(Object.getPrototypeOf(navigator), 'bluetooth', {
            get: () => bleShim,
            configurable: true,
          });
          installed = true;
        } catch {}
      }
      if (!installed) {
        try {
          navigator.bluetooth = bleShim;
        } catch (err) {
          console.warn('[MobileBridge] Could not attach navigator.bluetooth shim:', err);
        }
      }
    } catch (err) {
      console.warn('[MobileBridge] BLE shim initialization failed:', err);
    }
  }

  const bridge = {
    isNative: true,
    platform,
    appVersion: cap.appVersion || '2.0.0',
    oauthRedirectUri: `${CANONICAL_WEB_ORIGIN}/`,
    usesNativeGoogleAuth: Boolean(FirebaseAuthentication?.signInWithGoogle),
    bluetooth: bleShim,
    signInWithGoogle,
    signOutNativeGoogle,
    startExternalOAuth,
    setWakeLock,
    syncStatusBarTheme,
    openExternal,
    saveOrShareFile,
    hideSplash: async () => {
      try { await SplashScreen?.hide?.(); } catch {}
    },
  };

  window.veloforgeMobile = bridge;
  syncStatusBarTheme(document.documentElement.dataset.theme || 'dark').catch(() => {});
  return bridge;
}
