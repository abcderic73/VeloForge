# VeloForge Desktop (Windows Electron Wrapper)

Thin, Chromium-based Electron wrapper for **https://veloforge.xyz** that packages VeloForge as a standalone Windows `.exe` installer (`VeloForge-Setup.exe`) — no Microsoft Store required.

## What It Includes

- **Zero duplicate app maintenance:** Loads `https://veloforge.xyz` (cached offline by VeloForge's Service Worker), so web releases automatically update every desktop install.
- **Full Web Bluetooth (`navigator.bluetooth`):** Bridges Electron's `select-bluetooth-device` and Windows BLE pairing confirmations to an in-app sensor picker modal.
- **Google Sign-In wired up natively:** Opens the user's real system browser to `https://veloforge.xyz/desktop-auth.html`, completes Google Sign-In safely outside Electron, and passes the OAuth credential back over a one-shot `127.0.0.1` loopback callback into Firebase Auth (`signInWithCredential`).
- **Strava & Intervals.icu OAuth:** Works directly inside the app window.
- **1-click NSIS installer:** Installs per-user (no admin UAC prompt), creates Start Menu + Desktop shortcuts, and keeps local IndexedDB rides on reinstall.

## Local Development

Requires [Node.js 20+](https://nodejs.org/).

```bash
cd desktop
npm install

# Run against live https://veloforge.xyz
npm start

# Or run against a local static server (e.g. http://localhost:8080)
npm run start:local

# Or point at any custom URL
VELOFORGE_URL=http://localhost:5500 npm start
```

## Building `VeloForge-Setup.exe`

### Automatically via GitHub Actions (Recommended)
1. Push changes to `main` (touching `desktop/**`), **or** go to **Actions → Build Windows Desktop Installer (.exe) → Run workflow**.
2. GitHub builds `VeloForge-Setup.exe` on `windows-latest` and publishes it to the rolling `desktop-win` release at:
   `https://github.com/abcderic73/VeloForge/releases/download/desktop-win/VeloForge-Setup.exe`

### Locally on Windows
```bash
cd desktop
npm install
npm run build:win
```
Output: `desktop/dist/VeloForge-Setup.exe`.

## Optional Future Code Signing (Removes SmartScreen Prompt)
Right now the `.exe` is unsigned, so Windows SmartScreen shows *"More info → Run anyway"* on first install. To remove that warning later, configure Azure Trusted Signing (or an OV/EV certificate via `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` secrets in `.github/workflows/build-windows.yml`).
