// ============================================================================
// Daily AI Action Quota & Buy Me a Coffee Supporter Tier Store (Cloudflare KV)
// ============================================================================

export function utcDateYmd(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function nextUtcMidnightIso(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
  return new Date(next).toISOString();
}

export function normalizeEmail(email = '') {
  return String(email || '').trim().toLowerCase();
}

export function quotaKey(uid, dateYmd) {
  return `quota:${uid}:${dateYmd}`;
}

export function supporterEmailKey(email) {
  return `supporter:email:${normalizeEmail(email)}`;
}

export function supporterLinkKey(uid) {
  return `supporter:link:${uid}`;
}

function isRecordActive(rec, nowMs) {
  if (!rec || !rec.active) return false;
  if (rec.expiresAt && Number(rec.expiresAt) > 0 && Number(rec.expiresAt) <= nowMs) {
    return false;
  }
  return true;
}

/**
 * Resolve whether a signed-in user currently holds an active Buy Me a Coffee
 * supporter tier (by matching their Firebase email or a linked BMC email).
 */
export async function getSupporterStatus(kv, { uid, email = '', nowMs = Date.now() } = {}) {
  if (!kv) {
    return { isSupporter: false, tier: 'free', supporterUntil: null, source: null, linkedEmail: null };
  }

  const normEmail = normalizeEmail(email);
  if (normEmail) {
    const direct = await kv.get(supporterEmailKey(normEmail), 'json');
    if (isRecordActive(direct, nowMs)) {
      return {
        isSupporter: true,
        tier: 'supporter',
        supporterUntil: direct.expiresAt ? new Date(direct.expiresAt).toISOString() : null,
        source: direct.source || 'bmc',
        linkedEmail: normEmail,
      };
    }
  }

  if (uid) {
    const link = await kv.get(supporterLinkKey(uid), 'json');
    const linkedEmail = normalizeEmail(link?.bmcEmail || '');
    if (linkedEmail && linkedEmail !== normEmail) {
      const linkedRec = await kv.get(supporterEmailKey(linkedEmail), 'json');
      if (isRecordActive(linkedRec, nowMs)) {
        return {
          isSupporter: true,
          tier: 'supporter',
          supporterUntil: linkedRec.expiresAt ? new Date(linkedRec.expiresAt).toISOString() : null,
          source: linkedRec.source || 'bmc',
          linkedEmail,
        };
      }
    }
  }

  return { isSupporter: false, tier: 'free', supporterUntil: null, source: null, linkedEmail: null };
}

export function isUnlimitedAccount(env = {}, { uid = '', email = '' } = {}) {
  const normEmail = normalizeEmail(email);
  const rawEmails = String(env?.UNLIMITED_EMAILS || '');
  if (normEmail && rawEmails) {
    const emailSet = new Set(rawEmails.split(',').map((s) => normalizeEmail(s)).filter(Boolean));
    if (emailSet.has(normEmail)) return true;
  }
  const normUid = String(uid || '').trim();
  const rawUids = String(env?.UNLIMITED_UIDS || '');
  if (normUid && rawUids) {
    const uidSet = new Set(rawUids.split(',').map((s) => s.trim()).filter(Boolean));
    if (uidSet.has(normUid)) return true;
  }
  return false;
}

/**
 * Read a user's current daily quota without incrementing it.
 */
export async function getUserQuota(kv, env = {}, { uid, email = '', nowMs = Date.now() } = {}) {
  const freeLimit = Math.max(1, Number(env.FREE_DAILY_LIMIT || 10));
  const supporterLimit = Math.max(freeLimit, Number(env.SUPPORTER_DAILY_LIMIT || 50));
  const date = utcDateYmd(nowMs);
  const resetsAt = nextUtcMidnightIso(nowMs);

  const unlimited = isUnlimitedAccount(env, { uid, email });
  const [supporter, rawUsage] = await Promise.all([
    unlimited
      ? Promise.resolve({ isSupporter: true, tier: 'unlimited', supporterUntil: null })
      : getSupporterStatus(kv, { uid, email, nowMs }),
    kv && uid ? kv.get(quotaKey(uid, date), 'json') : Promise.resolve(null),
  ]);

  const used = Math.max(0, Number(rawUsage?.used || 0));
  if (unlimited) {
    return {
      used,
      limit: 9999,
      remaining: 9999,
      unlimited: true,
      tier: 'unlimited',
      supporterUntil: null,
      resetsAt,
      date,
    };
  }

  const limit = supporter.isSupporter ? supporterLimit : freeLimit;
  const remaining = Math.max(0, limit - used);

  return {
    used,
    limit,
    remaining,
    unlimited: false,
    tier: supporter.tier,
    supporterUntil: supporter.supporterUntil,
    resetsAt,
    date,
  };
}

/**
 * Consume 1 daily action after a valid AI response succeeds.
 */
export async function consumeUserQuota(kv, env = {}, { uid, email = '', nowMs = Date.now() } = {}) {
  const current = await getUserQuota(kv, env, { uid, email, nowMs });
  const nextUsed = current.used + 1;
  if (kv && uid) {
    await kv.put(
      quotaKey(uid, current.date),
      JSON.stringify({ used: nextUsed, updatedAt: nowMs }),
      { expirationTtl: 172800 } // Auto-expire after 48 hours
    );
  }
  return {
    ...current,
    used: nextUsed,
    remaining: current.unlimited ? 9999 : Math.max(0, current.limit - nextUsed),
  };
}
