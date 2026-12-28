// ============================================================================
// Buy Me a Coffee Webhook Verification & Supporter Entitlement Handler
// Verifies X-Signature-Sha256 HMAC and updates AI_COACH_KV supporter records
// ============================================================================

import {
  normalizeEmail,
  supporterEmailKey,
  supporterLinkKey,
} from './quota.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function hexFromBytes(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verify Buy Me a Coffee HMAC-SHA256 webhook signature.
 */
export async function verifyBmcSignature(rawBody, signatureHeader, secret) {
  if (!secret || !signatureHeader || typeof rawBody !== 'string') return false;
  const sig = String(signatureHeader).trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sig)) return false;

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
  const expected = hexFromBytes(new Uint8Array(mac));
  return timingSafeEqualStr(sig, expected);
}

/**
 * Process a verified Buy Me a Coffee webhook event and update KV supporter status.
 */
export async function applyBmcWebhookEvent(kv, env = {}, payload = {}, nowMs = Date.now()) {
  if (!kv) throw new Error('AI_COACH_KV binding is not configured.');

  const type = String(payload?.type || '').trim().toLowerCase();
  const data = payload?.data || payload || {};
  const email = normalizeEmail(
    data.supporter_email || data.payer_email || data.email || payload?.supporter_email || ''
  );

  if (!email) {
    return { handled: false, reason: 'No supporter email in webhook payload.' };
  }

  const key = supporterEmailKey(email);
  const existing = (await kv.get(key, 'json')) || null;
  const baseDays = Math.max(7, Math.min(365, Number(env.ONE_TIME_SUPPORT_DAYS || 30)));

  if (type === 'membership.started' || type === 'membership.updated') {
    const periodEndRaw = data.current_period_end || data.expires_at || null;
    const periodEndMs = periodEndRaw ? Date.parse(periodEndRaw) : null;
    const record = {
      email,
      active: true,
      source: 'membership',
      expiresAt: Number.isFinite(periodEndMs) ? periodEndMs : null,
      updatedAt: nowMs,
    };
    await kv.put(key, JSON.stringify(record));
    return { handled: true, type, email, active: true, expiresAt: record.expiresAt };
  }

  if (type === 'membership.cancelled' || type === 'membership.canceled') {
    const periodEndRaw = data.current_period_end || data.expires_at || null;
    const periodEndMs = periodEndRaw ? Date.parse(periodEndRaw) : null;
    const stillValid = Number.isFinite(periodEndMs) && periodEndMs > nowMs;
    const record = {
      email,
      active: stillValid,
      source: 'membership',
      expiresAt: stillValid ? periodEndMs : nowMs,
      updatedAt: nowMs,
    };
    await kv.put(key, JSON.stringify(record));
    return { handled: true, type, email, active: record.active, expiresAt: record.expiresAt };
  }

  if (
    type === 'support.created' ||
    type === 'extra_purchase.created' ||
    type === 'donation.created' ||
    type === 'coffee.created'
  ) {
    const count = Math.max(1, Math.min(12, Math.round(Number(data.support_coffees || data.quantity || 1))));
    const grantMs = Math.min(365, baseDays * count) * DAY_MS;
    const anchorMs = existing?.active && existing.expiresAt && existing.expiresAt > nowMs
      ? Number(existing.expiresAt)
      : nowMs;
    const nextExpires = existing?.source === 'membership' && existing?.active && !existing.expiresAt
      ? null
      : anchorMs + grantMs;

    const record = {
      email,
      active: true,
      source: existing?.source === 'membership' && existing?.active ? 'membership' : 'one_time',
      expiresAt: nextExpires,
      updatedAt: nowMs,
    };
    await kv.put(key, JSON.stringify(record));
    return { handled: true, type, email, active: true, expiresAt: record.expiresAt };
  }

  return { handled: false, type, reason: `Ignored unsupported event type "${type}".` };
}

/**
 * Link an alternate Buy Me a Coffee email to a signed-in Firebase UID
 * (only succeeds if an active supporter record exists for that email).
 */
export async function linkSupporterEmail(kv, { uid, bmcEmail, nowMs = Date.now() } = {}) {
  const email = normalizeEmail(bmcEmail);
  if (!uid || !email || !email.includes('@')) {
    return { linked: false, reason: 'Please enter a valid email address.' };
  }
  if (!kv) {
    return { linked: false, reason: 'Supporter lookup is not configured yet.' };
  }

  const rec = await kv.get(supporterEmailKey(email), 'json');
  const active = Boolean(rec?.active) && (!rec.expiresAt || Number(rec.expiresAt) > nowMs);
  if (!active) {
    return {
      linked: false,
      reason: 'No active Buy Me a Coffee supporter record was found for that email yet. If you just supported, wait a minute and try again.',
    };
  }

  await kv.put(supporterLinkKey(uid), JSON.stringify({ bmcEmail: email, linkedAt: nowMs }));
  return {
    linked: true,
    email,
    supporterUntil: rec.expiresAt ? new Date(rec.expiresAt).toISOString() : null,
  };
}
