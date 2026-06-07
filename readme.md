# SMS → Wallet Webhook

Receives SMS from your Android phone via **SMS Gate**, applies your custom
rules, and posts entries to your Wallet API automatically.

## Wallet API Reference

[reference](https://rest.budgetbakers.com/wallet/reference)
SMS GATE: https://sms-gate.app/

## Architecture

```
SMS arrives on phone
      ↓
SMS Gate app fires POST to your webhook URL
      ↓
Cloudflare Worker (TypeScript, free tier)
      ↓
  1. Filter:     is this a bank SMS?
  2. Parse:      extract amount, currency, type, merchant
  3. Route:      choose the Wallet account from sender/card/currency rules
  4. Categorize: apply your hand-written merchant rules
  5. Post:       call your wallet API
```

---

## Rules

Custom parsing, account routing, and merchant categorization rules live in:

```txt
config/sms-rules.json
```

The schema is:

```txt
config/sms-rules.schema.json
```

The current rules were seeded from:

- synced Wallet settings in `data/wallet/*.json`
- temporary Wallet records under `data/temp/wallet-records/`
- an SMS Backup & Restore XML file under `data/temp/`

`data/temp/` is intentionally gitignored.

---

## Local development

```bash
nvm use 24
npm install
npx wrangler dev
# → running on http://localhost:8787

# Expose locally for testing with ngrok:
ngrok http 8787
# copy the https URL, use as webhook in SMS Gate
```

Test it manually:

```bash
curl -X POST http://localhost:8787/sms-webhook \
  -H "Content-Type: application/json" \
  -d '{
    "event": "sms:received",
    "payload": {
      "sender": "HSBC",
      "message": "Your Credit Card ending with *** 7777 has been used for EGP 120 on 05/06/2026 at EXAMPLE COFFEE. Your available limit is EGP 65287.00",
      "receivedAt": "2026-06-05T10:47:59.496Z"
    }
  }'
```

For local development, create `.dev.vars`:

```env
WALLET_API_BASE=https://rest.budgetbakers.com/wallet
WALLET_API_TOKEN=replace_me
REQUIRE_SMS_GATE_SIGNATURE=false
IDEMPOTENCY_TTL_SECONDS=604800
```

For production, set `REQUIRE_SMS_GATE_SIGNATURE=true` and configure
`SMS_GATE_SIGNING_KEY`.

Run checks:

```bash
npm run typecheck
npm test
```

---

## Deploy to Cloudflare Workers (free)

1. Install Wrangler and log in:
   ```bash
   npm install -g wrangler
   wrangler login
   ```
2. Set your secrets (env vars):
   ```bash
   wrangler secret put WALLET_API_BASE
   wrangler secret put WALLET_API_TOKEN
   wrangler secret put SMS_GATE_SIGNING_KEY
   ```
3. Create a KV namespace for idempotency and replace the placeholder ID in
   `wrangler.toml`:
   ```bash
   wrangler kv namespace create IDEMPOTENCY
   ```
4. Deploy:
   ```bash
   wrangler deploy
   # → https://sms-wallet-webhook.<your-subdomain>.workers.dev
   ```

Free tier: **100,000 requests/day**, no cold starts, always-on globally.

---

## SMS Gate setup (Android)

1. Install **SMS Gate** from Play Store (free, open-source)
2. Open the app → Settings → Webhooks → Add webhook
3. URL: `https://sms-wallet-webhook.<your-subdomain>.workers.dev/sms-webhook`
4. Event: `sms:received`
5. Method: POST
6. Enable signature verification and use the same signing key in Cloudflare.
