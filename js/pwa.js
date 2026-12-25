// ============================================================================
// PWA Service Worker Lifecycle & Platform-Aware Install Menu
// ============================================================================

import { DESKTOP_CONFIG } from './config.js';

export function initPwa(app) {
  const ua = navigator.userAgent || '';
  const isDesktopApp = Boolean(window.veloforgeDesktop?.isDesktop);
  const isNativeMobileApp = Boolean(window.veloforgeMobile?.isNative);
  const isStandalonePwa =
    isNativeMobileApp ||
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    window.navigator.standalone === true;
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isMobileBrowser = (isIos || isAndroid) && !isDesktopApp && !isStandalonePwa;
  const isMacBrowser = /Macintosh|Mac OS X/i.test(ua) && !isIos && !isDesktopApp && !isStandalonePwa;
  const isWindowsBrowser = /Windows/i.test(ua) && !isMobileBrowser && !isDesktopApp && !isStandalonePwa;

  app._pwaInfo = { isDesktopApp, isNativeMobileApp, isStandalonePwa, isIos, isAndroid, isMobileBrowser, isMacBrowser, isWindowsBrowser };

  // Register offline Service Worker (skip inside native Capacitor bundle where assets are already local)
  if (!isNativeMobileApp && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let swReloading = false;
    let lastSwCheckAt = Date.now();

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || swReloading) return;
      if (app.ride.active) {
        app.toast('A new version of VeloForge is ready — refresh after saving your ride to update.', 'info');
        return;
      }
      swReloading = true;
      window.location.reload();
    });

    navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).then((reg) => {
      reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !app.ride.active && Date.now() - lastSwCheckAt > 15 * 60 * 1000) {
          lastSwCheckAt = Date.now();
          reg.update().catch(() => {});
        }
      });
    }).catch((err) => {
      console.warn('[PWA] Service Worker registration skipped:', err);
    });
  }

  const menuWrap = document.getElementById('install-menu');
  const menuBtn = document.getElementById('btn-install-menu');
  const dropdown = document.getElementById('install-dropdown');
  const optWin = document.getElementById('install-opt-windows');
  const optBrowser = document.getElementById('install-opt-browser');
  const optAndroid = document.getElementById('install-opt-android');
  const badgeWin = document.getElementById('install-badge-windows');
  const badgeBrowser = document.getElementById('install-badge-browser');

  if (!menuWrap || !menuBtn || !dropdown || isDesktopApp || isStandalonePwa) return;

  if (optWin) {
    optWin.href = DESKTOP_CONFIG.windowsInstallerUrl;
  }

  // Order the recommended option first depending on platform
  if (isWindowsBrowser) {
    badgeWin?.classList.remove('hidden');
  } else {
    badgeBrowser?.classList.remove('hidden');
    if (optBrowser && optWin) {
      dropdown.insertBefore(optBrowser, optWin);
    }
    if (isMacBrowser) {
      const iconEl = document.getElementById('install-opt-browser-icon');
      const labelEl = document.getElementById('install-opt-browser-label');
      const subEl = document.getElementById('install-opt-browser-sub');
      if (iconEl) iconEl.textContent = '💻';
      if (labelEl) labelEl.textContent = 'Mac / Browser App';
      if (subEl) subEl.textContent = 'Install via Chrome, Edge, or Brave on macOS';
    }
  }

  menuWrap.classList.remove('hidden');

  const closeDropdown = () => {
    dropdown.classList.add('hidden');
    menuBtn.setAttribute('aria-expanded', 'false');
  };

  const toggleDropdown = () => {
    const opening = dropdown.classList.contains('hidden');
    dropdown.classList.toggle('hidden', !opening);
    menuBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
  };

  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleDropdown();
  });

  optWin?.addEventListener('click', (e) => {
    e.preventDefault();
    closeDropdown();
    app.openWindowsDownloadModal();
  });

  optBrowser?.addEventListener('click', () => {
    closeDropdown();
    triggerPwaInstall(app);
  });

  optAndroid?.addEventListener('click', () => {
    closeDropdown();
    openAndroidBetaModal(app);
  });

  document.addEventListener('click', (e) => {
    if (!menuWrap.contains(e.target)) closeDropdown();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !dropdown.classList.contains('hidden')) {
      closeDropdown();
    }
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    app._deferredInstallPrompt = e;
    const subEl = document.getElementById('install-opt-browser-sub');
    if (subEl) subEl.textContent = '1-click install directly from this browser';
    if (app.currentView === 'settings') app.views.settings.render();
  });

  window.addEventListener('appinstalled', () => {
    app._deferredInstallPrompt = null;
    closeDropdown();
    menuWrap.classList.add('hidden');
    if (app._pwaInfo) app._pwaInfo.isStandalonePwa = true;
    if (app.currentView === 'settings') app.views.settings.render();
  });
}

export function openAndroidBetaModal(app) {
  const groupUrl = 'https://groups.google.com/g/veloforge-android-testers';
  const playStoreUrl = 'https://play.google.com/store/apps/details?id=xyz.veloforge.app';
  const playWebOptInUrl = 'https://play.google.com/apps/testing/xyz.veloforge.app';

  const openLink = (url) => {
    if (window.veloforgeDesktop?.openExternal) {
      window.veloforgeDesktop.openExternal(url);
    } else {
      window.open(url, '_blank', 'noopener');
    }
  };

  app.openModal({
    title: '📱 Join the VeloForge Android Beta (Google Play)',
    bodyHtml: `
      <div style="display:flex;flex-direction:column;gap:12px;font-size:13.5px;color:var(--text-1);line-height:1.55">
        <p style="margin:0">
          VeloForge for Android is in <strong>Google Play Beta</strong> while we complete Google's pre-launch testing phase. Anyone with an Android phone or tablet can join free in 2 quick steps:
        </p>

        <div style="padding:11px 13px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);display:flex;flex-direction:column;gap:8px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <div>
              <div style="font-weight:700;color:var(--text-0)">Step 1: Join the Testers Google Group</div>
              <div style="font-size:12px;color:var(--text-2)">Unlocks instant Google Play access with your Google account.</div>
            </div>
            <a class="btn btn-primary btn-sm" id="android-beta-group-link" href="${groupUrl}" target="_blank" rel="noopener" style="text-decoration:none">
              1. Join Google Group ↗
            </a>
          </div>

          <div style="height:1px;background:var(--border)"></div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <div>
              <div style="font-weight:700;color:var(--text-0)">Step 2: Install VeloForge on Google Play</div>
              <div style="font-size:12px;color:var(--text-2)">Open Google Play using the same Google account you joined with.</div>
            </div>
            <a class="btn btn-primary btn-sm" id="android-beta-play-link" href="${playStoreUrl}" target="_blank" rel="noopener" style="text-decoration:none;background:#16a34a;border-color:#22c55e">
              2. Open Google Play ↗
            </a>
          </div>
        </div>

        <div style="font-size:12px;color:var(--text-2)">
          On a desktop browser or if the Play Store link asks you to opt in first? Use the <a id="android-beta-web-link" href="${playWebOptInUrl}" target="_blank" rel="noopener" style="color:var(--accent)">Google Play web opt-in page ↗</a>, or install directly from your mobile browser anytime.
        </div>
      </div>
    `,
    footerButtons: [
      {
        label: 'Install via Browser Instead',
        className: 'btn btn-ghost',
        onClick: () => {
          app.closeModal();
          triggerPwaInstall(app);
        },
      },
      { label: 'Done', className: 'btn btn-primary', onClick: () => app.closeModal() },
    ],
  });

  if (window.veloforgeDesktop?.openExternal) {
    ['android-beta-group-link', 'android-beta-play-link', 'android-beta-web-link'].forEach((id) => {
      const el = document.getElementById(id);
      el?.addEventListener('click', (e) => {
        e.preventDefault();
        openLink(el.href);
      });
    });
  }
}

export async function triggerPwaInstall(app) {
  if (app._deferredInstallPrompt) {
    app._deferredInstallPrompt.prompt();
    const { outcome } = await app._deferredInstallPrompt.userChoice;
    app._deferredInstallPrompt = null;
    if (outcome === 'accepted') {
      document.getElementById('install-menu')?.classList.add('hidden');
      app.toast('VeloForge installed! You can launch it directly from your Home Screen or app launcher.', 'success');
    }
    return;
  }

  const isIos = Boolean(app._pwaInfo?.isIos);
  const isAndroid = Boolean(app._pwaInfo?.isAndroid);
  const isMac = Boolean(app._pwaInfo?.isMacBrowser);
  const bodyHtml = isIos
    ? `
      <div style="display:flex;flex-direction:column;gap:12px;font-size:13.5px;color:var(--text-1);line-height:1.55">
        <p style="margin:0">Install VeloForge directly from Safari — no App Store needed:</p>
        <ol style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:8px">
          <li>Tap the <strong>Share</strong> button (square with an up arrow) in Safari's toolbar.</li>
          <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
          <li>Tap <strong>Add</strong> in the top-right corner.</li>
        </ol>
        <div style="padding:10px 12px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);font-size:12px;color:var(--text-2)">
          <strong>iPhone / iPad Bluetooth tip:</strong> Apple Safari does not support Web Bluetooth yet. To connect BLE trainers and sensors on iOS/iPadOS, open <strong>veloforge.xyz</strong> in the free <strong>Bluefy</strong> browser app.
        </div>
      </div>
    `
    : isAndroid
      ? `
        <div style="display:flex;flex-direction:column;gap:12px;font-size:13.5px;color:var(--text-1);line-height:1.55">
          <p style="margin:0">Install VeloForge directly from your mobile browser — no Play Store needed:</p>
          <ol style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:8px">
            <li>Open <strong>veloforge.xyz</strong> in <strong>Chrome</strong>, <strong>Edge</strong>, or <strong>Brave</strong> (recommended for full Bluetooth trainer support).</li>
            <li>Tap the browser menu button (<strong>⋮</strong>) in the top-right corner.</li>
            <li>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>, then confirm <strong>Install</strong>.</li>
          </ol>
          <div style="padding:10px 12px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);font-size:12px;color:var(--text-2)">
            VeloForge launches fullscreen like a native app, works offline, and updates automatically.
          </div>
        </div>
      `
      : isMac
        ? `
          <div style="display:flex;flex-direction:column;gap:12px;font-size:13.5px;color:var(--text-1);line-height:1.55">
            <p style="margin:0">Install VeloForge as a standalone Mac app using <strong>Chrome</strong>, <strong>Edge</strong>, or <strong>Brave</strong> (recommended for Bluetooth trainer support — macOS Safari does not support Web Bluetooth):</p>
            <ol style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:8px">
              <li>Open <strong>veloforge.xyz</strong> in Chrome, Edge, or Brave.</li>
              <li>Click the <strong>Install VeloForge</strong> icon on the right side of the address bar (or menu <strong>⋮</strong> → <strong>Cast, save, and share</strong> → <strong>Install VeloForge</strong>).</li>
            </ol>
            <div style="padding:10px 12px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);font-size:12px;color:var(--text-2)">
              It will appear in your Applications folder and Dock just like a native Mac app and stay updated automatically.
            </div>
          </div>
        `
        : `
          <div style="display:flex;flex-direction:column;gap:12px;font-size:13.5px;color:var(--text-1);line-height:1.55">
            <p style="margin:0">Install VeloForge as a standalone app right from Chrome, Edge, or Brave:</p>
            <ol style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:8px">
              <li>Look for the <strong>Install VeloForge</strong> icon on the right side of your browser's address bar.</li>
              <li>Or open the browser menu (<strong>⋮</strong>) → <strong>Cast, save, and share</strong> (or <strong>Apps</strong>) → <strong>Install VeloForge</strong>.</li>
            </ol>
            <div style="padding:10px 12px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);font-size:12px;color:var(--text-2)">
              On Windows, you can also use the standalone <strong>Windows Desktop App (.exe)</strong> option from the Install App menu.
            </div>
          </div>
        `;

  app.openModal({
    title: isIos ? '📱 Install VeloForge on iPhone / iPad' : isAndroid ? '📱 Install VeloForge on Android' : isMac ? '💻 Install VeloForge on Mac' : '🌐 Install VeloForge Browser App',
    bodyHtml,
    footerButtons: [
      { label: 'Got It', className: 'btn btn-primary', onClick: () => app.closeModal() },
    ],
  });
}
