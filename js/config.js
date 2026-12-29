// ============================================================================
// Configuration, BLE UUIDs, Zones & Built-in Workouts
// ============================================================================

export const FEATURES = {
  // Set to false to cleanly disable built-in velodrome tracks & velodrome HUD/gearbox
  velodrome: true,
};

export const BLE_UUIDS = {
  // Fitness Machine Service (Smart Trainers)
  FTMS_SERVICE: 0x1826,
  FTMS_FEATURE: 0x2acc,
  INDOOR_BIKE_DATA: 0x2ad2,
  FTMS_CONTROL_POINT: 0x2ad9,
  FTMS_STATUS: 0x2ada,
  SUPPORTED_POWER_RANGE: 0x2ad8,
  SUPPORTED_RESISTANCE_RANGE: 0x2ad6,

  // Heart Rate Service
  HR_SERVICE: 0x180d,
  HR_MEASUREMENT: 0x2a37,

  // Cycling Power Service
  CPS_SERVICE: 0x1818,
  CPS_MEASUREMENT: 0x2a63,

  // Cycling Speed and Cadence Service
  CSC_SERVICE: 0x1816,
  CSC_MEASUREMENT: 0x2a5b,

  // Zwift Click (v1 & v2) / Zwift Ride / Play Controller Service
  ZWIFT_SERVICE_V2: 0xfc82,
  ZWIFT_SERVICE_V1: '00000001-19ca-4651-86e5-fa29dcdd09d1',
  ZWIFT_ASYNC_CHAR: '00000002-19ca-4651-86e5-fa29dcdd09d1',   // Notify (button packets)
  ZWIFT_SYNC_RX_CHAR: '00000003-19ca-4651-86e5-fa29dcdd09d1', // Write ("RideOn" handshake)
  ZWIFT_SYNC_TX_CHAR: '00000004-19ca-4651-86e5-fa29dcdd09d1', // Indicate (handshake ack)

  // Standard Battery Service (optional)
  BATTERY_SERVICE: 0x180f,
  BATTERY_LEVEL: 0x2a19,
};

export const POWER_ZONES = [
  { id: 1, key: 'Z1', name: 'Active Recovery', minPct: 0, maxPct: 55, color: '#94a3b8' },
  { id: 2, key: 'Z2', name: 'Endurance',       minPct: 56, maxPct: 75, color: '#38bdf8' },
  { id: 3, key: 'Z3', name: 'Tempo',           minPct: 76, maxPct: 90, color: '#22c55e' },
  { id: 4, key: 'Z4', name: 'Threshold',       minPct: 91, maxPct: 105, color: '#eab308' },
  { id: 5, key: 'Z5', name: 'VO2 Max',         minPct: 106, maxPct: 120, color: '#f97316' },
  { id: 6, key: 'Z6', name: 'Anaerobic',       minPct: 121, maxPct: 150, color: '#ef4444' },
  { id: 7, key: 'Z7', name: 'Neuromuscular',   minPct: 151, maxPct: 999, color: '#c084fc' },
];

export const HR_ZONES = [
  { id: 1, key: 'Z1', name: 'Recovery',  minPct: 0,  maxPct: 60, color: '#94a3b8' },
  { id: 2, key: 'Z2', name: 'Aerobic',   minPct: 61, maxPct: 70, color: '#38bdf8' },
  { id: 3, key: 'Z3', name: 'Tempo',     minPct: 71, maxPct: 80, color: '#22c55e' },
  { id: 4, key: 'Z4', name: 'Threshold', minPct: 81, maxPct: 90, color: '#eab308' },
  { id: 5, key: 'Z5', name: 'VO2 Max',   minPct: 91, maxPct: 100, color: '#ef4444' },
];

export const CONTROLLER_ACTIONS = [
  { id: 'shiftUp',   label: 'Shift Up (+1 cog / +2% ERG)' },
  { id: 'shiftDown', label: 'Shift Down (−1 cog / −2% ERG)' },
  { id: 'frontRing', label: 'Change Chainring (2×12) / Skip Interval' },
  { id: 'lap',       label: 'Mark Manual Lap' },
  { id: 'pause',     label: 'Pause / Resume Ride' },
  { id: 'none',      label: 'Unassigned (Ignore)' },
];

export const DEFAULT_CONTROLLER_BUTTON_MAP = {
  // Left pod (Arrows + Left Paddle)
  SHFT_UP_L: 'shiftDown',
  SHFT_DN_L: 'shiftDown',
  UP:        'shiftUp',
  DOWN:      'shiftDown',
  LEFT:      'frontRing',
  RIGHT:     'frontRing',
  // Right pod (Letters + Right Paddle)
  SHFT_UP_R: 'shiftUp',
  SHFT_DN_R: 'shiftDown',
  Y:         'shiftUp',
  B:         'shiftDown',
  A:         'frontRing',
  Z:         'pause',
  // Zwift Ride / Play extra buttons & Click v1
  POWERUP_L: 'frontRing',
  POWERUP_R: 'frontRing',
  ONOFF_L:   'pause',
  ONOFF_R:   'pause',
  PLUS:      'shiftUp',
  MINUS:     'shiftDown',
};

export const DEFAULT_SETTINGS = {
  firstName: '',
  ftp: 250,
  weightKg: 75,
  maxHr: 190,
  restingHr: 55,
  wheelCircumferenceMm: 2105, // 700x25c
  powerSmoothingSec: 3,       // 1, 3, 5, or 10
  audioCues: true,
  wakeLock: true,
  autoRideFocus: true,        // Auto-hide sidebar & scale up Ride Cockpit on Start Ride
  autoPause: false,           // Auto-pause when power & cadence stay 0 for 5s, auto-resume on pedal stroke
  powerMatch: false,          // Adjust FTMS trainer ERG target to match standalone Power Meter watts
  units: 'metric',            // metric (km/h) or imperial (mph)
  theme: 'dark',              // 'dark' | 'light'
  passiveDualRecord: false,   // Read-only FTMS mode for dual-recording alongside Zwift
  virtualGearPreset: 'zwift-24', // zwift-24 | sram-flat | sram-rolling | sram-climbing
  trainerDifficultyPct: 50,   // 0..100% road gradient scaling for GPX simulation
  speedSource: 'virtual',     // 'virtual' (power-based physics) | 'sensor' (raw trainer/wheel speed)
  controllerButtonMap: { ...DEFAULT_CONTROLLER_BUTTON_MAP },
  stravaAutoUpload: true,     // Automatically upload saved rides to Strava when connected
  stravaIncludeGps: true,     // Export GPX route rides to Strava as Virtual Rides with map
  intervalsAutoSync: true,    // Auto-sync upcoming 7-day planned cycling workouts from Intervals.icu
  intervalsAutoUpload: true,  // Automatically upload saved rides (.FIT) back to Intervals.icu
  intervalsIncludeGps: true,  // Include Virtual Ride GPS map & elevation on Intervals.icu upload
  intervalsSyncFtp: false,    // Opt-in sync of VeloForge FTP with Intervals.icu cycling FTP
  intervalsShowTodayBanner: true, // Show Today's Planned Workout banner on Home & Ride Dashboard
  planSource: 'auto',         // 'auto' | 'veloforge' | 'intervals' | 'off' — user-selected source for Today's Planned Workout
  planShowTodayBanner: true,  // Show Today's Planned Workout banner on Home & Ride Dashboard
};

export const STRAVA_CONFIG = {
  clientId: '200579',
  workerUrl: 'https://veloforge-strava-auth.ericbuyscoffee.workers.dev',
  scope: 'read,activity:read_all,activity:write',
};

export const INTERVALS_CONFIG = {
  clientId: '2629',
  baseUrl: 'https://intervals.icu',
  scope: 'CALENDAR:READ,ACTIVITY:WRITE,SETTINGS:READ',
  syncDays: 7,
};

export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAFjQCT0v7zq8iALaRV41OaO6mfc5k2a8Q',
  authDomain: 'veloforge-f7720.firebaseapp.com',
  projectId: 'veloforge-f7720',
  storageBucket: 'veloforge-f7720.firebasestorage.app',
  messagingSenderId: '1074166073323',
  appId: '1:1074166073323:web:6d450b6ee1390eaa82fbae',
};

export const FEEDBACK_CONFIG = {
  repo: 'abcderic73/VeloForge',
};

export const AI_COACH_CONFIG = {
  workerUrl: 'https://veloforge-ai-coach.ericbuyscoffee.workers.dev',
  freeDailyLimit: 10,
  supporterDailyLimit: 50,
  oneTimeSupportDays: 30,
  supporterUrl: 'https://buymeacoffee.com/veloforge',
};

export const DESKTOP_CONFIG = {
  latestVersion: '1.0.3',
  windowsInstallerUrl: 'https://github.com/abcderic73/VeloForge/releases/download/desktop-win/VeloForge-Setup.exe',
  releasesUrl: 'https://github.com/abcderic73/VeloForge/releases/tag/desktop-win',
};

export { BUILTIN_WORKOUTS } from './workouts/library.js';
