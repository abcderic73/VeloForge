// ============================================================================
// Virtual Shifting Gearbox (Zwift 24-Speed Sequential + SRAM AXS 2x12 Presets)
// Designed for single-speed / Zwift Cog setups on FTMS smart trainers
// ============================================================================

import { FEATURES } from '../config.js';

// Classic velodrome fixed-gear setups (chainring × cog -> gear inches on 27" wheel)
const TRACK_FIXED_GEARS = [
  { ring: 48, cog: 16 }, // 81.0"  (Warmup / Spin)
  { ring: 49, cog: 15 }, // 88.2"  (Endurance / Cadence)
  { ring: 50, cog: 15 }, // 90.0"  (Junior / Tempo)
  { ring: 52, cog: 15 }, // 93.6"  (Scratch / Points)
  { ring: 53, cog: 15 }, // 95.4"  (Fast Bunch)
  { ring: 54, cog: 15 }, // 97.2"  (Team Pursuit)
  { ring: 54, cog: 14 }, // 104.1" (Kilo / Sprint)
  { ring: 56, cog: 14 }, // 108.0" (Elite Pursuit)
  { ring: 58, cog: 14 }, // 111.9" (Hour Record)
  { ring: 60, cog: 14 }, // 115.7" (Aguascalientes Record)
  { ring: 62, cog: 14 }, // 119.6" (Flying 200m)
  { ring: 64, cog: 13 }, // 132.9" (World Record Big Gear)
];

// Zwift-style 24-speed sequential ratios (Gear 1 = 0.75 climbing -> Gear 24 = 5.49 sprint)
const ZWIFT_24_RATIOS = [
  0.75, 0.87, 0.99, 1.11, 1.23, 1.38, 1.53, 1.68,
  1.86, 2.04, 2.22, 2.40, 2.61, 2.82, 3.03, 3.24,
  3.49, 3.74, 3.99, 4.24, 4.54, 4.84, 5.14, 5.49,
];

export const GEARBOX_PRESETS = {
  'zwift-24': {
    id: 'zwift-24',
    name: '24-Speed Sequential',
    shortName: '24-Speed',
    style: 'sequential',
    subtitle: 'Zwift-style 1–24 linear virtual gearbox (0.75 – 5.49)',
    ratios: ZWIFT_24_RATIOS,
    defaultGearIndex: 11, // Gear 12 (ratio 2.40)
  },
  'sram-flat': {
    id: 'sram-flat',
    name: 'SRAM Flat (50/37 × 10–28)',
    shortName: 'SRAM Flat',
    style: 'sram',
    subtitle: 'SRAM AXS 2×12 Flat/Race • 50/37T rings, 10–28T cassette',
    chainrings: [37, 50],
    // Ordered easiest (index 0) -> hardest (index 11)
    cassette: [28, 24, 21, 19, 17, 16, 15, 14, 13, 12, 11, 10],
    defaultFront: 1, // 50T
    defaultRear: 3,  // 19T (50x19 = 2.63)
  },
  'sram-rolling': {
    id: 'sram-rolling',
    name: 'SRAM Rolling (48/35 × 10–33)',
    shortName: 'SRAM Rolling',
    style: 'sram',
    subtitle: 'SRAM AXS 2×12 All-Round • 48/35T rings, 10–33T cassette',
    chainrings: [35, 48],
    cassette: [33, 28, 24, 21, 19, 17, 15, 14, 13, 12, 11, 10],
    defaultFront: 1, // 48T
    defaultRear: 4,  // 19T (48x19 = 2.53)
  },
  'sram-climbing': {
    id: 'sram-climbing',
    name: 'SRAM Climbing (46/33 × 10–36)',
    shortName: 'SRAM Climb',
    style: 'sram',
    subtitle: 'SRAM AXS 2×12 Mountain • 46/33T rings, 10–36T cassette (0.92 min)',
    chainrings: [33, 46],
    cassette: [36, 32, 28, 24, 21, 19, 17, 15, 13, 12, 11, 10],
    defaultFront: 0, // 33T
    defaultRear: 6,  // 17T (33x17 = 1.94)
  },
  'physical': {
    id: 'physical',
    name: 'Physical Cassette / Riser (No Virtual Shift)',
    shortName: 'Cassette / Riser',
    style: 'physical',
    subtitle: 'Pure road gradient (0% virtual shift offset) — ideal for Wahoo KICKR CLIMB, Elite Rizer & real shifting',
  },
  ...(FEATURES.velodrome ? {
    'track-fixed': {
      id: 'track-fixed',
      name: 'Velodrome Fixed Gear (Gear Inches)',
      shortName: 'Track Fixed',
      style: 'track',
      subtitle: 'Real track chainring × cog ratios from 48×16 (81") up to 64×13 (133")',
      gears: TRACK_FIXED_GEARS,
      defaultGearIndex: 4, // 53×15 (95.4")
    },
  } : {}),
};

// Baseline physical ratio of a typical Zwift Cog single-speed setup (~36x14 or 42x17 ≈ 2.50)
const BASELINE_RATIO = 2.50;

export class VirtualGearbox {
  constructor(initialPresetId = 'zwift-24') {
    this.presetId = GEARBOX_PRESETS[initialPresetId] ? initialPresetId : 'zwift-24';
    this.seqIndex = 11;
    this.frontIndex = 1; // 0 = small ring, 1 = big ring
    this.rearIndex = 4;  // 0 = biggest/easiest cog, 11 = smallest/hardest cog
    this.setPreset(this.presetId);
  }

  get preset() {
    return GEARBOX_PRESETS[this.presetId] || GEARBOX_PRESETS['zwift-24'];
  }

  setPreset(presetId) {
    const p = GEARBOX_PRESETS[presetId] || GEARBOX_PRESETS['zwift-24'];
    this.presetId = p.id;
    if (p.style === 'sequential' || p.style === 'track') {
      this.seqIndex = p.defaultGearIndex;
    } else if (p.style === 'sram') {
      this.frontIndex = p.defaultFront;
      this.rearIndex = p.defaultRear;
    }
    return this.getState();
  }

  shiftUp() {
    const p = this.preset;
    if (p.style === 'physical') return false;
    if (p.style === 'sequential' || p.style === 'track') {
      const len = p.style === 'track' ? p.gears.length : p.ratios.length;
      if (this.seqIndex < len - 1) {
        this.seqIndex += 1;
        return true;
      }
      return false;
    }

    // SRAM 2x12: shift rear harder; if near bottom cog on small ring, auto-shift to big ring (SRAM Sequential Assist)
    if (this.rearIndex < p.cassette.length - 1) {
      // Avoid extreme small-small cross-chaining (last 2 cogs on small ring): auto bump to big ring!
      if (this.frontIndex === 0 && this.rearIndex >= p.cassette.length - 3) {
        this.frontIndex = 1;
        this.rearIndex = Math.max(0, this.rearIndex - 2);
        return true;
      }
      this.rearIndex += 1;
      return true;
    }
    if (this.frontIndex === 0) {
      this.frontIndex = 1;
      this.rearIndex = Math.max(0, this.rearIndex - 2);
      return true;
    }
    return false;
  }

  shiftDown() {
    const p = this.preset;
    if (p.style === 'physical') return false;
    if (p.style === 'sequential' || p.style === 'track') {
      if (this.seqIndex > 0) {
        this.seqIndex -= 1;
        return true;
      }
      return false;
    }

    // SRAM 2x12: shift rear easier; avoid extreme big-big cross-chaining by dropping to small ring
    if (this.rearIndex > 0) {
      if (this.frontIndex === 1 && this.rearIndex <= 2) {
        this.frontIndex = 0;
        this.rearIndex = Math.min(p.cassette.length - 1, this.rearIndex + 2);
        return true;
      }
      this.rearIndex -= 1;
      return true;
    }
    if (this.frontIndex === 1) {
      this.frontIndex = 0;
      this.rearIndex = Math.min(p.cassette.length - 1, this.rearIndex + 2);
      return true;
    }
    return false;
  }

  /**
   * Manual SRAM eTap front chainring shift (with 1-cog compensating shift for smooth cadence)
   */
  toggleFrontRing() {
    const p = this.preset;
    if (p.style !== 'sram') return false;
    if (this.frontIndex === 1) {
      this.frontIndex = 0;
      this.rearIndex = Math.min(p.cassette.length - 1, this.rearIndex + 2);
    } else {
      this.frontIndex = 1;
      this.rearIndex = Math.max(0, this.rearIndex - 2);
    }
    return true;
  }

  getRatio() {
    const p = this.preset;
    if (p.style === 'physical') {
      return BASELINE_RATIO;
    }
    if (p.style === 'track') {
      const g = p.gears[this.seqIndex] || p.gears[0];
      return g.ring / g.cog;
    }
    if (p.style === 'sequential') {
      return p.ratios[this.seqIndex];
    }
    const ring = p.chainrings[this.frontIndex];
    const cog = p.cassette[this.rearIndex];
    return ring / cog;
  }

  /**
   * Equivalent FTMS Sim Grade offset (%) for a single-speed Zwift Cog trainer.
   * Easier virtual gear -> negative grade relief; harder virtual gear -> positive torque resistance.
   * Returns 0% in Physical Cassette / Riser mode so trainers & front risers follow true road gradient.
   */
  getGradeOffsetPct() {
    if (this.preset.style === 'physical') return 0;
    const ratio = this.getRatio();
    // 6.5 * ln(R / 2.50): gives ~ -7.8% relief at 0.75 up to +5.1% resistance at 5.49
    return Number((6.5 * Math.log(ratio / BASELINE_RATIO)).toFixed(2));
  }

  getState() {
    const p = this.preset;
    const ratio = this.getRatio();
    const gradeOffsetPct = this.getGradeOffsetPct();

    if (p.style === 'physical') {
      return {
        presetId: p.id,
        presetName: p.name,
        shortName: p.shortName,
        style: 'physical',
        gearNumber: 0,
        maxGear: 0,
        primaryLabel: 'Real Shifting',
        secondaryLabel: 'Pure Road Grade • Riser Sync',
        ratio: Number(ratio.toFixed(2)),
        gradeOffsetPct: 0,
        frontRing: null,
        rearCog: null,
        rearPosition: 0,
        rearCount: 0,
      };
    }

    if (p.style === 'track') {
      const g = p.gears[this.seqIndex] || p.gears[0];
      const gearInches = Number((ratio * 27).toFixed(1));
      return {
        presetId: p.id,
        presetName: p.name,
        shortName: p.shortName,
        style: 'track',
        gearNumber: this.seqIndex + 1,
        maxGear: p.gears.length,
        primaryLabel: `${g.ring} × ${g.cog}T`,
        secondaryLabel: `${gearInches}" • Track Gear ${this.seqIndex + 1}/${p.gears.length}`,
        ratio: Number(ratio.toFixed(2)),
        gearInches,
        gradeOffsetPct,
        frontRing: g.ring,
        rearCog: g.cog,
        rearPosition: this.seqIndex + 1,
        rearCount: p.gears.length,
      };
    }

    if (p.style === 'sequential') {
      return {
        presetId: p.id,
        presetName: p.name,
        shortName: p.shortName,
        style: 'sequential',
        gearNumber: this.seqIndex + 1,
        maxGear: p.ratios.length,
        primaryLabel: `Gear ${this.seqIndex + 1}`,
        secondaryLabel: `of ${p.ratios.length}`,
        ratio: Number(ratio.toFixed(2)),
        gradeOffsetPct,
        frontRing: null,
        rearCog: null,
        rearPosition: this.seqIndex + 1,
        rearCount: p.ratios.length,
      };
    }

    const frontRing = p.chainrings[this.frontIndex];
    const rearCog = p.cassette[this.rearIndex];
    return {
      presetId: p.id,
      presetName: p.name,
      shortName: p.shortName,
      style: 'sram',
      gearNumber: this.rearIndex + 1,
      maxGear: p.cassette.length,
      primaryLabel: `${frontRing} × ${rearCog}T`,
      secondaryLabel: `${this.frontIndex === 1 ? 'Big Ring' : 'Small Ring'} • Cog ${this.rearIndex + 1}/12`,
      ratio: Number(ratio.toFixed(2)),
      gradeOffsetPct,
      frontRing,
      rearCog,
      frontIndex: this.frontIndex,
      rearIndex: this.rearIndex,
      chainrings: p.chainrings,
      cassette: p.cassette,
      rearPosition: this.rearIndex + 1,
      rearCount: p.cassette.length,
    };
  }
}
