// ============================================================================
// VeloForge Release Changelog ("What's New") + Live GitHub Commits Feed
// Automatically pulls recent commits pushed to main from GitHub's public API
// (with local caching & offline fallback) alongside curated release highlights.
// ============================================================================

import { FEEDBACK_CONFIG } from './config.js';

const SEEN_VERSION_KEY = 'veloforge_seen_changelog_version';
const SEEN_SHA_KEY = 'veloforge_seen_changelog_sha';
const CACHE_KEY = 'veloforge_changelog_commits_cache';
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes (stays well under GitHub's 60 req/hr limit)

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
        text: 'Added this What’s New & Changelog viewer with automatic live updates from GitHub commits.',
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

function getRepo() {
  return FEEDBACK_CONFIG?.repo || 'abcderic73/VeloForge';
}

export function getGitHubCommitsUrl() {
  return `https://github.com/${getRepo()}/commits/main`;
}

function classifyCommit(message) {
  const m = message.trim();
  if (/^(fix|bug|block|prevent|resolve|patch)\b|^fix(\(.+\))?:/i.test(m)) return 'fix';
  if (/^(add|create|implement|introduce|launch|support)\b|^feat(\(.+\))?:/i.test(m)) return 'new';
  return 'improved';
}

function cleanCommitTitle(rawMessage) {
  const firstLine = String(rawMessage || '').split('\n')[0].trim();
  // Strip optional conventional-commit prefixes like "feat: " or "fix(ble): "
  return firstLine.replace(/^(feat|fix|chore|refactor|perf|style|docs)(\([^)]+\))?:\s*/i, '');
}

function formatCommitDate(isoDate) {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return 'Recent';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function readCachedCommits() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.commits)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveCachedCommits(commits) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), commits }));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Fetch the latest commits pushed to main from GitHub's public REST API.
 * Uses a 10-minute localStorage cache and falls back cleanly when offline.
 */
export async function fetchRecentCommits({ force = false } = {}) {
  const cached = readCachedCommits();
  if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { commits: cached.commits, fromCache: true, fetchedAt: cached.fetchedAt };
  }

  try {
    const url = `https://api.github.com/repos/${getRepo()}/commits?sha=main&per_page=30`;
    const res = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }
    const rawList = await res.json();
    const commits = (Array.isArray(rawList) ? rawList : [])
      .map((item) => {
        const rawMsg = item?.commit?.message || '';
        const title = cleanCommitTitle(rawMsg);
        return {
          sha: String(item?.sha || '').slice(0, 7),
          fullSha: String(item?.sha || ''),
          title,
          type: classifyCommit(rawMsg),
          dateIso: item?.commit?.author?.date || item?.commit?.committer?.date || '',
          dateLabel: formatCommitDate(item?.commit?.author?.date || item?.commit?.committer?.date || ''),
          url: item?.html_url || getGitHubCommitsUrl(),
        };
      })
      // Hide automatic merge commits so the feed reads cleanly for riders
      .filter((c) => c.title && !/^Merge (branch|pull request|remote-tracking)\b/i.test(c.title));

    saveCachedCommits(commits);
    return { commits, fromCache: false, fetchedAt: Date.now() };
  } catch (err) {
    if (cached?.commits?.length) {
      return { commits: cached.commits, fromCache: true, stale: true, fetchedAt: cached.fetchedAt, error: err.message };
    }
    throw err;
  }
}

/**
 * Group flat commits array into date sections for rendering.
 */
export function groupCommitsByDate(commits = []) {
  const groups = [];
  const map = new Map();
  for (const c of commits) {
    const key = c.dateLabel || 'Recent';
    if (!map.has(key)) {
      const grp = { date: key, items: [] };
      map.set(key, grp);
      groups.push(grp);
    }
    map.get(key).items.push(c);
  }
  return groups;
}

export function getLatestCachedCommitSha() {
  const cached = readCachedCommits();
  return cached?.commits?.[0]?.fullSha || null;
}

export function hasUnreadChangelog() {
  try {
    if (localStorage.getItem(SEEN_VERSION_KEY) !== APP_VERSION) return true;
    const latestSha = getLatestCachedCommitSha();
    const seenSha = localStorage.getItem(SEEN_SHA_KEY);
    if (latestSha && seenSha && latestSha !== seenSha) return true;
    return false;
  } catch {
    return false;
  }
}

export function markChangelogSeen(latestSha = getLatestCachedCommitSha()) {
  try {
    localStorage.setItem(SEEN_VERSION_KEY, APP_VERSION);
    if (latestSha) {
      localStorage.setItem(SEEN_SHA_KEY, latestSha);
    }
  } catch {
    // Ignore storage errors in private browsing
  }
}
