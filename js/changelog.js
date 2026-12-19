// ============================================================================
// VeloForge Release Changelog ("What's New")
// Add new releases to the top of CHANGELOG — APP_VERSION and the unread
// notification dot update automatically across the app.
// ============================================================================

const SEEN_VERSION_KEY = 'veloforge_seen_changelog_version';

export const CHANGELOG = [
  {
    version: '1.6.0',
    date: 'Dec 18, 2026',
    title: 'Zwift Click Support, Site Feedback & Changelog',
    items: [
      {
        type: 'new',
        text: 'Native Web Bluetooth support for Zwift Click (v1 & v2) controllers — pair 1 or 2 pods in Sensors to shift virtual gears, adjust ERG workout bias, or skip intervals.',
      },
      {
        type: 'new',
        text: 'In-app Feedback & Bug Reporting (sidebar & Settings) — submit bugs, sensor issues, or feature ideas directly to our GitHub issue tracker with no GitHub account required.',
      },
      {
        type: 'new',
        text: 'Added this What’s New & Changelog viewer with automatic unread badge whenever new updates ship.',
      },
      {
        type: 'improved',
        text: 'Rides recorded using the Virtual Trainer Simulator are now tagged as Simulated and blocked from uploading to Strava to protect rider metrics and segments.',
      },
    ],
  },
  {
    version: '1.5.0',
    date: 'Dec 17, 2026',
    title: 'Cloud Accounts, Cross-Device Sync & Strava Auto-Upload',
    items: [
      {
        type: 'new',
        text: 'Free VeloForge Accounts & Firebase Cloud Sync — sign in with Google or email to sync athlete zones, custom workouts, uploaded GPX routes, and ride history across devices.',
      },
      {
        type: 'new',
        text: '1-click Strava OAuth integration with optional automatic .FIT upload on Save Ride (including Virtual Ride GPS maps for simulated routes).',
      },
      {
        type: 'improved',
        text: 'Guest Mode remains 100% offline-first via IndexedDB and seamlessly merges local rides into your account if you sign in later.',
      },
    ],
  },
  {
    version: '1.4.0',
    date: 'Dec 14, 2026',
    title: 'Real U.S. GPX Routes, Workout Filters & Virtual Speed',
    items: [
      {
        type: 'new',
        text: 'Added real-world U.S. cycling routes with category, distance, and climb filtering in the Routes view.',
      },
      {
        type: 'new',
        text: 'Expanded the built-in structured workout library with zone and duration filtering.',
      },
      {
        type: 'new',
        text: 'Added configurable Power-Based Virtual Speed calculation (ideal for Zwift Cog single-speed setups) alongside raw flywheel sensor speed.',
      },
      {
        type: 'improved',
        text: 'Added elevation tracking, elevation gain stats, and binary .FIT / .TCX ride exports with GPS & elevation support.',
      },
    ],
  },
  {
    version: '1.3.0',
    date: 'Dec 13, 2026',
    title: 'Light/Dark Themes & PWA Offline Support',
    items: [
      {
        type: 'new',
        text: 'Added Light and Dark theme toggle in the top bar.',
      },
      {
        type: 'new',
        text: 'Installable Progressive Web App (PWA) with network-first Service Worker caching for fast updates and reliable offline rides.',
      },
      {
        type: 'new',
        text: 'Core VeloForge Studio launch: FTMS smart trainers (ERG / Resistance / Sim), HR, Power Meter, Speed/Cadence sensors, Virtual Gearbox (24-speed & SRAM 2×12), Visual Workout Builder, and Built-in Virtual Trainer Simulator.',
      },
    ],
  },
];

export const APP_VERSION = CHANGELOG[0]?.version || '1.0.0';

export function hasUnreadChangelog() {
  try {
    return localStorage.getItem(SEEN_VERSION_KEY) !== APP_VERSION;
  } catch {
    return false;
  }
}

export function markChangelogSeen() {
  try {
    localStorage.setItem(SEEN_VERSION_KEY, APP_VERSION);
  } catch {
    // Ignore storage errors in private browsing
  }
}
