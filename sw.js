// ============================================================================
// VeloForge Service Worker (Offline Support + Fast GitHub Pages Updates)
// Strategy: Network-First for app shell (so updates appear immediately when
// online), falling back seamlessly to cached files when offline.
// ============================================================================

const CACHE_NAME = 'veloforge-v40';

const APP_ASSETS = [
  './',
  './index.html',
  './desktop-auth.html',
  './privacy.html',
  './manifest.json',
  './veloforge-logo.png',
  './veloforge-logo-192.png',
  './styles/main.css',
  './js/app.js',
  './js/changelog.js',
  './js/config.js',
  './js/desktopBridge.js',
  './js/pwa.js',
  './js/ble/deviceManager.js',
  './js/ble/ftms.js',
  './js/ble/reconnect.js',
  './js/ble/riser.js',
  './js/ble/sensors.js',
  './js/ble/simulator.js',
  './js/ble/zwiftController.js',
  './js/charts/canvasCharts.js',
  './js/export/fit.js',
  './js/export/tcx.js',
  './js/integrations/feedback.js',
  './js/integrations/firebaseSync.js',
  './js/integrations/intervals.js',
  './js/integrations/strava.js',
  './js/routes/gearbox.js',
  './js/routes/gpxParser.js',
  './js/routes/library.js',
  './js/routes/routeEngine.js',
  './js/storage/db.js',
  './js/ui/builderView.js',
  './js/ui/historyView.js',
  './js/ui/homeView.js',
  './js/ui/miniHud.js',
  './js/ui/modals.js',
  './js/ui/rideView.js',
  './js/ui/routesView.js',
  './js/ui/sensorsView.js',
  './js/ui/settingsView.js',
  './js/ui/workoutsView.js',
  './js/utils/audio.js',
  './js/utils/metrics.js',
  './js/utils/wakelock.js',
  './js/workouts/engine.js',
  './js/workouts/library.js',
  './js/workouts/parser.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(APP_ASSETS.map((url) => new Request(url, { cache: 'no-cache' })))
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // Only handle same-origin GET requests (leave external APIs like Open-Meteo untouched)
  if (req.method !== 'GET') return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((networkRes) => {
        if (networkRes && networkRes.status === 200) {
          const copy = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return networkRes;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match('./index.html')))
  );
});
