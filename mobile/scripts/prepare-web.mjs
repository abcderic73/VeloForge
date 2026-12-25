// ============================================================================
// Prepare VeloForge Web Assets for Capacitor (mobile/www/)
// Copies the zero-build web app from repo root into mobile/www/ and bundles
// the Capacitor 7 plugin wrappers into mobile/www/capacitor-bridge.js.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(mobileDir, '..');
const wwwDir = path.join(mobileDir, 'www');
const assetsDir = path.join(mobileDir, 'assets');

const pkg = JSON.parse(fs.readFileSync(path.join(mobileDir, 'package.json'), 'utf8'));
const appVersion = String(process.env.ANDROID_VERSION_NAME || pkg.version || '2.0.0');

// Clean mobile/www
fs.rmSync(wwwDir, { recursive: true, force: true });
fs.mkdirSync(wwwDir, { recursive: true });

// Copy static root files
const rootFiles = [
  'index.html',
  'privacy.html',
  'manifest.json',
  'veloforge-logo.png',
  'veloforge-logo-192.png',
];

for (const file of rootFiles) {
  const src = path.join(repoRoot, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(wwwDir, file));
  }
}

// Copy directories
for (const dir of ['styles', 'js']) {
  fs.cpSync(path.join(repoRoot, dir), path.join(wwwDir, dir), { recursive: true });
}

// Bundle Capacitor plugin wrappers into mobile/www/capacitor-bridge.js
await esbuild.build({
  entryPoints: [path.join(mobileDir, 'src', 'cap-entry.js')],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: ['chrome100', 'safari15'],
  outfile: path.join(wwwDir, 'capacitor-bridge.js'),
  define: {
    __VF_APP_VERSION__: JSON.stringify(appVersion),
  },
  minify: true,
});

// Inject native-mobile-app pre-render flag + capacitor-bridge.js into mobile/www/index.html
const indexPath = path.join(wwwDir, 'index.html');
let indexHtml = fs.readFileSync(indexPath, 'utf8');

if (!indexHtml.includes('native-mobile-app')) {
  indexHtml = indexHtml.replace(
    '</head>',
    `  <script>document.documentElement.classList.add('native-mobile-app');setTimeout(function(){var s=document.getElementById('app-splash');if(s&&!s.classList.contains('splash-hidden')){s.classList.add('splash-hidden');setTimeout(function(){s.remove();},500);}},4500);</script>\n</head>`
  );
}

if (!indexHtml.includes('capacitor-bridge.js')) {
  indexHtml = indexHtml.replace(
    '<script type="module" src="js/app.js"></script>',
    '  <script src="capacitor-bridge.js"></script>\n  <script type="module" src="js/app.js"></script>'
  );
}

fs.writeFileSync(indexPath, indexHtml, 'utf8');

// Prepare source artwork for @capacitor/assets (icon & dark splash generation)
fs.mkdirSync(assetsDir, { recursive: true });
const logoSrc = path.join(repoRoot, 'veloforge-logo.png');
if (fs.existsSync(logoSrc)) {
  fs.copyFileSync(logoSrc, path.join(assetsDir, 'icon.png'));
  fs.copyFileSync(logoSrc, path.join(assetsDir, 'splash.png'));
  fs.copyFileSync(logoSrc, path.join(assetsDir, 'splash-dark.png'));
}

console.log(`[prepare-web] Built mobile/www (v${appVersion}) successfully.`);
