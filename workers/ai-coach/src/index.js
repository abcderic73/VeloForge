// ============================================================================
// VeloForge AI Coach — Cloudflare Worker Entry Point
// Endpoints:
//   GET  /health
//   GET  /ai/quota          (Firebase Auth, 0 actions)
//   POST /ai/workout        (Firebase Auth, 1 action)
//   POST /ai/adapt-week     (Firebase Auth, 1 action)
//   POST /ai/debrief        (Firebase Auth, 1 action)
//   POST /ai/supporter-link (Firebase Auth, 0 actions)
//   POST /webhooks/bmc      (Buy Me a Coffee HMAC webhook)
// ============================================================================

import { verifyFirebaseIdToken } from './auth.js';
import { getUserQuota, consumeUserQuota } from './quota.js';
import { verifyBmcSignature, applyBmcWebhookEvent, linkSupporterEmail } from './bmc.js';
import {
  buildWorkoutPrompts,
  validateWorkoutAiOutput,
  buildAdaptWeekPrompts,
  validateAdaptWeekOutput,
  buildDebriefPrompts,
  validateDebriefOutput,
} from './prompts.js';
import { callLlmJson } from './llm.js';

function getAllowedOrigins(env) {
  const raw = String(
    env?.ALLOWED_ORIGINS ||
      'https://veloforge.xyz,https://www.veloforge.xyz,https://localhost,capacitor://localhost,http://localhost:8080,http://127.0.0.1:8080'
  );
  return new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = getAllowedOrigins(env);
  const allowOrigin = allowed.has(origin) || origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')
    ? origin
    : 'https://veloforge.xyz';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(body, { status = 200, request, env } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(request ? corsHeaders(request, env) : {}),
    },
  });
}

async function authenticateRequest(request, env, deps = {}) {
  const auth = request.headers.get('Authorization') || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    throw Object.assign(new Error('Sign in to your VeloForge account to use AI Coach.'), { status: 401 });
  }
  const projectId = env?.FIREBASE_PROJECT_ID || 'veloforge-f7720';
  try {
    return await (deps.verifyToken || verifyFirebaseIdToken)(match[1], projectId, deps);
  } catch (err) {
    throw Object.assign(new Error(`Authentication failed: ${err.message}`), { status: 401 });
  }
}

export async function handleRequest(request, env = {}, deps = {}) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  // Public health check
  if (request.method === 'GET' && path === '/health') {
    return jsonResponse(
      {
        ok: true,
        service: 'veloforge-ai-coach',
        provider: env?.AI_PROVIDER || 'gemini',
        model: env?.GEMINI_MODEL || 'gemini-3.5-flash-lite',
        fallbackModels: String(env?.GEMINI_FALLBACK_MODELS ?? 'gemini-3.8-flash,gemini-3.6-flash,gemini-3.1-flash-lite')
          .split(',').map((s) => s.trim()).filter(Boolean),
        kvConfigured: Boolean(env?.AI_COACH_KV),
      },
      { request, env }
    );
  }

  // Buy Me a Coffee Webhook (HMAC verified, no Firebase auth)
  if (request.method === 'POST' && path === '/webhooks/bmc') {
    const rawBody = await request.text();
    const sig = request.headers.get('X-Signature-Sha256') || request.headers.get('x-signature-sha256') || '';
    const validSig = await verifyBmcSignature(rawBody, sig, env?.BMC_WEBHOOK_SECRET || '');
    if (!validSig) {
      return jsonResponse({ error: 'Invalid Buy Me a Coffee webhook signature.' }, { status: 401, request, env });
    }
    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: 'Malformed JSON body.' }, { status: 400, request, env });
    }
    const result = await applyBmcWebhookEvent(env.AI_COACH_KV, env, payload);
    return jsonResponse({ ok: true, ...result }, { request, env });
  }

  // All /ai/* endpoints require a verified Firebase ID token
  if (!path.startsWith('/ai/')) {
    return jsonResponse({ error: 'Not found.' }, { status: 404, request, env });
  }

  let user;
  try {
    user = await authenticateRequest(request, env, deps);
  } catch (err) {
    return jsonResponse({ error: err.message, code: 'AUTH_REQUIRED' }, { status: err.status || 401, request, env });
  }

  // GET /ai/quota — free check (0 actions)
  if (request.method === 'GET' && path === '/ai/quota') {
    const quota = await getUserQuota(env.AI_COACH_KV, env, user);
    return jsonResponse({ quota }, { request, env });
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, { status: 405, request, env });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, { status: 400, request, env });
  }

  // POST /ai/supporter-link — free check (0 actions)
  if (path === '/ai/supporter-link') {
    const res = await linkSupporterEmail(env.AI_COACH_KV, {
      uid: user.uid,
      bmcEmail: body?.email || '',
    });
    const quota = await getUserQuota(env.AI_COACH_KV, env, user);
    return jsonResponse({ ...res, quota }, { status: res.linked ? 200 : 404, request, env });
  }

  // Check daily quota BEFORE calling LLM
  const currentQuota = await getUserQuota(env.AI_COACH_KV, env, user);
  if (!currentQuota.unlimited && currentQuota.remaining <= 0) {
    return jsonResponse(
      {
        error: `Daily AI Coach limit reached (${currentQuota.limit}/${currentQuota.limit}). Resets at UTC midnight.`,
        code: 'QUOTA_EXCEEDED',
        quota: currentQuota,
      },
      { status: 429, request, env }
    );
  }

  const runLlm = deps.callLlm || ((opts) => callLlmJson(env, opts));

  try {
    if (path === '/ai/workout') {
      const prompt = String(body?.prompt || '').trim();
      if (prompt.length < 4) {
        return jsonResponse({ error: 'Please describe the workout you want to create.' }, { status: 400, request, env });
      }
      const prompts = buildWorkoutPrompts({
        prompt,
        ftp: body?.ftp,
        progressionLevels: body?.progressionLevels,
        pmc: body?.pmc,
      });
      const raw = await runLlm({ ...prompts, maxOutputTokens: 1600 });
      const workout = validateWorkoutAiOutput(raw);
      const quota = await consumeUserQuota(env.AI_COACH_KV, env, user);
      return jsonResponse({ workout, quota }, { request, env });
    }

    if (path === '/ai/adapt-week') {
      const message = String(body?.message || '').trim();
      if (message.length < 3) {
        return jsonResponse({ error: 'Tell the coach how you feel or what changed this week.' }, { status: 400, request, env });
      }
      const weekSessions = Array.isArray(body?.weekSessions) ? body.weekSessions : [];
      const catalog = Array.isArray(body?.catalog) ? body.catalog : [];
      const localDateContext = body?.localDateContext || null;
      const validSessionIds = new Set(weekSessions.map((s) => String(s?.id || '')).filter(Boolean));
      const validWorkoutIds = new Set(catalog.map((w) => String(w?.id || '')).filter(Boolean));
      const sessionIdByDate = new Map(
        weekSessions.filter((s) => s?.date && s?.id).map((s) => [String(s.date), String(s.id)])
      );
      const validAddDates = new Set(
        (Array.isArray(localDateContext?.calendar) ? localDateContext.calendar : [])
          .map((c) => String(c?.date || ''))
          .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      );

      const prompts = buildAdaptWeekPrompts({
        message,
        localDateContext,
        planSummary: body?.planSummary,
        weekSessions,
        pmc: body?.pmc,
        progressionLevels: body?.progressionLevels,
        catalog,
      });
      const raw = await runLlm({ ...prompts, maxOutputTokens: 1200 });
      const adaptation = validateAdaptWeekOutput(raw, {
        validSessionIds,
        validWorkoutIds,
        validAddDates,
        sessionIdByDate,
      });
      const quota = await consumeUserQuota(env.AI_COACH_KV, env, user);
      return jsonResponse({ adaptation, quota }, { request, env });
    }

    if (path === '/ai/debrief') {
      if (!body?.rideSummary || typeof body.rideSummary !== 'object') {
        return jsonResponse({ error: 'Missing ride summary data.' }, { status: 400, request, env });
      }
      const prompts = buildDebriefPrompts({
        rideSummary: body.rideSummary,
        workoutSummary: body?.workoutSummary || null,
        pmc: body?.pmc || null,
      });
      const raw = await runLlm({ ...prompts, maxOutputTokens: 900 });
      const debrief = validateDebriefOutput(raw);
      const quota = await consumeUserQuota(env.AI_COACH_KV, env, user);
      return jsonResponse({ debrief, quota }, { request, env });
    }

    return jsonResponse({ error: 'Unknown AI endpoint.' }, { status: 404, request, env });
  } catch (err) {
    // Note: Failed / invalid upstream AI calls NEVER consume a user's quota!
    return jsonResponse(
      {
        error: err?.message || 'AI Coach temporarily unavailable. Please try again.',
        code: 'AI_UPSTREAM_ERROR',
        quota: currentQuota,
      },
      { status: 502, request, env }
    );
  }
}

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};
