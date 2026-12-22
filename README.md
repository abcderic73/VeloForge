# VeloForge — Free Cycling Trainer Studio (Web, PWA & Windows Desktop)

A zero-build-step indoor cycling training app powered by the **Web Bluetooth API**, **HTML5 Canvas**, **Web Audio API**, and **IndexedDB**—available live at **[veloforge.xyz](https://veloforge.xyz)**, installable as a **PWA** on desktop & mobile, and packaged as a digitally signed **Windows Desktop App (`.exe`)**.

---

## Features

### Smart Trainers, Sensors & Controllers (Web Bluetooth)
- **FTMS Smart Trainers (`0x1826`)**: Wahoo KICKR, Tacx Neo/Flux, Elite Direto/Suito, Saris H3, JetBlack, Stages, etc. Supports **ERG mode** (target watts), **Resistance mode** (%), **Sim/Slope mode** (grade %), and **Passive Dual-Record Mode** (read-only alongside Zwift/Rouvy).
- **Zwift Click (v1 & v2) Virtual Shifters**: Native Web Bluetooth support (`0xFC82` & legacy RC1) with bridged dual-pod deduplication and **customizable per-button mapping** (Shift Up, Shift Down, Change Chainring / Skip Interval, Pause/Resume, or Unassigned).
- **Front-End Grade Risers**: Works automatically with trainer-paired Wahoo KICKR CLIMB / Elite Rizer (via Physical Cassette / Riser mode) plus optional direct-BLE FTMS riser pairing.
- **Heart Rate Monitors (`0x180D`)**, **Standalone Power Meters (`0x1818`, with L/R pedal balance & crank cadence)**, and **Speed/Cadence Sensors (`0x1816`)** with automatic source priority and **automatic mid-ride BLE reconnect**.
- **Built-in Virtual Trainer Simulator**: Realistic flywheel inertia, ERG/Resistance/Sim physics, and HR drift for hardware-free testing.

### Structured Workouts & GPX Route Simulation
- **Structured Workout Player & Visual Builder**: Built-in workout library with zone & duration filters, drag-and-drop import for **`.zwo`**, **`.mrc`**, and **`.erg`** files, visual block builder with live NP/IF/TSS preview, `.zwo` export, intensity bias (70%–130%), interval skip/restart, audio countdown cues, and keyboard shortcuts (`Space`, `↑`/`↓`, `→`, `[`/`]`, `F`).
- **Real-World GPX Route Simulation & Virtual Gearbox**: 30 built-in U.S. routes + custom Strava/Garmin `.gpx` import (with optional Open-Meteo elevation enrichment), realistic momentum/coasting/supertuck physics, configurable Trainer Difficulty (0–100%), and virtual shifting presets (**24-Speed Sequential**, **SRAM AXS 2×12 Flat / Rolling / Climbing**, and **Physical Cassette / Riser**).
- **Reliable Ride Recording**: Dedicated Web Worker 1Hz clock (immune to background-tab throttling), periodic IndexedDB **mid-ride autosave & crash recovery**, active-ride reload/close confirmation, Screen Wake Lock, and Dark/Light themes.

### Cloud Sync, Integrations & Exports
- **Local Ride History & Binary `.FIT` / `.TCX` Export**: Full 1Hz telemetry stored offline-first in IndexedDB, power zone distribution charts, and 1-click `.FIT` (with optional Virtual Ride GPS map) and `.TCX` exports.
- **Strava & Intervals.icu Integrations**: 1-click Strava OAuth with optional auto-upload on Save Ride, plus two-way **Intervals.icu** OAuth PKCE sync (7-day planned cycling workouts, Today's Planned Workout banner, optional FTP sync, and `.FIT` upload). Simulated rides are automatically tagged and blocked from third-party uploads.
- **Free VeloForge Accounts & Firebase Cloud Sync**: Sign in with Google or email to sync athlete settings, custom workouts, custom GPX routes, ride history, and cross-device deletions across browsers and devices.

---

## Supported Platforms

- **Web Bluetooth (real trainers & sensors):** Chrome, Edge, and Brave on Windows, macOS, Linux, and Android; **Bluefy** on iOS/iPadOS; or the standalone **VeloForge Desktop App** on Windows.
- **Simulator, Builder & History:** Works in any modern browser.

---

## Running Locally & Testing

Because VeloForge uses native ES Modules (`<script type="module">`) with zero build step, serve the repository root over HTTP (do not open `index.html` via `file://`):

```bash
# Using Python 3
python -m http.server 8080

# Or using Node.js
npx serve .
```

Then open `http://localhost:8080` in Chrome, Edge, or Brave.

### Unit Tests (Zero Dependencies)

VeloForge includes a fast Node.js test suite covering `.FIT`/`.TCX` binary exports, cycling metrics & physics, workout & GPX parsers, BLE sensor/controller decoding, auto-reconnect, and Cloud Sync tombstones:

```bash
npm test
```

### Windows Desktop App (Electron)

See [desktop/README.md](desktop/README.md) for running or building the Electron desktop wrapper locally (`cd desktop && npm install && npm run start:local`). Signed Windows installers (`VeloForge-Setup.exe`) are built via GitHub Actions on `desktop-v*` tags or manual workflow dispatch.
