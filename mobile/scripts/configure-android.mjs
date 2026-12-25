// ============================================================================
// Patch Generated Capacitor Android Project (mobile/android/)
// - Adds Android 12+ (neverForLocation) & legacy BLE permissions
// - Adds veloforge://oauth-callback deep-link intent filter + singleTask launchMode
// - Sets versionCode, versionName, and optional release signingConfigs in build.gradle
// - Sets dark #090d14 window background in styles.xml to prevent white cold-start flash
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(__dirname, '..');
const androidDir = path.join(mobileDir, 'android');
const appDir = path.join(androidDir, 'app');

if (!fs.existsSync(appDir)) {
  throw new Error('mobile/android not found. Run "npx cap add android" first.');
}

const pkg = JSON.parse(fs.readFileSync(path.join(mobileDir, 'package.json'), 'utf8'));
const versionCode = Number(process.env.ANDROID_VERSION_CODE || pkg.androidVersionCode || 2);
const versionName = String(process.env.ANDROID_VERSION_NAME || pkg.version || '2.0.0');

// 1. Patch AndroidManifest.xml
const manifestPath = path.join(appDir, 'src', 'main', 'AndroidManifest.xml');
let manifest = fs.readFileSync(manifestPath, 'utf8');

// Ensure xmlns:tools is declared if needed (kept clean without extra tools attrs)
const permissionsBlock = `
    <!-- Bluetooth Low Energy (FTMS smart trainers, HR, Power Meters, Cadence, Zwift Click) -->
    <uses-permission android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation" />
    <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
    <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />
    <uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" android:maxSdkVersion="30" />
    <uses-feature android:name="android.hardware.bluetooth_le" android:required="false" />
`;

if (!manifest.includes('android.permission.BLUETOOTH_SCAN')) {
  manifest = manifest.replace('</manifest>', `${permissionsBlock}\n</manifest>`);
}

// Add veloforge://oauth-callback deep-link intent filter for OAuth return from Chrome Custom Tab
const deepLinkIntent = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="veloforge" android:host="oauth-callback" />
            </intent-filter>`;

if (!manifest.includes('android:scheme="veloforge"')) {
  manifest = manifest.replace('</activity>', `${deepLinkIntent}\n        </activity>`);
}

// Ensure launchMode="singleTask" so OAuth deep link returns to existing activity instance
if (manifest.includes('android:launchMode="singleTask"')) {
  // already set
} else if (/android:launchMode="[^"]+"/.test(manifest)) {
  manifest = manifest.replace(/android:launchMode="[^"]+"/, 'android:launchMode="singleTask"');
} else {
  manifest = manifest.replace(
    'android:name=".MainActivity"',
    'android:name=".MainActivity"\n            android:launchMode="singleTask"'
  );
}

fs.writeFileSync(manifestPath, manifest, 'utf8');
console.log('[configure-android] Patched AndroidManifest.xml (BLE permissions + veloforge:// deep link).');

// 2. Patch variables.gradle (minSdkVersion=24, compileSdkVersion=36, targetSdkVersion=36 for Google Play 2026+)
const variablesGradlePath = path.join(androidDir, 'variables.gradle');
if (fs.existsSync(variablesGradlePath)) {
  let varsGradle = fs.readFileSync(variablesGradlePath, 'utf8');
  varsGradle = varsGradle
    .replace(/minSdkVersion\s*=\s*\d+/, 'minSdkVersion = 24')
    .replace(/compileSdkVersion\s*=\s*\d+/, 'compileSdkVersion = 36')
    .replace(/targetSdkVersion\s*=\s*\d+/, 'targetSdkVersion = 36');
  fs.writeFileSync(variablesGradlePath, varsGradle, 'utf8');
  console.log('[configure-android] Patched variables.gradle (minSdk=24, compileSdk=36, targetSdk=36).');
}

// Suppress AGP warning when compiling against Android 16 (API 36)
const gradlePropsPath = path.join(androidDir, 'gradle.properties');
if (fs.existsSync(gradlePropsPath)) {
  let props = fs.readFileSync(gradlePropsPath, 'utf8');
  if (!props.includes('android.suppressUnsupportedCompileSdk')) {
    props += '\nandroid.suppressUnsupportedCompileSdk=36\n';
    fs.writeFileSync(gradlePropsPath, props, 'utf8');
  }
}

// 3. Patch app/build.gradle (versionCode, versionName, release signingConfigs)
const gradlePath = path.join(appDir, 'build.gradle');
let gradle = fs.readFileSync(gradlePath, 'utf8');

gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
gradle = gradle.replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);

if (!gradle.includes('signingConfigs')) {
  // Attach release signingConfig inside buildTypes.release BEFORE inserting signingConfigs.release
  gradle = gradle.replace(
    /(buildTypes\s*\{\s*release\s*\{)/,
    `$1\n            if (System.getenv("ANDROID_KEYSTORE_PATH")) {\n                signingConfig signingConfigs.release\n            }`
  );

  const signingBlock = `signingConfigs {
        release {
            def ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
            if (ksPath) {
                storeFile file(ksPath)
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEY_ALIAS")
                keyPassword System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }
    buildTypes {`;

  gradle = gradle.replace(/\bbuildTypes\s*\{/, signingBlock);
}

fs.writeFileSync(gradlePath, gradle, 'utf8');
console.log(`[configure-android] Patched app/build.gradle (versionCode=${versionCode}, versionName=${versionName}).`);

// 3. Patch styles.xml so cold-start window background matches VeloForge dark slate (#090d14)
const stylesPath = path.join(appDir, 'src', 'main', 'res', 'values', 'styles.xml');
if (fs.existsSync(stylesPath)) {
  let styles = fs.readFileSync(stylesPath, 'utf8');
  if (!styles.includes('#090d14')) {
    styles = styles.replace(
      /<style name="AppTheme\.NoActionBarLaunch"[^>]*>/,
      (match) => `${match}\n        <item name="android:windowBackground">#090d14</item>`
    );
    fs.writeFileSync(stylesPath, styles, 'utf8');
    console.log('[configure-android] Patched styles.xml with #090d14 dark launch background.');
  }
}
