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

async function callGeminiJson(env, { systemPrompt, userPrompt, maxOutputTokens = 1400, fetchImpl = fetch }) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY secret is not configured on the Cloudflare Worker.');
  }
  const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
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
    throw new Error(`Gemini API error (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  const rawText = parts.map((p) => p?.text || '').join('').trim();
  if (!rawText) {
    const finish = candidate?.finishReason || 'unknown';
    throw new Error(`Gemini returned no content (finishReason: ${finish}).`);
  }
  return extractJsonObject(rawText);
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
