// ============================================================================
// Site Feedback & Bug Reporting Integration (Firebase Firestore -> GitHub Issues)
// Saves reports from both guests and signed-in riders into Firestore (/feedback).
// A scheduled GitHub Action (.github/workflows/sync-feedback.yml) automatically
// publishes each report to GitHub Issues without requiring riders to have a
// GitHub account, while keeping optional reply emails private in Firebase.
// ============================================================================

import { FEEDBACK_CONFIG } from '../config.js';

export const FEEDBACK_CATEGORIES = [
  {
    id: 'bug',
    icon: '🐛',
    label: 'Bug Report',
    githubLabel: 'bug',
    titlePlaceholder: 'e.g. ERG wattage stops updating after pausing a workout',
    descPlaceholder: 'What happened, what did you expect to happen, and how can we reproduce it?',
    defaultDiagnostics: true,
  },
  {
    id: 'feature',
    icon: '💡',
    label: 'Feature Idea',
    githubLabel: 'enhancement',
    titlePlaceholder: 'e.g. Support Zwift Click virtual shifting controllers',
    descPlaceholder: 'Describe the feature you would love to see and how you would use it on rides.',
    defaultDiagnostics: false,
  },
  {
    id: 'sensor',
    icon: '📡',
    label: 'Sensor / Trainer',
    githubLabel: 'sensor',
    titlePlaceholder: 'e.g. Wahoo KICKR Core cadence reads 0 rpm on Windows Chrome',
    descPlaceholder: 'Tell us your trainer/sensor model, OS, browser, and what happens when pairing or riding.',
    defaultDiagnostics: true,
  },
  {
    id: 'general',
    icon: '💬',
    label: 'General',
    githubLabel: 'feedback',
    titlePlaceholder: 'e.g. Love the route simulator — quick suggestion on the HUD',
    descPlaceholder: 'Share any thoughts, praise, questions, or ideas to make VeloForge better.',
    defaultDiagnostics: false,
  },
];

export function getCategoryMeta(id) {
  return FEEDBACK_CATEGORIES.find((c) => c.id === id) || FEEDBACK_CATEGORIES[0];
}

export function getGitHubIssuesUrl() {
  const repo = FEEDBACK_CONFIG?.repo || 'abcderic73/VeloForge';
  return `https://github.com/${repo}/issues`;
}

/**
 * Collect safe, non-sensitive environment & sensor diagnostics for troubleshooting.
 * Never includes tokens, passwords, emails, or personal ride telemetry.
 */
export function collectDiagnostics(app, { includeBleLogs = false } = {}) {
  const status = app?.devices?.getStatus ? app.devices.getStatus() : null;
  const connectedSensors = [];
  if (status) {
    if (status.trainer?.connected) {
      connectedSensors.push(`Trainer: ${status.trainer.name}${status.passiveMode ? ' (Passive)' : ''}`);
    }
    if (status.hr?.connected) connectedSensors.push(`HR: ${status.hr.name}`);
    if (status.power?.connected) connectedSensors.push(`Power: ${status.power.name}`);
    if (status.csc?.connected) connectedSensors.push(`CSC: ${status.csc.name}`);
  }

  const ua = navigator.userAgent || 'Unknown';
  const isPwa = Boolean(
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    window.navigator.standalone
  );

  const diag = {
    url: `${window.location.origin}${window.location.pathname}`,
    view: app?.currentView || 'unknown',
    theme: app?.settings?.theme || 'dark',
    pwaStandalone: isPwa,
    webBluetooth: Boolean(navigator.bluetooth),
    viewport: `${window.innerWidth}×${window.innerHeight}`,
    platform: navigator.userAgentData?.platform || navigator.platform || 'Unknown',
    userAgent: ua,
    simulatorRunning: Boolean(status?.simulatorRunning),
    connectedSensors: connectedSensors.length ? connectedSensors : ['None'],
    signedIn: Boolean(app?.cloud?.isSignedIn),
  };

  if (includeBleLogs && Array.isArray(app?.devices?.bleLogs) && app.devices.bleLogs.length > 0) {
    diag.recentBleLogs = app.devices.bleLogs.slice(-12);
  }

  return diag;
}

/**
 * Format diagnostics into a readable text preview for the modal.
 */
export function formatDiagnosticsPreview(diag) {
  if (!diag) return '';
  const lines = [
    `Page: ${diag.url} (view: ${diag.view})`,
    `Platform: ${diag.platform} • Viewport: ${diag.viewport} • PWA: ${diag.pwaStandalone ? 'Yes' : 'No'}`,
    `Web Bluetooth: ${diag.webBluetooth ? 'Supported' : 'Unavailable'} • Simulator: ${diag.simulatorRunning ? 'Running' : 'Off'}`,
    `Connected Sensors: ${(diag.connectedSensors || ['None']).join(', ')}`,
    `Browser: ${diag.userAgent}`,
  ];
  if (Array.isArray(diag.recentBleLogs) && diag.recentBleLogs.length > 0) {
    lines.push('', 'Recent BLE Log:', ...diag.recentBleLogs);
  }
  return lines.join('\n');
}

/**
 * Build a pre-filled GitHub New Issue URL as an optional fallback if offline.
 */
export function buildGitHubIssueUrl({ category, title, description, diagnostics }) {
  const repo = FEEDBACK_CONFIG?.repo || 'abcderic73/VeloForge';
  const meta = getCategoryMeta(category);
  const parts = [description?.trim() || ''];
  if (diagnostics) {
    parts.push(
      '',
      '---',
      '### Technical Diagnostics',
      '```text',
      formatDiagnosticsPreview(diagnostics),
      '```'
    );
  }
  const params = new URLSearchParams({
    title: title ? `[${meta.label}] ${title.trim()}` : '',
    body: parts.join('\n').trim(),
    labels: meta.githubLabel,
  });
  return `https://github.com/${repo}/issues/new?${params.toString()}`;
}

/**
 * Submit feedback directly to Firebase Firestore (/feedback).
 * GitHub Actions picks up unsynced docs automatically and creates GitHub Issues
 * while keeping the rider's optional reply email private in Firestore.
 */
export async function submitFeedback({
  category,
  title,
  description,
  contactEmail = '',
  reporterName = '',
  includeDiagnostics = false,
  diagnostics = null,
  honeypot = '',
  cloud = null,
}) {
  const cleanTitle = String(title || '').trim();
  const cleanDesc = String(description || '').trim();
  const cleanEmail = String(contactEmail || '').trim();
  const cleanName = String(reporterName || '').trim();

  if (!cleanTitle) throw new Error('Please enter a short summary title.');
  if (!cleanDesc) throw new Error('Please enter a few details so we can help.');

  const attachedDiagnostics = includeDiagnostics ? diagnostics : null;
  const fallbackGithubUrl = buildGitHubIssueUrl({
    category,
    title: cleanTitle,
    description: cleanDesc,
    diagnostics: attachedDiagnostics,
  });

  // Silent honeypot trap for automated spam bots
  if (honeypot && String(honeypot).trim() !== '') {
    return { ok: true, firestoreId: null, fallbackGithubUrl };
  }

  if (!cloud?.isConfigured) {
    const err = new Error('Feedback service is not configured.');
    err.fallbackGithubUrl = fallbackGithubUrl;
    throw err;
  }

  try {
    const firestoreId = await cloud.submitFeedback({
      category,
      title: cleanTitle,
      description: cleanDesc,
      contactEmail: cleanEmail,
      reporterName: cleanName || (cloud.isSignedIn ? (cloud.user?.displayName || 'VeloForge Member') : 'Anonymous Rider'),
      includeDiagnostics,
      diagnostics: attachedDiagnostics,
    });

    return {
      ok: true,
      firestoreId,
      fallbackGithubUrl,
    };
  } catch (err) {
    const wrapped = new Error(
      err?.code === 'permission-denied'
        ? 'Feedback submission is blocked by Firestore rules — please check your Firebase /feedback rules.'
        : (err?.message || 'Could not send feedback right now (check your internet connection).')
    );
    wrapped.fallbackGithubUrl = fallbackGithubUrl;
    throw wrapped;
  }
}
