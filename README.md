# VeloForge — Browser Cycling Trainer Studio

A zero-build-step, browser-based indoor cycling training app powered by the **Web Bluetooth API**, **HTML5 Canvas**, **Web Audio API**, and **IndexedDB** — ready to host directly on **GitHub Pages**.

## Features

- **Smart Trainer & BLE Sensor Support**
  - **FTMS Smart Trainers (`0x1826`)**: Wahoo KICKR, Tacx Neo/Flux, Elite Direto/Suito, Saris H3, JetBlack, etc. Supports **ERG mode** (target watts), **Resistance mode** (%), and **Sim/Slope mode** (grade %).
  - **Heart Rate Monitors (`0x180D`)**: BLE chest straps and optical armbands.
  - **Standalone Power Meters (`0x1818`)**: Watts, crank cadence, and L/R pedal balance (automatically prioritized over trainer power when connected).
  - **Speed & Cadence Sensors (`0x1816`)**: Wheel speed (using configurable wheel circumference) and crank cadence.
  - **Built-in Virtual Trainer Simulator**: Realistic flywheel power inertia, ERG/Resistance/Sim physics, and physiological HR drift so you can test everything without hardware.
- **Structured Workout Player & Free-Ride Dashboard**
  - Live telemetry tiles (3s/10s/1s smoothed watts, %FTP, W/kg, Coggan Power Zone, HR & HR Zone, Cadence, L/R balance, Speed, Distance, Avg Power, NP, IF, TSS, kJ).
  - Interval countdowns, on-screen cues, Web Audio API countdown beeps/chimes, intensity bias scaling (70%–130%), interval skip/restart, Screen Wake Lock, and keyboard shortcuts (`Space` pause/resume, `↑`/`↓` adjust target or bias, `→` skip interval).
  - Built-in workout library + drag-and-drop import for **`.zwo` (Zwift)**, **`.mrc`**, and **`.erg`** workout files.
- **Visual Workout Builder**
  - Create and edit Warmup, Steady State, On/Off Intervals, Ramp, Free Ride, and Cooldown blocks with live TSS/IF/NP preview. Save to IndexedDB or export to `.zwo`.
- **Local Ride History & `.fit` / `.tcx` Export**
  - Every recorded ride is saved locally in **IndexedDB** with 1Hz telemetry, power zone distribution charts, and 1-click **binary Garmin `.fit`** and **`.tcx`** exports for Strava, Garmin Connect, and Intervals.icu.

## Browser Support

- **Web Bluetooth (real sensors):** Chrome, Edge, and Brave on Windows, macOS, Linux, and Android (and *Bluefy* on iOS/iPadOS).
- **Simulator, Builder & History:** Works in any modern browser.

## Running Locally

Because this app uses native ES Modules (`<script type="module">`), serve the folder over a local HTTP server (do not open `index.html` via `file://`):

```powershell
# Windows (zero dependencies — uses built-in PowerShell)
.\serve.ps1
```

Or if you have Python or Node.js installed:

```bash
# Using Python 3
python -m http.server 8080

# Or using Node.js
npx serve .
```

Then open `http://localhost:8080` in Chrome or Edge.

## Deploying to GitHub Pages

No build step is required!

1. Push this folder to a GitHub repository.
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/ (root)`, and click **Save**.
4. Your app will be live over **HTTPS** (required for Web Bluetooth) in ~1 minute!
