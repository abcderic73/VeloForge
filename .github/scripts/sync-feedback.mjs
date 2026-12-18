// ============================================================================
// Sync Unsynced Firebase Firestore /feedback Docs -> GitHub Issues
// Zero external dependencies (uses Node.js 20 built-in crypto + fetch).
// Runs via .github/workflows/sync-feedback.yml using GitHub's built-in
// GITHUB_TOKEN and a single FIREBASE_SERVICE_ACCOUNT repository secret.
// ============================================================================

import crypto from 'node:crypto';

const CATEGORY_MAP = {
  bug:     { tag: 'Bug Report',       labels: ['bug', 'from-app'] },
  feature: { tag: 'Feature Idea',     labels: ['enhancement', 'from-app'] },
  sensor:  { tag: 'Sensor / Trainer', labels: ['bug', 'sensor', 'from-app'] },
  general: { tag: 'General Feedback', labels: ['feedback', 'from-app'] },
};

function base64Url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/**
 * Exchange Firebase Service Account credentials for a short-lived Google OAuth2 access token.
 */
async function getFirestoreAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    })
  );

  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = base64Url(signer.sign(sa.private_key));
  const assertion = `${unsigned}.${signature}`;

  const res = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`Failed to authenticate with Google OAuth2 (HTTP ${res.status}): ${JSON.stringify(data)}`);
  }
  return data.access_token;
}

/**
 * Decode a Firestore REST API Value object into a plain JS value.
 */
function decodeValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) {
    return (v.arrayValue.values || []).map(decodeValue);
  }
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) {
      out[k] = decodeValue(val);
    }
    return out;
  }
  return null;
}

function decodeDocument(doc) {
  const out = {};
  for (const [k, val] of Object.entries(doc?.fields || {})) {
    out[k] = decodeValue(val);
  }
  return out;
}

/**
 * Query up to 25 unsynced documents from /feedback (githubSynced == false).
 */
async function fetchUnsyncedFeedback(projectId, accessToken) {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'feedback' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'githubSynced' },
            op: 'EQUAL',
            value: { booleanValue: false },
          },
        },
        limit: 25,
      },
    }),
  });

  const rows = await res.json().catch(() => ([]));
  if (!res.ok) {
    throw new Error(`Firestore runQuery failed (HTTP ${res.status}): ${JSON.stringify(rows)}`);
  }

  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row?.document?.name)
    .map((row) => ({
      docName: row.document.name,
      docId: row.document.name.split('/').pop(),
      data: decodeDocument(row.document),
    }));
}

/**
 * Format a clean, privacy-safe GitHub Issue body (never includes private email).
 */
function formatIssueBody(docId, data, meta) {
  const lines = [
    String(data.description || '').trim(),
    '',
    '---',
    `**Category:** ${meta.tag}`,
    `**Submitted by:** ${String(data.reporterName || 'Anonymous Rider').slice(0, 80)} (${data.signedIn ? 'VeloForge Account' : 'Guest'})`,
  ];

  if (data.contactEmail && String(data.contactEmail).trim()) {
    lines.push(`**Reply Contact:** Private email saved in Firebase Firestore (\`feedback/${docId}\`)`);
  }

  if (data.createdAt) {
    const iso = new Date(Number(data.createdAt)).toISOString();
    lines.push(`**Submitted at:** ${iso}`);
  }

  const d = data.diagnostics;
  if (d && typeof d === 'object') {
    const diagLines = [
      `Page: ${String(d.url || '').slice(0, 160)} (view: ${String(d.view || 'unknown').slice(0, 40)})`,
      `Platform: ${String(d.platform || 'Unknown').slice(0, 80)} | Viewport: ${String(d.viewport || '?').slice(0, 32)} | PWA: ${d.pwaStandalone ? 'Yes' : 'No'}`,
      `Web Bluetooth: ${d.webBluetooth ? 'Supported' : 'Unavailable'} | Simulator: ${d.simulatorRunning ? 'Running' : 'Off'}`,
      `Connected Sensors: ${Array.isArray(d.connectedSensors) ? d.connectedSensors.slice(0, 6).join(', ') : 'None'}`,
      `User-Agent: ${String(d.userAgent || '').slice(0, 260)}`,
    ];

    lines.push(
      '',
      '<details>',
      '<summary>Technical Diagnostics</summary>',
      '',
      '```text',
      ...diagLines,
      '```'
    );

    if (Array.isArray(d.recentBleLogs) && d.recentBleLogs.length > 0) {
      const bleLines = d.recentBleLogs.slice(-12).map((l) => String(l).slice(0, 200));
      lines.push('', '**Recent BLE Log:**', '```text', ...bleLines, '```');
    }

    lines.push('</details>');
  }

  lines.push('', `_Synced from VeloForge Firebase feedback (\`feedback/${docId}\`)._`);
  return lines.join('\n');
}

async function createGitHubIssue(repo, ghToken, docId, data) {
  const meta = CATEGORY_MAP[data.category] || CATEGORY_MAP.general;
  const cleanTitle = String(data.title || 'User Feedback').trim().slice(0, 160);

  const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ghToken}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'VeloForge-Feedback-Sync',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: `[${meta.tag}] ${cleanTitle}`,
      body: formatIssueBody(docId, data, meta),
      labels: meta.labels,
    }),
  });

  const issue = await res.json().catch(() => ({}));
  if (!res.ok || !issue.html_url) {
    throw new Error(`GitHub create issue failed (HTTP ${res.status}): ${JSON.stringify(issue)}`);
  }
  return { issueNumber: issue.number, issueUrl: issue.html_url };
}

async function markFirestoreSynced(docName, accessToken, { issueNumber, issueUrl }) {
  const params = new URLSearchParams();
  for (const field of ['githubSynced', 'issueNumber', 'issueUrl', 'syncedAt']) {
    params.append('updateMask.fieldPaths', field);
  }
  const url = `https://firestore.googleapis.com/v1/${docName}?${params.toString()}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fields: {
        githubSynced: { booleanValue: true },
        issueNumber: { integerValue: String(issueNumber) },
        issueUrl: { stringValue: issueUrl },
        syncedAt: { integerValue: String(Date.now()) },
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore PATCH failed (HTTP ${res.status}): ${errText}`);
  }
}

async function main() {
  const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT;
  const ghToken = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;

  if (!saRaw || !saRaw.trim()) {
    console.log('FIREBASE_SERVICE_ACCOUNT secret is not set yet. Skipping feedback sync.');
    return;
  }
  if (!ghToken || !repo) {
    throw new Error('Missing GITHUB_TOKEN or GITHUB_REPOSITORY environment variable.');
  }

  let sa;
  try {
    sa = JSON.parse(saRaw);
  } catch (err) {
    throw new Error(`FIREBASE_SERVICE_ACCOUNT is not valid JSON: ${err.message}`);
  }

  if (!sa.project_id || !sa.client_email || !sa.private_key) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT JSON is missing project_id, client_email, or private_key.');
  }

  const accessToken = await getFirestoreAccessToken(sa);
  const pending = await fetchUnsyncedFeedback(sa.project_id, accessToken);

  if (pending.length === 0) {
    console.log('No unsynced feedback items found.');
    return;
  }

  console.log(`Found ${pending.length} unsynced feedback item(s). Syncing to ${repo}...`);

  let synced = 0;
  let failed = 0;

  for (const item of pending) {
    try {
      const { issueNumber, issueUrl } = await createGitHubIssue(repo, ghToken, item.docId, item.data);
      await markFirestoreSynced(item.docName, accessToken, { issueNumber, issueUrl });
      console.log(`Synced feedback/${item.docId} -> Issue #${issueNumber} (${issueUrl})`);
      synced++;
    } catch (err) {
      console.error(`Failed syncing feedback/${item.docId}:`, err.message);
      failed++;
    }
  }

  console.log(`Sync complete: ${synced} created, ${failed} failed.`);
  if (failed > 0 && synced === 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[sync-feedback] Fatal error:', err);
  process.exit(1);
});
