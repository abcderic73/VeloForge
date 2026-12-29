import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { verifyFirebaseIdToken } from '../workers/ai-coach/src/auth.js';
import { getUserQuota } from '../workers/ai-coach/src/quota.js';
import { verifyBmcSignature } from '../workers/ai-coach/src/bmc.js';
import { callLlmJson } from '../workers/ai-coach/src/llm.js';
import { handleRequest } from '../workers/ai-coach/src/index.js';
import {
  AiCoachClient,
  buildCompactRideSummary,
  formatQuotaResetCountdown,
} from '../js/integrations/aiCoach.js';

function createMockKv() {
  const map = new Map();
  return {
    _map: map,
    async get(key, type = 'text') {
      const val = map.get(key);
      if (val === undefined) return null;
      return type === 'json' ? JSON.parse(val) : val;
    },
    async put(key, val) {
      map.set(key, typeof val === 'string' ? val : JSON.stringify(val));
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

function b64Url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signTestJwt(payload, { kid = 'test-key-1', privateKey }) {
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const signingInput = `${b64Url(JSON.stringify(header))}.${b64Url(JSON.stringify(payload))}`;
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${b64Url(sig)}`;
}

async function signBmcHmac(rawBody, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
  return Buffer.from(new Uint8Array(mac)).toString('hex');
}

describe('Cloudflare Worker Firebase RS256 Token Verifier', () => {
  it('verifies valid RS256 Firebase ID tokens and rejects expired or tampered tokens', async () => {
    const kp = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify']
    );
    const pubJwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'test-key-1' };
    const nowSec = Math.floor(Date.now() / 1000);

    const validJwt = await signTestJwt(
      {
        aud: 'veloforge-f7720',
        iss: 'https://securetoken.google.com/veloforge-f7720',
        sub: 'uid-abc',
        user_id: 'uid-abc',
        email: 'Rider@Example.com',
        email_verified: true,
        iat: nowSec - 60,
        exp: nowSec + 3600,
      },
      { privateKey: kp.privateKey }
    );

    const user = await verifyFirebaseIdToken(validJwt, 'veloforge-f7720', {
      nowSec,
      jwksOverride: [pubJwk],
    });
    assert.equal(user.uid, 'uid-abc');
    assert.equal(user.email, 'rider@example.com');
    assert.equal(user.emailVerified, true);

    // Expired token must fail
    const expiredJwt = await signTestJwt(
      {
        aud: 'veloforge-f7720',
        iss: 'https://securetoken.google.com/veloforge-f7720',
        sub: 'uid-abc',
        iat: nowSec - 7200,
        exp: nowSec - 10,
      },
      { privateKey: kp.privateKey }
    );
    await assert.rejects(
      () => verifyFirebaseIdToken(expiredJwt, 'veloforge-f7720', { nowSec, jwksOverride: [pubJwk] }),
      /expired/i
    );

    // Tampered token must fail
    const tampered = `${validJwt.slice(0, -4)}AAAA`;
    await assert.rejects(
      () => verifyFirebaseIdToken(tampered, 'veloforge-f7720', { nowSec, jwksOverride: [pubJwk] }),
      /signature/i
    );
  });
});

describe('Cloudflare Worker AI Coach Endpoints, Quota & Buy Me a Coffee Webhooks', () => {
  it('enforces 10/day free cap, never charges on upstream error, and unlocks 50/day via BMC webhook + email linking', async () => {
    const kv = createMockKv();
    const env = {
      FIREBASE_PROJECT_ID: 'veloforge-f7720',
      FREE_DAILY_LIMIT: '10',
      SUPPORTER_DAILY_LIMIT: '50',
      ONE_TIME_SUPPORT_DAYS: '30',
      BMC_WEBHOOK_SECRET: 'super-secret-bmc',
      AI_COACH_KV: kv,
    };
    const fakeAuth = async () => ({
      uid: 'u-1',
      email: 'rider@veloforge.xyz',
      emailVerified: true,
      name: 'Alex',
    });

    // 1. Health check
    const healthRes = await handleRequest(new Request('https://veloforge-ai-coach.ericbuyscoffee.workers.dev/health'), env);
    assert.equal(healthRes.status, 200);
    assert.equal((await healthRes.json()).ok, true);

    // 2. Initial quota check (0 actions used, free 10/day)
    const qRes = await handleRequest(
      new Request('https://veloforge-ai-coach.ericbuyscoffee.workers.dev/ai/quota', {
        headers: { Authorization: 'Bearer fake-token', Origin: 'https://localhost' },
      }),
      env,
      { verifyToken: fakeAuth }
    );
    assert.equal(qRes.status, 200);
    assert.equal(qRes.headers.get('Access-Control-Allow-Origin'), 'https://localhost');
    const qBody = await qRes.json();
    assert.equal(qBody.quota.limit, 10);
    assert.equal(qBody.quota.remaining, 10);
    assert.equal(qBody.quota.tier, 'free');

    // 3. Upstream failure MUST NOT consume quota
    const failRes = await handleRequest(
      new Request('https://veloforge-ai-coach.ericbuyscoffee.workers.dev/ai/workout', {
        method: 'POST',
        headers: { Authorization: 'Bearer fake-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '45 min sweet spot' }),
      }),
      env,
      {
        verifyToken: fakeAuth,
        callLlm: async () => { throw new Error('Gemini overloaded'); },
      }
    );
    assert.equal(failRes.status, 502);
    const afterFail = await getUserQuota(kv, env, { uid: 'u-1', email: 'rider@veloforge.xyz' });
    assert.equal(afterFail.used, 0);

    // 4. Successful workout generation sanitizes unsafe targets & consumes 1 action
    const okRes = await handleRequest(
      new Request('https://veloforge-ai-coach.ericbuyscoffee.workers.dev/ai/workout', {
        method: 'POST',
        headers: { Authorization: 'Bearer fake-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '45 min sweet spot', ftp: 260 }),
      }),
      env,
      {
        verifyToken: fakeAuth,
        callLlm: async () => ({
          name: 'Sweet Spot 45',
          category: 'Sweet Spot',
          description: 'Steady aerobic intervals.',
          blocks: [
            { type: 'warmup', duration: 300, powerLow: 0.45, powerHigh: 0.72, label: 'Warmup' },
            { type: 'steady', duration: 1200, power: 2.5, label: 'Too High Clamped' },
            { type: 'cooldown', duration: 300, powerLow: 0.6, powerHigh: 0.4, label: 'Cooldown' },
          ],
        }),
      }
    );
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.workout.blocks[1].power, 1.1); // Clamped safely!
    assert.equal(okJson.quota.used, 1);
    assert.equal(okJson.quota.remaining, 9);

    // 5. Reject invalid BMC webhook signature
    const badBmcRes = await handleRequest(
      new Request('https://veloforge-ai-coach.ericbuyscoffee.workers.dev/webhooks/bmc', {
        method: 'POST',
        headers: { 'X-Signature-Sha256': '0'.repeat(64) },
        body: JSON.stringify({ type: 'support.created', data: { supporter_email: 'alt@coffee.com' } }),
      }),
      env
    );
    assert.equal(badBmcRes.status, 401);

    // 6. Accept valid BMC webhook for an alternate email and link it to u-1 -> upgrades to 50/day
    const bmcPayload = JSON.stringify({
      type: 'support.created',
      data: { supporter_email: 'alt@coffee.com', support_coffees: 2 },
    });
    const sig = await signBmcHmac(bmcPayload, env.BMC_WEBHOOK_SECRET);
    assert.equal(await verifyBmcSignature(bmcPayload, sig, env.BMC_WEBHOOK_SECRET), true);

    const bmcRes = await handleRequest(
      new Request('https://veloforge-ai-coach.ericbuyscoffee.workers.dev/webhooks/bmc', {
        method: 'POST',
        headers: { 'X-Signature-Sha256': sig },
        body: bmcPayload,
      }),
      env
    );
    assert.equal(bmcRes.status, 200);

    const linkRes = await handleRequest(
      new Request('https://veloforge-ai-coach.ericbuyscoffee.workers.dev/ai/supporter-link', {
        method: 'POST',
        headers: { Authorization: 'Bearer fake-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'alt@coffee.com' }),
      }),
      env,
      { verifyToken: fakeAuth }
    );
    assert.equal(linkRes.status, 200);
    const linkJson = await linkRes.json();
    assert.equal(linkJson.linked, true);
    assert.equal(linkJson.quota.tier, 'supporter');
    assert.equal(linkJson.quota.limit, 50);
    assert.equal(linkJson.quota.remaining, 49);
  });

  it('validates adapt-week changes strictly against valid session and workout IDs', async () => {
    const kv = createMockKv();
    const env = { FIREBASE_PROJECT_ID: 'veloforge-f7720', AI_COACH_KV: kv };
    const fakeAuth = async () => ({ uid: 'u-2', email: 'u2@example.com' });

    const res = await handleRequest(
      new Request('https://veloforge-ai-coach.ericbuyscoffee.workers.dev/ai/adapt-week', {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Legs are tired today',
          weekSessions: [{ id: 'sess-2026-12-29', focus: 'Threshold', workoutId: 'builtin-th-1' }],
          catalog: [{ id: 'builtin-rec-30', name: 'Easy Flush 30', category: 'Recovery', level: 1.5 }],
        }),
      }),
      env,
      {
        verifyToken: fakeAuth,
        callLlm: async () => ({
          summary: 'Ease up Tuesday',
          coachNote: 'Take a light spin to recover.',
          changes: [
            { sessionId: 'sess-2026-12-29', action: 'swap', workoutId: 'builtin-rec-30', reason: 'Recovery day' },
            // Bogus IDs that must be stripped by server validator
            { sessionId: 'sess-hallucinated', action: 'swap', workoutId: 'builtin-rec-30', reason: 'Invalid' },
            { sessionId: 'sess-2026-12-29', action: 'swap', workoutId: 'nonexistent-workout', reason: 'Invalid' },
          ],
        }),
      }
    );

    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.adaptation.changes.length, 1);
    assert.equal(json.adaptation.changes[0].workoutId, 'builtin-rec-30');
  });

  it('supports adding a workout on a local rest day and converts duplicate-date add into swap', async () => {
    const kv = createMockKv();
    const env = { FIREBASE_PROJECT_ID: 'veloforge-f7720', AI_COACH_KV: kv };
    const fakeAuth = async () => ({ uid: 'u-3', email: 'u3@example.com' });

    const res = await handleRequest(
      new Request('https://veloforge-ai-coach.ericbuyscoffee.workers.dev/ai/adapt-week', {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Schedule a ramp test for tomorrow and ease up Thursday',
          localDateContext: {
            today: '2026-12-28',
            todayWeekday: 'Monday',
            tomorrow: '2026-12-29',
            tomorrowWeekday: 'Tuesday',
            calendar: [
              { date: '2026-12-28', dayOfWeek: 'Monday', relative: 'today', sessionId: null, status: 'rest' },
              { date: '2026-12-29', dayOfWeek: 'Tuesday', relative: 'tomorrow', sessionId: null, status: 'rest' },
              { date: '2026-12-31', dayOfWeek: 'Thursday', relative: '+3d', sessionId: 'sess-2026-12-31', status: 'planned' },
            ],
          },
          weekSessions: [{ id: 'sess-2026-12-31', date: '2026-12-31', focus: 'Threshold', workoutId: 'builtin-th-1' }],
          catalog: [
            { id: 'builtin-test-ramp', name: 'Ramp FTP Test', category: 'Test', level: 0 },
            { id: 'builtin-rec-30', name: 'Easy Flush 30', category: 'Recovery', level: 1.5 },
          ],
        }),
      }),
      env,
      {
        verifyToken: fakeAuth,
        callLlm: async () => ({
          summary: 'Added Ramp Test Tuesday & recovery Thursday',
          coachNote: 'Ramp test scheduled for your local tomorrow (Tuesday).',
          changes: [
            { action: 'add', date: '2026-12-29', workoutId: 'builtin-test-ramp', reason: 'Requested Ramp Test' },
            // Adding on a date that already has a session -> automatically converts to swap!
            { action: 'add', date: '2026-12-31', workoutId: 'builtin-rec-30', reason: 'Recover after test' },
            // Out-of-window date must be rejected
            { action: 'add', date: '2027-02-01', workoutId: 'builtin-test-ramp', reason: 'Invalid date' },
          ],
        }),
      }
    );

    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.adaptation.changes.length, 2);
    assert.equal(json.adaptation.changes[0].action, 'add');
    assert.equal(json.adaptation.changes[0].date, '2026-12-29');
    assert.equal(json.adaptation.changes[0].workoutId, 'builtin-test-ramp');
    assert.equal(json.adaptation.changes[1].action, 'swap');
    assert.equal(json.adaptation.changes[1].sessionId, 'sess-2026-12-31');
  });

  it('grants unlimited AI actions when user email matches UNLIMITED_EMAILS secret', async () => {
    const kv = createMockKv();
    const env = {
      FIREBASE_PROJECT_ID: 'veloforge-f7720',
      FREE_DAILY_LIMIT: '1',
      UNLIMITED_EMAILS: 'owner@veloforge.xyz, coowner@example.com',
      AI_COACH_KV: kv,
    };
    const ownerAuth = async () => ({ uid: 'u-owner', email: 'Owner@VeloForge.xyz', emailVerified: true });

    // Even after 25 calls (way past FREE_DAILY_LIMIT=1), owner is never blocked
    const todayUtc = new Date().toISOString().slice(0, 10);
    await kv.put(`quota:u-owner:${todayUtc}`, JSON.stringify({ used: 25 }));

    const qRes = await handleRequest(
      new Request('https://veloforge-ai-coach.ericbuyscoffee.workers.dev/ai/quota', {
        headers: { Authorization: 'Bearer tok' },
      }),
      env,
      { verifyToken: ownerAuth }
    );
    assert.equal(qRes.status, 200);
    const qJson = await qRes.json();
    assert.equal(qJson.quota.unlimited, true);
    assert.equal(qJson.quota.tier, 'unlimited');
    assert.equal(qJson.quota.remaining, 9999);

    const wRes = await handleRequest(
      new Request('https://veloforge-ai-coach.ericbuyscoffee.workers.dev/ai/debrief', {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ rideSummary: { title: 'Owner Test Ride', durationMin: 45, avgPowerW: 210 } }),
      }),
      env,
      {
        verifyToken: ownerAuth,
        callLlm: async () => ({
          headline: 'Great ride',
          takeaways: ['Steady output'],
          recoveryTip: 'Hydrate',
          nextStep: 'Easy spin tomorrow',
        }),
      }
    );
    assert.equal(wRes.status, 200);
    const wJson = await wRes.json();
    assert.equal(wJson.quota.unlimited, true);
    assert.equal(wJson.quota.used, 26);
    assert.equal(wJson.quota.remaining, 9999);
  });
});

describe('AiCoachClient & Privacy-Safe Ride Summary', () => {
  it('builds compact ride summary without raw 1Hz samples or GPS coordinates', () => {
    const samples = Array.from({ length: 1200 }, (_, t) => ({
      t,
      p: 200,
      hr: 148,
      lat: 40.0 + t * 0.0001,
      lon: -105.0,
    }));
    const summary = buildCompactRideSummary(
      {
        title: 'Threshold Climb',
        durationSec: 1200,
        avgPower: 200,
        np: 202,
        ifactor: 0.81,
        tss: 22,
        ftpUsed: 250,
        rpe: 7,
        samples,
      },
      250
    );

    assert.equal(summary.title, 'Threshold Climb');
    assert.equal(summary.durationMin, 20);
    assert.equal(summary.peakPowerW['20m'], 200);
    assert.equal(summary.timeInZonesPct.Z3, 100);
    assert.equal('samples' in summary, false);
    assert.equal(JSON.stringify(summary).includes('105.0'), false);
  });

  it('calls Worker via AiCoachClient, caches quota, and formats reset countdown', async () => {
    const client = new AiCoachClient({
      getIdToken: async () => 'jwt-123',
      getUserUid: () => 'u-1',
      fetchImpl: async (url) => {
        assert.ok(url.endsWith('/ai/debrief'));
        return new Response(
          JSON.stringify({
            debrief: {
              headline: 'Strong steady effort',
              takeaways: ['Great pacing'],
              recoveryTip: 'Hydrate well',
              nextStep: 'Easy spin tomorrow',
              generatedAt: 1700000000000,
            },
            quota: { used: 4, limit: 10, remaining: 6, tier: 'free', resetsAt: '2026-12-29T00:00:00.000Z', date: '2026-12-28' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });

    const res = await client.debriefRide({ ride: { title: 'Test', durationSec: 1800, avgPower: 180, samples: [] }, ftp: 250 });
    assert.equal(res.debrief.headline, 'Strong steady effort');
    assert.equal(client.quota.remaining, 6);
    assert.equal(formatQuotaResetCountdown('2026-12-29T00:00:00.000Z', Date.parse('2026-12-28T18:30:00.000Z')), '5h 30m');
  });

  it('retries primary Gemini model on HTTP 503 and seamlessly fails over to fallback model', async () => {
    const calledUrls = [];
    const res = await callLlmJson(
      {
        AI_PROVIDER: 'gemini',
        GEMINI_API_KEY: 'test-key',
        GEMINI_MODEL: 'gemini-3.5-flash-lite',
        GEMINI_FALLBACK_MODELS: 'gemini-3.6-flash,gemini-3.5-flash',
      },
      {
        systemPrompt: 'sys',
        userPrompt: 'usr',
        retryDelayMs: 0,
        fetchImpl: async (url) => {
          calledUrls.push(url);
          if (url.includes('gemini-3.5-flash-lite')) {
            return new Response(JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE' } }), { status: 503 });
          }
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }),
            { status: 200 }
          );
        },
      }
    );
    assert.deepEqual(res, { ok: true });
    assert.equal(calledUrls.length, 3); // 2 attempts on primary + 1 success on fallback
    assert.ok(calledUrls[2].includes('gemini-3.6-flash'));
  });
});
