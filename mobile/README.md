# VeloForge Mobile (Capacitor Native Android / iOS Wrapper)

Packages VeloForge as a **100% standalone native Android app (`xyz.veloforge.app`)** with zero browser/Chrome dependency, bundling the web assets directly inside the `.aab`/`.apk` and bridging Bluetooth Low Energy natively via `@capacitor-community/bluetooth-le`.

## How It Works
- **Native Bluetooth (`js/ble/nativeBleBridge.js`):** Implements the Web Bluetooth (`navigator.bluetooth`) interface on top of `@capacitor-community/bluetooth-le` so all existing FTMS smart trainer, Zwift Click, HR, Power Meter, Speed/Cadence, Riser, and auto-reconnect code runs natively.
- **Native OAuth (`js/mobileBridge.js`):** Opens Google Sign-In (`desktop-auth.html?mode=mobile`), Strava, and Intervals.icu in an Android Chrome Custom Tab (`@capacitor/browser`) and returns directly to the app via `veloforge://oauth-callback` (`@capacitor/app`).
- **Native Ride Helpers:** Native screen wake lock (`@capacitor-community/keep-awake`), Android hardware Back button handling, dark/light status bar sync, and native `.FIT`/`.TCX`/`.ZWO`/`.JSON` file sharing (`@capacitor/filesystem` + `@capacitor/share`).

## Cloud Builds via GitHub Actions (No Local Android Studio Required)
Add these 4 repository secrets under **GitHub → Settings → Secrets and variables → Actions**:
1. `ANDROID_KEYSTORE_BASE64` — Base64-encoded contents of your `signing.keystore` upload key.
2. `ANDROID_KEY_ALIAS` — Key alias from `signing-key-info.txt`.
3. `ANDROID_KEYSTORE_PASSWORD` — Keystore password from `signing-key-info.txt`.
4. `ANDROID_KEY_PASSWORD` — Key password from `signing-key-info.txt`.

Then run **Actions → Build Android App (.aab & .apk) → Run workflow** to build and download signed `VeloForge.aab` (for Google Play Console) and `VeloForge-release.apk` (for direct tablet/phone testing).
