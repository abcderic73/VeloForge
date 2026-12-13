// ============================================================================
// Configuration, BLE UUIDs, Zones & Built-in Workouts
// ============================================================================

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

export const DEFAULT_SETTINGS = {
  ftp: 250,
  weightKg: 75,
  maxHr: 190,
  restingHr: 55,
  wheelCircumferenceMm: 2105, // 700x25c
  powerSmoothingSec: 3,       // 1, 3, or 10
  audioCues: true,
  wakeLock: true,
  units: 'metric',            // metric (km/h) or imperial (mph)
  theme: 'dark',              // 'dark' | 'light'
  passiveDualRecord: false,   // Read-only FTMS mode for dual-recording alongside Zwift
  virtualGearPreset: 'zwift-24', // zwift-24 | sram-flat | sram-rolling | sram-climbing
  trainerDifficultyPct: 50,   // 0..100% road gradient scaling for GPX simulation
};

export const BUILTIN_WORKOUTS = [
  {
    id: 'builtin-sweet-spot-45',
    name: 'Sweet Spot 3x10',
    category: 'Sweet Spot',
    author: 'VeloForge',
    description: 'Classic aerobic efficiency builder: 3 x 10 min blocks at 88–92% FTP with 3 min recovery valleys.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.45, powerHigh: 0.75, label: 'Warmup Ramp', message: 'Spin easy and open up the legs.' },
      { type: 'steady', duration: 120, power: 0.60, label: 'Easy Spin' },
      { type: 'intervals', repeat: 3, onDuration: 600, onPower: 0.90, offDuration: 180, offPower: 0.55, label: 'Sweet Spot', message: 'Settle into a smooth 90 rpm cadence.' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.40, label: 'Cooldown', message: 'Nice work! Flush out the legs.' },
    ],
  },
  {
    id: 'builtin-vo2-4x4',
    name: 'VO2 Max 4x4',
    category: 'VO2 Max',
    author: 'VeloForge',
    description: 'High-impact aerobic ceiling session: 4 x 4 min at 115% FTP with 4 min easy recovery.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.78, label: 'Progressive Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 30, onPower: 1.10, offDuration: 60, offPower: 0.55, label: 'Openers' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Pre-Set Spin' },
      { type: 'intervals', repeat: 4, onDuration: 240, onPower: 1.15, offDuration: 240, offPower: 0.50, label: 'VO2 Effort', message: 'Breathe deep, high cadence 95+ rpm!' },
      { type: 'cooldown', duration: 300, powerLow: 0.55, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-threshold-2x15',
    name: 'FTP Threshold 2x15',
    category: 'Threshold',
    author: 'VeloForge',
    description: 'Sustained lactate threshold work: 2 x 15 min right at 98% FTP to raise sustainable climbing power.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.50, powerHigh: 0.80, label: 'Warmup' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 2, onDuration: 900, onPower: 0.98, offDuration: 300, offPower: 0.55, label: 'Threshold Block', message: 'Steady pressure on the pedals.' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-endurance-60',
    name: 'Zone 2 Aerobic Base 60',
    category: 'Endurance',
    author: 'VeloForge',
    description: '60-minute aerobic endurance ride oscillating gently through Zone 2 with brief cadence pick-ups.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.50, powerHigh: 0.65, label: 'Warmup' },
      { type: 'steady', duration: 900, power: 0.68, label: 'Endurance Z2' },
      { type: 'steady', duration: 300, power: 0.74, label: 'High Z2' },
      { type: 'steady', duration: 900, power: 0.67, label: 'Endurance Z2' },
      { type: 'steady', duration: 300, power: 0.74, label: 'High Z2' },
      { type: 'steady', duration: 600, power: 0.65, label: 'Steady Aerobic' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.45, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-hiit-30-30',
    name: '30/30 Micro-Intervals',
    category: 'Anaerobic',
    author: 'VeloForge',
    description: 'Two punchy sets of 8 x (30s @ 125% FTP / 30s @ 55% FTP) for race-ready surges and repeatability.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.45, powerHigh: 0.75, label: 'Warmup' },
      { type: 'intervals', repeat: 8, onDuration: 30, onPower: 1.25, offDuration: 30, offPower: 0.55, label: '30/30 Set 1', message: 'Snap up to power quickly!' },
      { type: 'steady', duration: 300, power: 0.52, label: 'Set Recovery' },
      { type: 'intervals', repeat: 8, onDuration: 30, onPower: 1.25, offDuration: 30, offPower: 0.55, label: '30/30 Set 2', message: 'Hold form through the final set!' },
      { type: 'cooldown', duration: 300, powerLow: 0.55, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-ramp-test',
    name: 'FTP Ramp Test',
    category: 'Test',
    author: 'VeloForge',
    description: '1-minute steps increasing by 6% FTP from 46% until exhaustion. Estimated FTP ≈ 75% of your best 1-min power.',
    builtin: true,
    blocks: [
      { type: 'steady', duration: 300, power: 0.46, label: 'Warmup', message: 'Relax and spin smoothly before steps begin.' },
      ...Array.from({ length: 18 }, (_, i) => ({
        type: 'steady',
        duration: 60,
        power: Number((0.52 + i * 0.06).toFixed(2)),
        label: `Step ${i + 1}`,
        message: i >= 10 ? 'Dig deep — stay seated as long as you can!' : '',
      })),
      { type: 'cooldown', duration: 300, powerLow: 0.45, powerHigh: 0.35, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-quick-demo',
    name: 'Quick 5-Min Test Spin',
    category: 'Recovery',
    author: 'VeloForge',
    description: 'Short 5-minute workout with warmup, 2 fast surges, and cooldown — great for testing trainer ERG response.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 60, powerLow: 0.50, powerHigh: 0.70, label: 'Quick Warmup', message: 'Checking ERG ramp response.' },
      { type: 'intervals', repeat: 2, onDuration: 45, onPower: 1.05, offDuration: 45, offPower: 0.55, label: 'ERG Check Surge' },
      { type: 'cooldown', duration: 60, powerLow: 0.65, powerHigh: 0.45, label: 'Quick Cooldown' },
    ],
  },
];
