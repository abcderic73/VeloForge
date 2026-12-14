// ============================================================================
// VeloForge 50-Workout Structured Training Library
// Original TrainerRoad-style workouts across Recovery, Endurance, Tempo,
// Sweet Spot, Threshold & Over-Unders, VO2 Max, Anaerobic, and FTP Testing.
// ============================================================================

/**
 * Helper to build a repeating set of blocks (e.g., 3x over-under sets or 3x burst sets)
 * with a clean recovery valley between sets (omitted after the final set).
 */
function repeatSets(count, buildSetBlocks, recoverySec = 300, recoveryPower = 0.52, recLabel = 'Set Recovery') {
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push(...buildSetBlocks(i + 1, count));
    if (i < count - 1 && recoverySec > 0) {
      out.push({
        type: 'steady',
        duration: recoverySec,
        power: recoveryPower,
        label: `${recLabel} ${i + 1}/${count - 1}`,
        message: 'Spin easy, shake out your arms, and hydrate before the next set.',
      });
    }
  }
  return out;
}

/**
 * Helper to build a steady block punctuated by short bursts (e.g., Tempo/Sweet Spot Bursts).
 */
function burstBlock(segCount, baseSec, basePower, burstSec, burstPower, label, message = '') {
  const out = [];
  for (let i = 0; i < segCount; i++) {
    out.push({
      type: 'steady',
      duration: baseSec,
      power: basePower,
      label: `${label}`,
      message: i === 0 ? message : '',
    });
    out.push({
      type: 'steady',
      duration: burstSec,
      power: burstPower,
      label: `${label} Burst ${i + 1}/${segCount}`,
      message: 'Snap up out of the saddle or accelerate cadence for the surge!',
    });
  }
  return out;
}

export const BUILTIN_WORKOUTS = [
  // ==========================================================================
  // 1. RECOVERY (5 Workouts)
  // ==========================================================================
  {
    id: 'builtin-quick-demo',
    name: 'Quick 5-Min Test Spin',
    category: 'Recovery',
    level: 1.0,
    author: 'VeloForge',
    description: 'Short 5-minute workout with warmup, 2 fast surges, and cooldown — great for testing trainer ERG response.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 60, powerLow: 0.50, powerHigh: 0.70, label: 'Quick Warmup', message: 'Checking ERG ramp response.' },
      { type: 'intervals', repeat: 2, onDuration: 45, onPower: 1.05, offDuration: 45, offPower: 0.55, label: 'ERG Check Surge' },
      { type: 'cooldown', duration: 60, powerLow: 0.65, powerHigh: 0.45, label: 'Quick Cooldown' },
    ],
  },
  {
    id: 'builtin-recovery-flush-30',
    name: 'Easy Flush 30',
    category: 'Recovery',
    level: 1.5,
    author: 'VeloForge',
    description: '30-minute gentle spin at 50–55% FTP to promote blood flow and clear fatigue between hard training days.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.42, powerHigh: 0.52, label: 'Gentle Warmup', message: 'Keep resistance super light and spin comfortably at 85–90 rpm.' },
      { type: 'steady', duration: 600, power: 0.52, label: 'Active Recovery', message: 'Relax your shoulders and keep breathing effortless.' },
      { type: 'steady', duration: 600, power: 0.55, label: 'Easy Flush', message: 'Smooth circles — zero muscular strain today.' },
      { type: 'cooldown', duration: 300, powerLow: 0.50, powerHigh: 0.40, label: 'Cooldown', message: 'Great recovery spin! Your legs will thank you tomorrow.' },
    ],
  },
  {
    id: 'builtin-recovery-cadence-30',
    name: 'Cadence Drills 30',
    category: 'Recovery',
    level: 2.0,
    author: 'VeloForge',
    description: '30-minute easy recovery base at 55% FTP with 6 x 30s high-cadence spin-ups (105–115 rpm) for pedaling smoothness.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.45, powerHigh: 0.55, label: 'Easy Warmup', message: 'Warm up the legs smoothly at 85–90 rpm.' },
      { type: 'intervals', repeat: 6, onDuration: 30, onPower: 0.65, offDuration: 120, offPower: 0.52, label: 'Spin-Up Drill', message: 'Spin smoothly up to 105–115 rpm without bouncing in the saddle.' },
      { type: 'steady', duration: 300, power: 0.55, label: 'Smooth Pedaling', message: 'Focus on pulling evenly across the bottom of each stroke.' },
      { type: 'cooldown', duration: 300, powerLow: 0.52, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-recovery-coffee-45',
    name: 'Coffee Spin 45',
    category: 'Recovery',
    level: 2.2,
    author: 'VeloForge',
    description: '45-minute relaxed active recovery ride cruising gently between 50–58% FTP.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.42, powerHigh: 0.54, label: 'Easy Start', message: 'Settle in and keep effort conversational.' },
      { type: 'steady', duration: 900, power: 0.54, label: 'Recovery Spin 1', message: 'Keep cadence light and fluid around 88–92 rpm.' },
      { type: 'steady', duration: 600, power: 0.58, label: 'Gentle Lift', message: 'Slightly firmer pressure, still well inside Zone 1–2.' },
      { type: 'steady', duration: 600, power: 0.52, label: 'Recovery Spin 2' },
      { type: 'cooldown', duration: 300, powerLow: 0.50, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-recovery-openers-35',
    name: 'Pre-Race Openers 35',
    category: 'Recovery',
    level: 2.6,
    author: 'VeloForge',
    description: '35-minute pre-race tune-up: easy aerobic spin with 3 x 1 min @ 100% FTP and 3 x 15s crisp sprints to wake up fast-twitch fibers.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 480, powerLow: 0.45, powerHigh: 0.68, label: 'Progressive Warmup', message: 'Easy spin to prime the legs for tomorrow\'s event.' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Settle In' },
      { type: 'intervals', repeat: 3, onDuration: 60, onPower: 1.00, offDuration: 120, offPower: 0.55, label: 'Threshold Opener', message: 'Crisp, controlled effort right at FTP — do not overcook it.' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 3, onDuration: 15, onPower: 1.35, offDuration: 105, offPower: 0.52, label: 'Sprint Primer', message: 'Fast, snappy 15s acceleration to open up top-end snap!' },
      { type: 'cooldown', duration: 420, powerLow: 0.58, powerHigh: 0.42, label: 'Easy Cooldown', message: 'Legs primed and fresh — hydrate and rest up!' },
    ],
  },

  // ==========================================================================
  // 2. ENDURANCE (8 Workouts)
  // ==========================================================================
  {
    id: 'builtin-endurance-30',
    name: 'Aerobic Express 30',
    category: 'Endurance',
    level: 2.0,
    author: 'VeloForge',
    description: 'Time-crunched 30-minute Zone 2 ride with 20 steady minutes at 68% FTP.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.48, powerHigh: 0.66, label: 'Warmup' },
      { type: 'steady', duration: 600, power: 0.68, label: 'Steady Zone 2', message: 'Hold a comfortable 85–95 rpm cadence and breathe through the nose.' },
      { type: 'steady', duration: 600, power: 0.70, label: 'Aerobic Hold', message: 'Keep tension smooth and consistent all the way through.' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.45, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-endurance-45',
    name: 'Steady Miles 45',
    category: 'Endurance',
    level: 2.8,
    author: 'VeloForge',
    description: '45-minute rolling Zone 2 endurance session alternating gently between 65% and 72% FTP.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.48, powerHigh: 0.65, label: 'Warmup' },
      { type: 'steady', duration: 600, power: 0.66, label: 'Aerobic Cruise', message: 'Settle into relaxed endurance posture.' },
      { type: 'steady', duration: 480, power: 0.72, label: 'Upper Zone 2', message: 'Slight bump in pressure — keep cadence smooth.' },
      { type: 'steady', duration: 540, power: 0.65, label: 'Aerobic Cruise' },
      { type: 'steady', duration: 480, power: 0.72, label: 'Upper Zone 2' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.45, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-endurance-60',
    name: 'Zone 2 Aerobic Base 60',
    category: 'Endurance',
    level: 3.6,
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
    id: 'builtin-endurance-cadence-60',
    name: 'Cadence Pyramids 60',
    category: 'Endurance',
    level: 4.0,
    author: 'VeloForge',
    description: '60-minute Zone 2 ride with structured cadence blocks (85 → 95 → 105 → 80 rpm) to build neuromuscular efficiency.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.48, powerHigh: 0.66, label: 'Warmup' },
      ...repeatSets(
        2,
        (set) => [
          { type: 'steady', duration: 360, power: 0.68, label: `Set ${set}: 85 rpm Base`, message: 'Hold a steady, relaxed 85 rpm cadence.' },
          { type: 'steady', duration: 300, power: 0.70, label: `Set ${set}: 95 rpm Spin`, message: 'Lift cadence to 95 rpm with quiet upper body.' },
          { type: 'steady', duration: 180, power: 0.72, label: `Set ${set}: 105 rpm Fast`, message: 'Smooth 100–105 rpm fast spin — keep hips still!' },
          { type: 'steady', duration: 300, power: 0.70, label: `Set ${set}: 80 rpm Torque`, message: 'Drop cadence to 78–82 rpm for smooth pedal pressure.' },
          { type: 'steady', duration: 240, power: 0.66, label: `Set ${set}: Self-Selected`, message: 'Return to your natural cadence and take a drink.' },
        ],
        240,
        0.62,
        'Mid-Ride Easy Spin'
      ),
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.44, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-endurance-tempo-touch-60',
    name: 'Endurance Tempo Touch 60',
    category: 'Endurance',
    level: 4.3,
    author: 'VeloForge',
    description: '60-minute aerobic base ride at 68% FTP with 4 x 3 min gentle low-tempo lifts at 78% FTP.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.48, powerHigh: 0.66, label: 'Warmup' },
      { type: 'intervals', repeat: 4, onDuration: 180, onPower: 0.78, offDuration: 480, offPower: 0.68, label: 'Tempo Touch', message: 'Gentle lift into low Tempo — stay seated and relaxed.' },
      { type: 'steady', duration: 300, power: 0.66, label: 'Closing Base' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.45, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-endurance-75',
    name: 'Long Base 75',
    category: 'Endurance',
    level: 5.0,
    author: 'VeloForge',
    description: '75-minute aerobic foundation builder rolling smoothly between 66% and 73% FTP.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.48, powerHigh: 0.66, label: 'Warmup' },
      { type: 'steady', duration: 900, power: 0.68, label: 'Zone 2 Block 1', message: 'Keep fueling steady — aim for a sip every 10 minutes.' },
      { type: 'steady', duration: 600, power: 0.73, label: 'High Zone 2' },
      { type: 'steady', duration: 900, power: 0.66, label: 'Zone 2 Block 2', message: 'Stand for 15–20 seconds every 10 minutes to stay comfortable.' },
      { type: 'steady', duration: 600, power: 0.73, label: 'High Zone 2' },
      { type: 'steady', duration: 840, power: 0.68, label: 'Closing Endurance' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.44, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-endurance-90',
    name: 'Gran Fondo Base 90',
    category: 'Endurance',
    level: 6.2,
    author: 'VeloForge',
    description: '90-minute undulating aerobic endurance session (65–75% FTP) built for long-distance stamina and fat oxidation.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.48, powerHigh: 0.66, label: 'Warmup' },
      { type: 'steady', duration: 1080, power: 0.68, label: 'Fondo Cruise 1', message: 'Dial in a sustainable all-day rhythm.' },
      { type: 'steady', duration: 600, power: 0.75, label: 'Rolling Rise 1', message: 'Top of Zone 2 — stand briefly to relieve saddle pressure.' },
      { type: 'steady', duration: 900, power: 0.66, label: 'Fondo Cruise 2' },
      { type: 'steady', duration: 600, power: 0.75, label: 'Rolling Rise 2' },
      { type: 'steady', duration: 900, power: 0.68, label: 'Fondo Cruise 3', message: 'Keep carbs and fluids coming in!' },
      { type: 'steady', duration: 540, power: 0.72, label: 'Steady Finish' },
      { type: 'cooldown', duration: 360, powerLow: 0.60, powerHigh: 0.44, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-endurance-120',
    name: 'Century Builder 120',
    category: 'Endurance',
    level: 7.8,
    author: 'VeloForge',
    description: '2-hour indoor endurance classic: steady 65–74% FTP base punctuated by 3 x 5 min tempo efforts at 80% FTP.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 480, powerLow: 0.48, powerHigh: 0.66, label: 'Warmup', message: 'Settle in for 2 hours — keep two bottles and carbs handy.' },
      { type: 'steady', duration: 1200, power: 0.68, label: 'Hour 1 Base' },
      { type: 'steady', duration: 300, power: 0.80, label: 'Tempo Lift 1/3', message: 'Smooth 5-min Tempo effort to break up the miles.' },
      { type: 'steady', duration: 1200, power: 0.66, label: 'Steady Zone 2' },
      { type: 'steady', duration: 300, power: 0.80, label: 'Tempo Lift 2/3', message: 'Halfway mark! Hold strong posture and keep fueling.' },
      { type: 'steady', duration: 1200, power: 0.70, label: 'Hour 2 Base' },
      { type: 'steady', duration: 300, power: 0.80, label: 'Tempo Lift 3/3', message: 'Final 5-min Tempo lift — smooth and controlled.' },
      { type: 'steady', duration: 1800, power: 0.67, label: 'Final Aerobic Block', message: 'Home stretch! Stay steady through the final 30 minutes.' },
      { type: 'cooldown', duration: 420, powerLow: 0.60, powerHigh: 0.44, label: 'Cooldown', message: 'Huge 2-hour base ride complete!' },
    ],
  },

  // ==========================================================================
  // 3. TEMPO (6 Workouts)
  // ==========================================================================
  {
    id: 'builtin-tempo-intro-45',
    name: 'Tempo Intro 45',
    category: 'Tempo',
    level: 2.8,
    author: 'VeloForge',
    description: 'Approachable 45-minute aerobic strength builder: 3 x 8 min at 80% FTP with 3 min recovery valleys.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.72, label: 'Warmup' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 3, onDuration: 480, onPower: 0.80, offDuration: 180, offPower: 0.55, label: 'Tempo Block', message: 'Firm, rhythmic pressure around 85–90 rpm.' },
      { type: 'cooldown', duration: 240, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-tempo-rolling-60',
    name: 'Rolling Tempo 60',
    category: 'Tempo',
    level: 4.0,
    author: 'VeloForge',
    description: '60-minute muscular endurance staple: 3 x 12 min at 82% FTP with 4 min easy recovery.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.75, label: 'Warmup' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Pre-Set Spin' },
      { type: 'intervals', repeat: 3, onDuration: 720, onPower: 0.82, offDuration: 240, offPower: 0.55, label: 'Tempo 12m', message: 'Stay aero and keep breathing deep and rhythmic.' },
      { type: 'cooldown', duration: 240, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-tempo-bursts-60',
    name: 'Tempo Bursts 60',
    category: 'Tempo',
    level: 4.8,
    author: 'VeloForge',
    description: 'Group-ride simulator: 3 x 12 min at 80% FTP with a punchy 15s @ 120% surge every 3 minutes.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.75, label: 'Warmup' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      ...repeatSets(
        3,
        (set) => burstBlock(4, 165, 0.80, 15, 1.20, `Tempo Set ${set}`, 'Cruise at Tempo, then snap quickly up to 120% for each 15s surge!'),
        240,
        0.55,
        'Recovery'
      ),
      { type: 'cooldown', duration: 480, powerLow: 0.62, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-tempo-sustained-60',
    name: 'Sustained Tempo 60',
    category: 'Tempo',
    level: 5.2,
    author: 'VeloForge',
    description: '40 minutes of steady aerobic work: 2 x 20 min at 83% FTP with 5 min recovery between blocks.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.45, powerHigh: 0.75, label: 'Warmup' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Easy Spin' },
      { type: 'steady', duration: 1200, power: 0.83, label: 'Tempo 20m (1/2)', message: 'Settle in early — smooth, steady 88–92 rpm.' },
      { type: 'steady', duration: 300, power: 0.55, label: 'Recovery Valley', message: 'Drink up and reset for block 2.' },
      { type: 'steady', duration: 1200, power: 0.83, label: 'Tempo 20m (2/2)', message: 'Hold steady power all the way to the finish!' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-tempo-torque-60',
    name: 'Big Gear Torque 60',
    category: 'Tempo',
    level: 5.5,
    author: 'VeloForge',
    description: 'Climbing-strength session: 4 x 10 min at 84% FTP ridden at low cadence (65–75 rpm) to build pedal force.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.75, label: 'Warmup', message: 'Spin freely at 90 rpm before starting low-cadence torque work.' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 4, onDuration: 600, onPower: 0.84, offDuration: 150, offPower: 0.55, label: 'Low-Cadence Torque', message: 'Drop cadence to 65–75 rpm, engage core, and keep knees tracking straight.' },
      { type: 'cooldown', duration: 120, powerLow: 0.58, powerHigh: 0.42, label: 'Spin-Out Cooldown', message: 'Spin freely at 90+ rpm to flush out the quads.' },
    ],
  },
  {
    id: 'builtin-tempo-marathon-75',
    name: 'Tempo Marathon 75',
    category: 'Tempo',
    level: 6.6,
    author: 'VeloForge',
    description: '75-minute endurance powerhouse: 3 x 18 min at 83% FTP with 4 min recovery intervals.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.45, powerHigh: 0.75, label: 'Warmup' },
      { type: 'steady', duration: 60, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 3, onDuration: 1080, onPower: 0.83, offDuration: 240, offPower: 0.55, label: 'Tempo 18m', message: 'Long aerobic focus — keep nutrition and hydration steady.' },
      { type: 'cooldown', duration: 180, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },

  // ==========================================================================
  // 4. SWEET SPOT (9 Workouts)
  // ==========================================================================
  {
    id: 'builtin-sweet-spot-30',
    name: 'Sweet Spot Express 30',
    category: 'Sweet Spot',
    level: 2.5,
    author: 'VeloForge',
    description: 'High-efficiency 30-minute lunch session: 2 x 8 min at 88% FTP with 2 min recovery.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.45, powerHigh: 0.76, label: 'Quick Warmup' },
      { type: 'steady', duration: 60, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 2, onDuration: 480, onPower: 0.88, offDuration: 120, offPower: 0.55, label: 'Sweet Spot 8m', message: 'Max bang for your buck — lock into 88–92 rpm.' },
      { type: 'cooldown', duration: 240, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-sweet-spot-45',
    name: 'Sweet Spot 3x10',
    category: 'Sweet Spot',
    level: 3.5,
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
    id: 'builtin-sweet-spot-4x8',
    name: 'Sweet Spot 4x8',
    category: 'Sweet Spot',
    level: 3.9,
    author: 'VeloForge',
    description: '45-minute crisp Sweet Spot progression: 4 x 8 min at 90% FTP with short 2 min recovery valleys.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 300, powerLow: 0.45, powerHigh: 0.78, label: 'Warmup' },
      { type: 'steady', duration: 60, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 4, onDuration: 480, onPower: 0.90, offDuration: 120, offPower: 0.55, label: 'Sweet Spot 8m', message: 'Short recoveries keep aerobic demand high — stay smooth.' },
      { type: 'cooldown', duration: 240, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-sweet-spot-3x12',
    name: 'Sweet Spot 3x12',
    category: 'Sweet Spot',
    level: 4.6,
    author: 'VeloForge',
    description: '60-minute TrainerRoad-style staple: 3 x 12 min at 90% FTP with 4 min recovery between efforts.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.78, label: 'Progressive Warmup' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 3, onDuration: 720, onPower: 0.90, offDuration: 240, offPower: 0.55, label: 'Sweet Spot 12m', message: 'Relaxed grip, steady 88–94 rpm cadence.' },
      { type: 'cooldown', duration: 240, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-sweet-spot-4x10',
    name: 'Sweet Spot 4x10',
    category: 'Sweet Spot',
    level: 5.2,
    author: 'VeloForge',
    description: '40 minutes of total Sweet Spot in a 60-minute session: 4 x 10 min at 90% FTP with 3 min recoveries.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 240, powerLow: 0.45, powerHigh: 0.78, label: 'Warmup' },
      { type: 'steady', duration: 60, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 4, onDuration: 600, onPower: 0.90, offDuration: 180, offPower: 0.55, label: 'Sweet Spot 10m', message: 'Four solid 10-min blocks — pace your breathing early.' },
      { type: 'cooldown', duration: 180, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-sweet-spot-2x20',
    name: 'Sweet Spot 2x20',
    category: 'Sweet Spot',
    level: 5.6,
    author: 'VeloForge',
    description: 'Iconic 60-minute aerobic builder: 2 x 20 min sustained Sweet Spot at 90% FTP with 5 min recovery.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.45, powerHigh: 0.78, label: 'Progressive Warmup' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Pre-Set Spin' },
      { type: 'steady', duration: 1200, power: 0.90, label: 'Sweet Spot 20m (1/2)', message: 'Find a rhythmic groove and hold steady form.' },
      { type: 'steady', duration: 300, power: 0.55, label: 'Recovery Valley', message: 'Drink and reset — halfway through the main work!' },
      { type: 'steady', duration: 1200, power: 0.90, label: 'Sweet Spot 20m (2/2)', message: 'Stay composed through the final 5 minutes!' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-sweet-spot-bursts-60',
    name: 'Sweet Spot Bursts 60',
    category: 'Sweet Spot',
    level: 6.0,
    author: 'VeloForge',
    description: '60-minute race-pace stamina workout: 3 x 12 min at 88% FTP with 20s @ 125% surges every 3 minutes.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.78, label: 'Warmup' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      ...repeatSets(
        3,
        (set) => burstBlock(4, 160, 0.88, 20, 1.25, `SS Burst Set ${set}`, 'Hold 88% Sweet Spot, then attack each 20s surge and settle right back in!'),
        240,
        0.55,
        'Recovery'
      ),
      { type: 'cooldown', duration: 480, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-sweet-spot-3x15',
    name: 'Sweet Spot 3x15',
    category: 'Sweet Spot',
    level: 6.6,
    author: 'VeloForge',
    description: '75-minute muscular endurance builder: 3 x 15 min at 90% FTP (45 min total Sweet Spot) with 5 min recoveries.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.45, powerHigh: 0.78, label: 'Progressive Warmup' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 3, onDuration: 900, onPower: 0.90, offDuration: 300, offPower: 0.55, label: 'Sweet Spot 15m', message: 'Long sustained climbing rhythm — fuel during each recovery.' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-sweet-spot-3x20',
    name: 'Sweet Spot 3x20',
    category: 'Sweet Spot',
    level: 8.0,
    author: 'VeloForge',
    description: '90-minute flagship Sweet Spot workout: 3 x 20 min at 90% FTP (60 min in zone) with 5 min recoveries.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 480, powerLow: 0.45, powerHigh: 0.78, label: 'Warmup', message: 'Big aerobic day — fuel with carbs every 20 minutes.' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 3, onDuration: 1200, onPower: 0.90, offDuration: 300, offPower: 0.55, label: 'Sweet Spot 20m', message: 'Stay calm, relaxed shoulders, smooth 88–92 rpm.' },
      { type: 'cooldown', duration: 240, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown', message: 'Monster 3x20 Sweet Spot complete!' },
    ],
  },

  // ==========================================================================
  // 5. THRESHOLD & OVER-UNDERS (9 Workouts)
  // ==========================================================================
  {
    id: 'builtin-threshold-intro-45',
    name: 'Threshold Intro 45',
    category: 'Threshold',
    level: 3.2,
    author: 'VeloForge',
    description: '45-minute introduction to sustained FTP work: 3 x 7 min at 96% FTP with 4 min recovery valleys.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.80, label: 'Progressive Warmup' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 3, onDuration: 420, onPower: 0.96, offDuration: 240, offPower: 0.55, label: 'Threshold 7m', message: 'Smooth, controlled effort just below FTP.' },
      { type: 'cooldown', duration: 240, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-over-unders-45',
    name: 'Over-Unders Intro 45',
    category: 'Threshold',
    level: 3.8,
    author: 'VeloForge',
    description: '45-minute lactate-clearance introduction: 2 x 9 min sets alternating 2 min @ 92% and 1 min @ 105% FTP.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.45, powerHigh: 0.80, label: 'Progressive Warmup' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Easy Spin' },
      ...repeatSets(
        2,
        (set) => [
          { type: 'intervals', repeat: 3, onDuration: 120, onPower: 0.92, offDuration: 60, offPower: 1.05, label: `O/U Set ${set}`, message: 'Recover while still working at 92%, then push smoothly over FTP at 105%!' },
        ],
        300,
        0.52,
        'Set Recovery'
      ),
      { type: 'steady', duration: 420, power: 0.58, label: 'Aerobic Flush' },
      { type: 'cooldown', duration: 300, powerLow: 0.58, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-threshold-2x15',
    name: 'FTP Threshold 2x15',
    category: 'Threshold',
    level: 4.8,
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
    id: 'builtin-threshold-4x8',
    name: 'Cruise Intervals 4x8',
    category: 'Threshold',
    level: 5.0,
    author: 'VeloForge',
    description: '60-minute classic threshold cruise session: 4 x 8 min at 98% FTP with crisp 3 min recoveries.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.80, label: 'Progressive Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 30, onPower: 1.05, offDuration: 60, offPower: 0.55, label: 'Openers' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Pre-Set Spin' },
      { type: 'intervals', repeat: 4, onDuration: 480, onPower: 0.98, offDuration: 180, offPower: 0.55, label: 'Cruise 8m', message: 'Lock in steady cadence 90–95 rpm and breathe rhythmically.' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-over-unders-60',
    name: 'Classic Over-Unders 60',
    category: 'Threshold',
    level: 5.6,
    author: 'VeloForge',
    description: 'Signature 60-minute lactate shuttle workout: 3 x 9 min sets alternating 2 min @ 95% and 1 min @ 105% FTP.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.45, powerHigh: 0.80, label: 'Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 30, onPower: 1.08, offDuration: 60, offPower: 0.55, label: 'Openers' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      ...repeatSets(
        3,
        (set) => [
          { type: 'intervals', repeat: 3, onDuration: 120, onPower: 0.95, offDuration: 60, offPower: 1.05, label: `Over-Under Set ${set}`, message: 'Embrace the burn at 105%, then actively clear lactate at 95%!' },
        ],
        300,
        0.52,
        'Set Recovery'
      ),
      { type: 'cooldown', duration: 660, powerLow: 0.60, powerHigh: 0.42, label: 'Extended Cooldown' },
    ],
  },
  {
    id: 'builtin-threshold-3x12',
    name: 'Threshold 3x12',
    category: 'Threshold',
    level: 6.0,
    author: 'VeloForge',
    description: '36 minutes at threshold in 1 hour: 3 x 12 min at 98% FTP with 4 min recovery valleys.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.80, label: 'Warmup' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 3, onDuration: 720, onPower: 0.98, offDuration: 240, offPower: 0.55, label: 'Threshold 12m', message: 'Stay relaxed through the upper body and drive smoothly through the pedals.' },
      { type: 'cooldown', duration: 240, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-threshold-pyramid-60',
    name: 'Threshold Pyramid 60',
    category: 'Threshold',
    level: 6.2,
    author: 'VeloForge',
    description: 'Mentally engaging 60-minute FTP ladder: 4–6–8–6–4 min at 98–100% FTP with 3 min recoveries.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.80, label: 'Warmup' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      { type: 'steady', duration: 240, power: 0.98, label: 'Pyramid 4m (Up)', message: 'Build smoothly into threshold rhythm.' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Recovery' },
      { type: 'steady', duration: 360, power: 0.98, label: 'Pyramid 6m (Up)' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Recovery' },
      { type: 'steady', duration: 480, power: 1.00, label: 'Pyramid Peak 8m', message: 'Top of the pyramid — hold strong at 100% FTP!' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Recovery' },
      { type: 'steady', duration: 360, power: 0.98, label: 'Pyramid 6m (Down)', message: 'On the way down now — stay focused!' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Recovery' },
      { type: 'steady', duration: 240, power: 1.00, label: 'Pyramid 4m Finish', message: 'Final 4 minutes — finish strong!' },
      { type: 'cooldown', duration: 720, powerLow: 0.62, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-over-unders-sharp-60',
    name: 'Sharp Over-Unders 60',
    category: 'Threshold',
    level: 6.6,
    author: 'VeloForge',
    description: 'Punchier 60-minute over-unders: 3 x 10 min sets of 5 x (90s @ 94% / 30s @ 112%) to simulate surging climbs.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 360, powerLow: 0.45, powerHigh: 0.80, label: 'Warmup' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      ...repeatSets(
        3,
        (set) => [
          { type: 'intervals', repeat: 5, onDuration: 90, onPower: 0.94, offDuration: 30, offPower: 1.12, label: `Sharp O/U Set ${set}`, message: 'Drive hard on each 30s 112% surge, then settle immediately into 94%!' },
        ],
        300,
        0.52,
        'Set Recovery'
      ),
      { type: 'cooldown', duration: 720, powerLow: 0.60, powerHigh: 0.42, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-threshold-2x20',
    name: 'Classic FTP 2x20',
    category: 'Threshold',
    level: 7.4,
    author: 'VeloForge',
    description: 'The gold-standard threshold benchmark: 2 x 20 min right at 100% FTP with 6 min recovery between blocks.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 480, powerLow: 0.45, powerHigh: 0.82, label: 'Progressive Warmup' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Pre-Set Spin' },
      { type: 'steady', duration: 1200, power: 1.00, label: 'FTP 20m (1/2)', message: 'Benchmark effort — steady cadence, deep controlled breathing.' },
      { type: 'steady', duration: 360, power: 0.52, label: 'Recovery Valley', message: '6 minutes to spin easy, drink, and mentally lock in for #2.' },
      { type: 'steady', duration: 1200, power: 1.00, label: 'FTP 20m (2/2)', message: 'Dig deep and hold steady power to the line!' },
      { type: 'cooldown', duration: 300, powerLow: 0.60, powerHigh: 0.40, label: 'Cooldown', message: 'Elite 2x20 FTP session in the books!' },
    ],
  },

  // ==========================================================================
  // 6. VO2 MAX (7 Workouts)
  // ==========================================================================
  {
    id: 'builtin-vo2-30-15-45',
    name: 'VO2 Micro 30/15s 45',
    category: 'VO2 Max',
    level: 3.8,
    author: 'VeloForge',
    description: 'Rønnestad-style 45-minute VO2 builder: 2 sets of 10 x (30s @ 118% / 15s @ 55%) with 5 min between sets.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.45, powerHigh: 0.78, label: 'Progressive Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 30, onPower: 1.10, offDuration: 60, offPower: 0.55, label: 'Openers' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      ...repeatSets(
        2,
        (set) => [
          { type: 'intervals', repeat: 10, onDuration: 30, onPower: 1.18, offDuration: 15, offPower: 0.55, label: `30/15 Set ${set}`, message: 'Keep cadence snappy (95–100 rpm) so heart rate climbs into VO2 zone!' },
        ],
        300,
        0.50,
        'Set Recovery'
      ),
      { type: 'cooldown', duration: 780, powerLow: 0.60, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-vo2-5x3',
    name: 'VO2 5x3 Classic 60',
    category: 'VO2 Max',
    level: 4.8,
    author: 'VeloForge',
    description: '60-minute aerobic ceiling staple: 5 x 3 min at 116% FTP with equal 3 min easy recovery.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.45, powerHigh: 0.80, label: 'Progressive Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 30, onPower: 1.12, offDuration: 60, offPower: 0.55, label: 'Openers' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 5, onDuration: 180, onPower: 1.16, offDuration: 180, offPower: 0.50, label: 'VO2 3m', message: 'High cadence 95+ rpm — breathe deep and stay tall in the saddle!' },
      { type: 'steady', duration: 600, power: 0.60, label: 'Aerobic Flush' },
      { type: 'cooldown', duration: 420, powerLow: 0.58, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-vo2-4x4',
    name: 'VO2 Max 4x4',
    category: 'VO2 Max',
    level: 5.4,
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
    id: 'builtin-vo2-40-20-60',
    name: 'VO2 40/20s 60',
    category: 'VO2 Max',
    level: 5.8,
    author: 'VeloForge',
    description: 'Classic 60-minute race-speed VO2 session: 3 sets of 8 x (40s @ 120% / 20s @ 55%) with 5 min recoveries.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.45, powerHigh: 0.78, label: 'Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 30, onPower: 1.12, offDuration: 60, offPower: 0.55, label: 'Openers' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      ...repeatSets(
        3,
        (set) => [
          { type: 'intervals', repeat: 8, onDuration: 40, onPower: 1.20, offDuration: 20, offPower: 0.55, label: `40/20 Set ${set}`, message: 'Drive strong for 40s, take 20s of deep breaths, repeat!' },
        ],
        300,
        0.50,
        'Set Recovery'
      ),
      { type: 'cooldown', duration: 840, powerLow: 0.60, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-vo2-hard-start-60',
    name: 'Hard-Start VO2 60',
    category: 'VO2 Max',
    level: 6.4,
    author: 'VeloForge',
    description: 'Fast-kinetics VO2 builder: 5 x 3.5 min starting hard (45s @ 130%) to spike oxygen uptake, then holding 2m45s @ 110%.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.45, powerHigh: 0.80, label: 'Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 30, onPower: 1.15, offDuration: 60, offPower: 0.55, label: 'Openers' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      ...repeatSets(
        5,
        (set) => [
          { type: 'steady', duration: 45, power: 1.30, label: `Hard Start ${set}/5`, message: 'Attack hard for 45s to drive HR and VO2 up quickly!' },
          { type: 'steady', duration: 165, power: 1.10, label: `VO2 Hold ${set}/5`, message: 'Settle into 110% and hold high cadence — do not fade!' },
        ],
        240,
        0.50,
        'Recovery'
      ),
      { type: 'cooldown', duration: 870, powerLow: 0.60, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-vo2-float-60',
    name: 'VO2 Float Sets 60',
    category: 'VO2 Max',
    level: 6.8,
    author: 'VeloForge',
    description: 'Brutal breakaway simulator: 2 sets of 6 x (1 min @ 120% / 1 min float @ 85%) with 6 min recovery between sets.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 480, powerLow: 0.45, powerHigh: 0.80, label: 'Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 30, onPower: 1.15, offDuration: 60, offPower: 0.55, label: 'Openers' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Easy Spin' },
      ...repeatSets(
        2,
        (set) => [
          { type: 'intervals', repeat: 6, onDuration: 60, onPower: 1.20, offDuration: 60, offPower: 0.85, label: `Float Set ${set}`, message: 'Hard pull at 120%, then keep pedaling at 85% Tempo on the float!' },
        ],
        360,
        0.50,
        'Set Recovery'
      ),
      { type: 'steady', duration: 540, power: 0.62, label: 'Aerobic Flush' },
      { type: 'cooldown', duration: 420, powerLow: 0.58, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-vo2-5x4',
    name: 'VO2 Max 5x4',
    category: 'VO2 Max',
    level: 7.6,
    author: 'VeloForge',
    description: 'Advanced 60-minute VO2 Max benchmark: 5 x 4 min at 116% FTP (20 min total VO2 work) with 4 min recoveries.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.45, powerHigh: 0.80, label: 'Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 30, onPower: 1.15, offDuration: 60, offPower: 0.55, label: 'Openers' },
      { type: 'steady', duration: 120, power: 0.55, label: 'Easy Spin' },
      { type: 'intervals', repeat: 5, onDuration: 240, onPower: 1.16, offDuration: 240, offPower: 0.50, label: 'VO2 4m', message: 'Big aerobic ceiling session — keep cadence 95+ rpm and breathe!' },
      { type: 'cooldown', duration: 480, powerLow: 0.58, powerHigh: 0.40, label: 'Cooldown', message: 'Huge 5x4 VO2 Max session conquered!' },
    ],
  },

  // ==========================================================================
  // 7. ANAEROBIC (4 Workouts)
  // ==========================================================================
  {
    id: 'builtin-hiit-30-30',
    name: '30/30 Micro-Intervals',
    category: 'Anaerobic',
    level: 4.2,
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
    id: 'builtin-anaerobic-tabata-45',
    name: 'Tabata Torch 45',
    category: 'Anaerobic',
    level: 5.4,
    author: 'VeloForge',
    description: '45-minute high-intensity anaerobic punch: 3 sets of 8 x (20s @ 140% / 10s @ 45%) with 5 min recoveries.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 420, powerLow: 0.45, powerHigh: 0.78, label: 'Progressive Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 20, onPower: 1.25, offDuration: 70, offPower: 0.52, label: 'Openers' },
      { type: 'steady', duration: 120, power: 0.52, label: 'Easy Spin' },
      ...repeatSets(
        3,
        (set) => [
          { type: 'intervals', repeat: 8, onDuration: 20, onPower: 1.40, offDuration: 10, offPower: 0.45, label: `Tabata Set ${set}`, message: 'Explosive 20s attacks — spin fast and stay committed!' },
        ],
        300,
        0.48,
        'Set Recovery'
      ),
      { type: 'cooldown', duration: 660, powerLow: 0.58, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-anaerobic-1min-60',
    name: 'Anaerobic 1-Min Repeats 60',
    category: 'Anaerobic',
    level: 6.2,
    author: 'VeloForge',
    description: '60-minute anaerobic capacity builder: 2 sets of 5 x (1 min @ 130% / 2 min @ 50%) with 6 min between sets.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 480, powerLow: 0.45, powerHigh: 0.80, label: 'Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 20, onPower: 1.25, offDuration: 70, offPower: 0.52, label: 'Openers' },
      { type: 'steady', duration: 120, power: 0.52, label: 'Easy Spin' },
      ...repeatSets(
        2,
        (set) => [
          { type: 'intervals', repeat: 5, onDuration: 60, onPower: 1.30, offDuration: 120, offPower: 0.50, label: `1-Min Repeat Set ${set}`, message: 'Full 60s commitment at 130% — use the 2 min valley to fully recover.' },
        ],
        360,
        0.48,
        'Set Recovery'
      ),
      { type: 'cooldown', duration: 660, powerLow: 0.58, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },
  {
    id: 'builtin-anaerobic-ladders-60',
    name: 'Race Attack Ladders 60',
    category: 'Anaerobic',
    level: 6.6,
    author: 'VeloForge',
    description: '60-minute criterium & punchy-climb prep: 2 descending ladders (90s @ 125% → 60s @ 135% → 30s @ 150%) with full recovery.',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 480, powerLow: 0.45, powerHigh: 0.80, label: 'Warmup' },
      { type: 'intervals', repeat: 2, onDuration: 20, onPower: 1.25, offDuration: 70, offPower: 0.52, label: 'Openers' },
      { type: 'steady', duration: 180, power: 0.52, label: 'Easy Spin' },
      ...repeatSets(
        2,
        (set) => [
          { type: 'steady', duration: 90, power: 1.25, label: `Ladder ${set}: 90s Attack`, message: 'Sustained 90s breakaway effort at 125%!' },
          { type: 'steady', duration: 180, power: 0.50, label: 'Recovery' },
          { type: 'steady', duration: 60, power: 1.35, label: `Ladder ${set}: 60s Surge`, message: 'Harder now — 60s @ 135%!' },
          { type: 'steady', duration: 180, power: 0.50, label: 'Recovery' },
          { type: 'steady', duration: 30, power: 1.50, label: `Ladder ${set}: 30s Sprint`, message: 'All-out 30s kick @ 150% — finish the attack!' },
          { type: 'steady', duration: 180, power: 0.50, label: 'Recovery' },
        ],
        300,
        0.52,
        'Between-Ladder Spin'
      ),
      { type: 'steady', duration: 600, power: 0.62, label: 'Aerobic Flush' },
      { type: 'cooldown', duration: 420, powerLow: 0.58, powerHigh: 0.40, label: 'Cooldown' },
    ],
  },

  // ==========================================================================
  // 8. TEST (2 Workouts)
  // ==========================================================================
  {
    id: 'builtin-ramp-test',
    name: 'FTP Ramp Test',
    category: 'Test',
    level: null,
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
    id: 'builtin-ftp-20min-test',
    name: 'Classic 20-Min FTP Test',
    category: 'Test',
    level: null,
    author: 'VeloForge',
    description: 'Classic Allen & Coggan 20-minute FTP protocol: warmup, openers, 5-min blowout @ 110%, recovery, then 20-min all-out Free Ride (FTP = 95% of 20-min avg power).',
    builtin: true,
    blocks: [
      { type: 'warmup', duration: 600, powerLow: 0.45, powerHigh: 0.68, label: 'Warmup Ramp', message: 'Gradual warmup — stay relaxed and save your legs.' },
      { type: 'intervals', repeat: 3, onDuration: 60, onPower: 0.95, offDuration: 60, offPower: 0.55, label: 'Fast-Pedal Openers', message: '100+ rpm smooth spin to wake up the legs.' },
      { type: 'steady', duration: 180, power: 0.55, label: 'Easy Spin' },
      { type: 'steady', duration: 300, power: 1.10, label: '5-Min Blowout', message: 'Hard 5-min clearing effort to drain anaerobic reserve before the 20-min test.' },
      { type: 'steady', duration: 480, power: 0.52, label: 'Pre-Test Recovery', message: '8 minutes easy — hydrate, towel off, and prepare to shift gears for the 20-min Free Ride.' },
      { type: 'freeride', duration: 1200, label: '20-Min FTP Test (All-Out)', message: 'ERG paused! Pace smoothly for the first 10 min, then empty the tank. Your FTP ≈ 95% of avg watts.' },
      { type: 'cooldown', duration: 480, powerLow: 0.55, powerHigh: 0.38, label: 'Cooldown', message: 'Awesome effort! Multiply your 20-min average power by 0.95 to update your FTP in Settings.' },
    ],
  },
];
