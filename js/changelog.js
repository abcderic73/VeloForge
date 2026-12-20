// ============================================================================
// VeloForge Release Highlights ("What's New")
// Automatically syncs published GitHub Releases from abcderic73/VeloForge so
// internal/dev commits never clutter the user-facing changelog. Falls back
// seamlessly to the built-in release highlights below when offline.
// ============================================================================

import { FEEDBACK_CONFIG } from './config.js';

const SEEN_VERSION_KEY = 'veloforge_seen_changelog_version';
const CACHE_KEY = 'veloforge_releases_cache_v1';
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export const BUILTIN_RELEASES = [
  {
    version: '1.6.0',
    date: 'Dec 18, 2026',
    title: 'Zwift Click Support, Site Feedback & Fair Strava Uploads',
    items: [
      {
        type: 'new',
        text: 'Native Web Bluetooth support for Zwift Click (v1 & v2) controllers — pair 1 or 2 pods in Sensors to shift virtual gears, adjust ERG workout bias, or skip intervals.',
      },
      {
        type: 'new',
        text: 'In-app Feedback & Bug Reporting (sidebar & Settings) — report bugs, sensor quirks, or feature ideas without needing a GitHub account.',
      },
      {
        type: 'improved',
        text: 'Rides recorded with the Virtual Trainer Simulator are now tagged as Simulated and blocked from uploading to Strava to protect rider metrics and segments.',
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

function getRepo() {
  return FEEDBACK_CONFIG?.repo || 'abcderic73/VeloForge';
}

export function getGitHubReleasesUrl() {
  return `https://github.com/${getRepo()}/releases`;
}

function normalizeVersion(tag = '') {
  return String(tag).trim().replace(/^v/i, '');
}

function formatDate(isoDate) {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return 'Recent';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function classifyItem(text, sectionHint = null) {
  const t = text.trim();
  if (/^(new|feature|added)\s*[:\-–]/i.test(t)) return 'new';
  if (/^(fix|fixed|bug|bugfix)\s*[:\-–]/i.test(t)) return 'fix';
  if (/^(improved|improvement|update|updated|changed)\s*[:\-–]/i.test(t)) return 'improved';
  if (sectionHint) return sectionHint;
  if (/^(fix|fixed|block|prevent|resolve|patch)\b/i.test(t)) return 'fix';
  if (/^(add|added|new|introduce|support|launch)\b/i.test(t)) return 'new';
  return 'improved';
}

function stripInlineMarkdown(s) {
  return String(s || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // [label](url) -> label
    .replace(/[*_`~]/g, '')                  // bold / italic / code ticks
    .replace(/^(new|feature|fix|fixed|bug|bugfix|improved|improvement|updated|changed)\s*[:\-–]\s*/i, '')
    .trim();
}

/**
 * Parse a GitHub Release Markdown body into clean rider-facing bullet items.
 * Supports section headings (### New, ### Fixes, ### Improvements) and bullet lists.
 */
function parseReleaseBody(body = '') {
  const lines = String(body || '').split(/\r?\n/);
  const items = [];
  let sectionHint = null;
  let customDate = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Optional custom date override in a GitHub Release body (e.g. "Date: Dec 13, 2026")
    const dateMatch = line.match(/^[*_]{0,2}(?:release\s+date|released|date)[*_]{0,2}\s*:\s*[*_]{0,2}(.+?)[*_]{0,2}$/i);
    if (dateMatch) {
      customDate = dateMatch[1].trim();
      continue;
    }

    // Track Markdown section headers for smart tagging
    if (/^#{1,4}\s+/.test(line)) {
      const heading = line.replace(/^#{1,4}\s+/, '').toLowerCase();
      if (/fix|bug/.test(heading)) sectionHint = 'fix';
      else if (/new|feature|highlight/.test(heading)) sectionHint = 'new';
      else if (/improv|chang|enhanc|update/.test(heading)) sectionHint = 'improved';
      else sectionHint = null;
      continue;
    }

    // Skip GitHub auto-generated "Full Changelog: https://..." footer lines
    if (/^\*{0,2}full changelog\*{0,2}:/i.test(line)) continue;

    // Bullet item (- , * , • )
    if (/^[-*•]\s+/.test(line)) {
      const rawText = line.replace(/^[-*•]\s+/, '').trim();
      const type = classifyItem(rawText, sectionHint);
      const text = stripInlineMarkdown(rawText);
      if (text) items.push({ type, text });
    }
  }

  // If the release body was a short plain paragraph without bullets, use it as a single item
  if (items.length === 0) {
    const plain = stripInlineMarkdown(
      lines.filter((l) => l.trim() && !/^\*{0,2}full changelog\*{0,2}:/i.test(l.trim())).join(' ')
    );
    if (plain) {
      items.push({ type: classifyItem(plain), text: plain });
    }
  }

  return { items, customDate };
}

function readCachedReleases() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.releases)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveCachedReleases(releases) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), releases }));
  } catch {
    // Ignore storage quota errors
  }
}

function compareSemverDesc(aVer, bVer) {
  const a = normalizeVersion(aVer).split('.').map((n) => parseInt(n, 10) || 0);
  const b = normalizeVersion(bVer).split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (b[i] || 0) - (a[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Merge live GitHub Releases with built-in fallback highlights (deduped by version,
 * sorted newest version first so backfilling older releases on GitHub never alters order).
 */
function mergeReleases(remoteReleases = []) {
  const builtinByVer = new Map(
    BUILTIN_RELEASES.map((b) => [normalizeVersion(b.version), b])
  );
  const seen = new Set();
  const merged = [];

  for (const r of remoteReleases) {
    const ver = normalizeVersion(r.version);
    if (!ver || seen.has(ver)) continue;
    seen.add(ver);
    const builtin = builtinByVer.get(ver);
    // Preserve true historical dates for backfilled releases unless an explicit customDate was set
    const displayDate = r.customDate || builtin?.date || r.date;
    merged.push({ ...r, version: ver, date: displayDate });
  }

  for (const b of BUILTIN_RELEASES) {
    const ver = normalizeVersion(b.version);
    if (seen.has(ver)) continue;
    seen.add(ver);
    merged.push({ ...b, version: ver });
  }

  merged.sort((a, b) => compareSemverDesc(a.version, b.version));
  return merged;
}

/**
 * Return the best currently available release highlights synchronously
 * (cached GitHub Releases merged with built-in highlights).
 */
export function getReleases() {
  const cached = readCachedReleases();
  return mergeReleases(cached?.releases || []);
}

export function getLatestVersion() {
  return getReleases()[0]?.version || BUILTIN_RELEASES[0]?.version || '1.0.0';
}

/**
 * Fetch published GitHub Releases (excluding drafts & pre-releases) and merge
 * them on top of built-in highlights. Cached for 10 minutes in localStorage.
 */
export async function fetchReleases({ force = false } = {}) {
  const cached = readCachedReleases();
  if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { releases: mergeReleases(cached.releases), fromCache: true };
  }

  try {
    const url = `https://api.github.com/repos/${getRepo()}/releases?per_page=15`;
    const res = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }
    const raw = await res.json();
    const remote = (Array.isArray(raw) ? raw : [])
      .filter((r) => r && !r.draft && !r.prerelease && !/^desktop-/i.test(String(r.tag_name || '')))
      .map((r) => {
        const version = normalizeVersion(r.tag_name || r.name || '');
        const { items, customDate } = parseReleaseBody(r.body || '');
        return {
          version,
          date: customDate || formatDate(r.published_at || r.created_at),
          customDate: customDate || null,
          title: (r.name || `Release v${version}`).replace(/^v?\d+\.\d+(\.\d+)?\s*[-–:]\s*/i, '').trim() || `Release v${version}`,
          items: items.length ? items : [{ type: 'improved', text: 'General updates and improvements.' }],
          url: r.html_url || getGitHubReleasesUrl(),
          fromGitHub: true,
        };
      })
      .filter((r) => r.version);

    saveCachedReleases(remote);
    return { releases: mergeReleases(remote), fromCache: false };
  } catch (err) {
    return { releases: getReleases(), fromCache: true, error: err?.message || 'Offline' };
  }
}

export function hasUnreadChangelog() {
  try {
    return localStorage.getItem(SEEN_VERSION_KEY) !== getLatestVersion();
  } catch {
    return false;
  }
}

export function markChangelogSeen(version = getLatestVersion()) {
  try {
    if (version) localStorage.setItem(SEEN_VERSION_KEY, normalizeVersion(version));
  } catch {
    // Ignore storage errors in private browsing
  }
}
