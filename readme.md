# SMS → Wallet Webhook

Receives SMS from your Android phone via **SMS Gate**, applies your rules,
and posts entries to your wallet API automatically.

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
  3. Categorize: apply your hand-written rules
  4. Post:       call your wallet API
```

---

## Local development

```bash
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
    "payload": {
      "sender": "CIB",
      "message": "Your CIB account was debited EGP 450.00 at Carrefour on 07-Jun-2026"
    }
  }'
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
   ```
3. Deploy:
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

---

## What you need to fill in (src/index.ts)

| Function             | What to implement                                      |
| -------------------- | ------------------------------------------------------ |
| `isTransactionSms()` | Add your bank sender IDs / keywords                    |
| `parseSms()`         | Add regex patterns for each bank's SMS format          |
| `categorize()`       | Add your merchant → category mappings                  |
| `postToWallet()`     | Match payload shape + endpoint to your wallet API docs |

The four functions are completely independent — fill them in one at a time.
