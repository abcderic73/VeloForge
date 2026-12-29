# VeloForge AI Coach — Cloudflare Worker

Stateless edge proxy for VeloForge's Phase 3 AI Coach (`https://veloforge-ai-coach.ericbuyscoffee.workers.dev`):
- Verifies **Firebase Auth ID tokens** (`veloforge-f7720`) via native Web Crypto JWKS (zero npm dependencies).
- Enforces **10 daily actions** for free signed-in VeloForge accounts and **50 daily actions** for ☕ Buy Me a Coffee supporters (30 days per one-time coffee, or ongoing while a monthly membership is active).
- Calls **Google Gemini (`gemini-3.5-flash-lite`)** in strict JSON mode with server-side physiological guardrails (and can be switched to `workers-ai` anytime via `AI_PROVIDER`).
- Failed/invalid requests never consume a user's daily quota.

## 1. Create the KV Namespace

```bash
cd workers/ai-coach
npx wrangler login
npx wrangler kv namespace create AI_COACH_KV
```

Copy the returned `id` into `workers/ai-coach/wrangler.toml` under `[[kv_namespaces]]`.

## 2. Set Secrets (Never Commit These)

```bash
# Google AI Studio API Key (https://aistudio.google.com/apikey)
npx wrangler secret put GEMINI_API_KEY

# Buy Me a Coffee Webhook Secret (https://developers.buymeacoffee.com/dashboard -> Webhooks)
npx wrangler secret put BMC_WEBHOOK_SECRET

# Optional: Owner / Admin unlimited emails (comma-separated, never committed to git)
npx wrangler secret put UNLIMITED_EMAILS
```

## 3. Deploy

```bash
npx wrangler deploy
```

Verify health:
```bash
curl https://veloforge-ai-coach.ericbuyscoffee.workers.dev/health
```

## 4. Connect Buy Me a Coffee Webhooks

In your **Buy Me a Coffee → Webhooks** dashboard:
1. Set Webhook URL to: `https://veloforge-ai-coach.ericbuyscoffee.workers.dev/webhooks/bmc`
2. Subscribe to:
   - `support.created` (one-time coffees → grants 30 days × coffees, up to 365 days)
   - `membership.started`
   - `membership.updated`
   - `membership.cancelled`
3. Copy the Webhook Secret and set it via `npx wrangler secret put BMC_WEBHOOK_SECRET`.

Supporters whose Buy Me a Coffee email matches their VeloForge sign-in email unlock the `50/day` tier automatically. If they used a different email on Buy Me a Coffee, they can link it inside VeloForge **Settings → VeloForge Account**.
