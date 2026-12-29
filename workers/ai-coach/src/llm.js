// ============================================================================
// Pluggable LLM Caller (Default: Google Gemini REST API, Optional: Workers AI)
// ============================================================================

function extractJsonObject(text) {
  if (!text || typeof text !== 'string') {
    throw new Error('Empty response from AI provider.');
  }
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Strip markdown code fences if a model wrapped JSON anyway
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      return JSON.parse(fenced[1].trim());
    }
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error('AI response was not valid JSON.');
  }
}

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getGeminiModelList(env) {
  const primary = String(env?.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  const rawFallbacks = String(env?.GEMINI_FALLBACK_MODELS ?? 'gemini-3.8-flash,gemini-3.6-flash,gemini-3.1-flash-lite');
  const fallbacks = rawFallbacks.split(',').map((s) => s.trim()).filter(Boolean);
  return Array.from(new Set([primary, ...fallbacks].filter(Boolean)));
}

async function callSingleGeminiModel({
  apiKey,
  model,
  systemPrompt,
  userPrompt,
  maxOutputTokens,
  fetchImpl,
}) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.35,
        maxOutputTokens,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err = new Error(`Gemini API error (HTTP ${res.status}): ${errText.slice(0, 200)}`);
    err.status = res.status;
    err.retryable = RETRYABLE_STATUSES.has(res.status) || res.status === 404;
    throw err;
  }

  const data = await res.json();
  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  const rawText = parts.map((p) => p?.text || '').join('').trim();
  if (!rawText) {
    const finish = candidate?.finishReason || 'unknown';
    const err = new Error(`Gemini returned no content (finishReason: ${finish}).`);
    err.retryable = true;
    throw err;
  }
  return extractJsonObject(rawText);
}

async function callGeminiJson(env, {
  systemPrompt,
  userPrompt,
  maxOutputTokens = 1400,
  fetchImpl = fetch,
  retryDelayMs = 600,
}) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY secret is not configured on the Cloudflare Worker.');
  }

  const models = getGeminiModelList(env);
  let lastErr = null;
  let saw503 = false;
  let saw429 = false;
  const attempts = [];

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    // Retry primary model once on transient 503/500 before failing over to distinct fallback models
    const maxAttempts = i === 0 ? 2 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await callSingleGeminiModel({
          apiKey,
          model,
          systemPrompt,
          userPrompt,
          maxOutputTokens,
          fetchImpl,
        });
      } catch (err) {
        lastErr = err;
        attempts.push(`${model}:${err?.status || 'err'}`);
        if (err?.status === 503) saw503 = true;
        if (err?.status === 429) saw429 = true;
        if (!err?.retryable) {
          throw err;
        }
        // On 404 or 429, fail over to the next model immediately instead of retrying the same model
        if (err?.status === 404 || err?.status === 429) {
          break;
        }
        if (attempt + 1 < maxAttempts && retryDelayMs > 0) {
          await sleep(retryDelayMs);
        }
      }
    }
  }

  const trace = attempts.length ? ` [${attempts.join(', ')}]` : '';
  if (saw429 && !saw503) {
    throw new Error(`AI Coach hit the Gemini API rate limit right now. Please wait ~30 seconds and try again (no daily action was used).${trace}`);
  }
  if (saw503 || saw429) {
    throw new Error(`AI Coach is experiencing temporary high demand right now. Please try again in a few seconds (no daily action was used).${trace}`);
  }
  throw new Error(`${lastErr?.message || 'AI Coach is temporarily unavailable.'}${trace}`);
}

async function callWorkersAiJson(env, { systemPrompt, userPrompt, maxOutputTokens = 1400 }) {
  if (!env.AI || typeof env.AI.run !== 'function') {
    throw new Error('Cloudflare Workers AI binding (AI) is not configured.');
  }
  const model = env.WORKERS_AI_MODEL || '@cf/meta/llama-3.1-8b-instruct';
  const res = await env.AI.run(model, {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    max_tokens: maxOutputTokens,
    temperature: 0.35,
  });
  const text = typeof res === 'string' ? res : (res?.response || res?.result?.response || '');
  return extractJsonObject(text);
}

export async function callLlmJson(env, opts) {
  const provider = String(env?.AI_PROVIDER || 'gemini').trim().toLowerCase();
  if (provider === 'workers-ai') {
    return callWorkersAiJson(env, opts);
  }
  return callGeminiJson(env, opts);
}
