// ============================================================================
// Firebase RS256 ID Token Verifier (Native Web Crypto, Zero Dependencies)
// Verifies Firebase Auth JWTs against Google's public JWKS for veloforge-f7720
// ============================================================================

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let cachedJwks = null;
let cachedJwksExpiresAt = 0;

function base64UrlToUint8Array(str) {
  const normalized = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJwtPart(part) {
  const bytes = base64UrlToUint8Array(part);
  return JSON.parse(new TextDecoder('utf-8').decode(bytes));
}

async function fetchGoogleJwks(fetchImpl = fetch) {
  const now = Date.now();
  if (cachedJwks && now < cachedJwksExpiresAt) {
    return cachedJwks;
  }

  const res = await fetchImpl(JWKS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public keys (HTTP ${res.status}).`);
  }
  const body = await res.json();
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  if (keys.length === 0) {
    throw new Error('Firebase JWKS response contained no keys.');
  }

  const cc = res.headers?.get?.('cache-control') || '';
  const maxAgeMatch = cc.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.max(60, Math.min(86400, Number(maxAgeMatch[1]))) : 3600;
  cachedJwks = keys;
  cachedJwksExpiresAt = now + ttlSec * 1000;
  return keys;
}

export function clearJwksCache() {
  cachedJwks = null;
  cachedJwksExpiresAt = 0;
}

/**
 * Verify a Firebase Auth ID token and return { uid, email, emailVerified, name }.
 */
export async function verifyFirebaseIdToken(token, projectId, {
  fetchImpl = fetch,
  nowSec = Math.floor(Date.now() / 1000),
  jwksOverride = null,
} = {}) {
  if (!token || typeof token !== 'string') {
    throw new Error('Missing Firebase ID token.');
  }
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID is not configured.');
  }

  const parts = token.trim().split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT.');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  try {
    header = decodeJwtPart(headerB64);
    payload = decodeJwtPart(payloadB64);
  } catch {
    throw new Error('Unable to decode JWT header or payload.');
  }

  if (header?.alg !== 'RS256' || !header?.kid) {
    throw new Error('Unsupported JWT algorithm or missing key ID.');
  }

  const expectedIss = `https://securetoken.google.com/${projectId}`;
  if (payload?.aud !== projectId) {
    throw new Error('Token audience mismatch.');
  }
  if (payload?.iss !== expectedIss) {
    throw new Error('Token issuer mismatch.');
  }
  if (!payload?.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) {
    throw new Error('Token subject is invalid.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Token issued-at timestamp is invalid.');
  }

  const keys = Array.isArray(jwksOverride) ? jwksOverride : await fetchGoogleJwks(fetchImpl);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    throw new Error('Matching Firebase signing key not found.');
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signature = base64UrlToUint8Array(sigB64);

  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, signature, signingInput);
  if (!valid) {
    throw new Error('Invalid token signature.');
  }

  return {
    uid: String(payload.user_id || payload.sub),
    email: typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '',
    emailVerified: Boolean(payload.email_verified),
    name: typeof payload.name === 'string' ? payload.name.trim() : '',
  };
}
