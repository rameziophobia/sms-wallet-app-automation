# SMS to Wallet Webhook

This project receives bank SMS messages from an Android phone, turns matching
messages into Wallet records, and posts them to the BudgetBakers Wallet REST API.

The intended workflow is:

```txt
Sync Wallet settings
  -> import SMS backup and temporary Wallet history locally
  -> adjust SMS parsing/routing/category rules
  -> deploy the Cloudflare Worker
  -> connect SMS Gate on Android
```

The app is rule-based on purpose. It does not try to infer categories at runtime.
You sync your Wallet metadata and a temporary slice of history first, use that
real data to tune `config/sms-rules.json`, then deploy predictable rules.

## What It Does

```txt
Bank SMS arrives on Android phone
  -> SMS Gate sends a webhook
  -> Cloudflare Worker verifies the request signature
  -> Worker parses the SMS with config/sms-rules.json
  -> Worker routes it to the correct Wallet account
  -> Worker applies category and label rules when known
  -> Worker posts a record to Wallet
  -> Worker stores an idempotency key in Cloudflare KV
```

Current endpoints:

```txt
GET  /health
POST /sms-webhook
```

The Worker accepts SMS Gate `sms:received` webhook payloads.

## Prerequisites

- Node.js 24
- A BudgetBakers Wallet API token
- A Cloudflare account
- Wrangler CLI access through this project
- An Android phone that receives the bank SMS messages
- SMS Gate installed on the Android phone
- Optional but recommended: an SMS Backup & Restore XML export for rule tuning

Use Node 24 before running scripts:

```bash
nvm use 24
npm install
```

## Important Privacy Notes

This repo intentionally has two kinds of data:

- `data/wallet/*.json` contains Wallet settings snapshots. It is generated
  locally, gitignored, and should not be committed in a public repo.
- `data/temp/` contains private SMS backups and temporary transaction history.
  It is gitignored and should stay local.

Do not commit `.env`, `.dev.vars`, SMS backup XML files, raw Wallet records, or
anything under `data/temp/` or `data/wallet/`.

The sync scripts never print or write Wallet token values. Still, treat
generated Wallet settings as private metadata.

## Environment

Create `.env` from `.env.example`:

```bash
cp .env.example .env
```

Set at least:

```env
WALLET_TOKEN=replace_me
WALLET_API_BASE=https://rest.budgetbakers.com/wallet
```

`WALLET_TOKEN` is used by the local sync scripts. The deployed Worker uses the
Cloudflare secret `WALLET_API_TOKEN`.

## Step 1: Sync Wallet Settings

Start by fetching your current Wallet configuration:

```bash
npm run sync:wallet
```

This writes local snapshots under `data/wallet/`:

```txt
accounts.json
categories.json
labels.json
record-rules.json
budgets.json
goals.json
standing-orders.json
standing-order-items.json
api-usage-stats.json
sync-manifest.json
```

The script uses Wallet User Data pagination with `limit=200` and follows
`nextOffset` until each endpoint is complete.

To inspect counts without dumping private details:

```bash
jq '.endpoints[] | {endpoint, status, count, requests}' data/wallet/sync-manifest.json
```

Keep the settings snapshot local. It is used to fill in your private IDs in
`config/sms-rules.json`.

## Step 2: Add Local SMS Backup

Export SMS history from your phone with an SMS backup app, then place the XML
file under `data/temp/`.

Example:

```txt
data/temp/sms-20260607161751.xml
```

This XML is not the live SMS Gate schema. It is only a local source of real
messages so you can design and test rules before turning on automation.

## Step 3: Sync Temporary Wallet Records

Sync recent Wallet records for the selected accounts:

```bash
npm run sync:records
```

By default, this writes files under:

```txt
data/temp/wallet-records/
```

The records sync is intentionally local and gitignored. It is used to compare
real Wallet records with real SMS messages while tuning rules.

The default start date is defined in `scripts/sync-wallet-records.mjs`. You can
override it for a specific run:

```bash
WALLET_RECORDS_START_DATE=2025-06-08 npm run sync:records
```

Choose the accounts to sync in `.env` after `npm run sync:wallet`:

```env
WALLET_RECORD_ACCOUNT_NAMES=Example Credit Card,Example Checking
# or use exact Wallet IDs from data/wallet/accounts.json
# WALLET_RECORD_ACCOUNT_IDS=00000000-0000-4000-8000-000000000101,00000000-0000-4000-8000-000000000102
```

## Step 4: Tune SMS Rules

Rules live in:

```txt
config/sms-rules.json
```

The schema is:

```txt
config/sms-rules.schema.json
```

The rules file has four main sections:

- `ignoreRules`: messages that should never create Wallet records.
- `parseRules`: sender/body patterns that extract amount, currency, direction,
  merchant, counterparty, card number, and record date.
- `accountRoutes`: rules that choose the Wallet account after parsing.
- `categorizationRules`: optional merchant/counterparty rules that assign
  category and labels.

Use the synced data together:

- `data/wallet/accounts.json` gives account IDs.
- `data/wallet/categories.json` gives category IDs.
- `data/wallet/labels.json` gives label IDs.
- `data/temp/wallet-records/*.json` shows how records were historically entered.
- `data/temp/*.xml` shows how the bank SMS messages are worded.

The committed rules file is public-safe starter data. Before production, replace
the fake account/category/label IDs in `references`, account route card endings,
and merchant examples with values from your local synced Wallet and SMS data.

Current starter behavior:

- Bank-AlAhly-style messages route to example savings or credit accounts
  depending on the SMS pattern.
- HSBC-style messages route to example checking, rewards, credit, or USD
  accounts depending on account/card/currency patterns.
- Records default to the configured `Personal` label.
- Grocery rules that are known to be shared, such as general groceries and
  veggies/fruits, use the configured `Shared` label instead.
- If no categorization rule matches, the record can still be posted without a
  category.
- Wallet notes are clamped to 255 characters before posting.

After changing rules, run:

```bash
npm run typecheck
npm test
```

## Step 5: Test Locally

Create `.dev.vars` for Wrangler local development:

```env
WALLET_API_BASE=https://rest.budgetbakers.com/wallet
WALLET_API_TOKEN=replace_me
REQUIRE_SMS_GATE_SIGNATURE=false
IDEMPOTENCY_TTL_SECONDS=604800
```

Start the Worker locally:

```bash
npm run dev
```

Health check:

```bash
curl http://localhost:8787/health
```

Manual SMS test:

```bash
curl -X POST http://localhost:8787/sms-webhook \
  -H "Content-Type: application/json" \
  -d '{
    "event": "sms:received",
    "payload": {
      "sender": "HSBC",
      "message": "Your Credit Card ending with *** 7777 has been used for EGP 12.34 on 05/06/2026 at EXAMPLE COFFEE. Your available limit is EGP 9999.00",
      "receivedAt": "2026-06-07T10:42:36.321Z"
    }
  }'
```

There are also REST Client examples in:

```txt
requests/sms-webhook.http
```

When production signature verification is enabled, unsigned manual requests to
the deployed Worker will fail. Test unsigned requests locally with
`REQUIRE_SMS_GATE_SIGNATURE=false`, or send real signed requests from SMS Gate.

## Step 6: Deploy to Cloudflare

Log in:

```bash
npx wrangler login
```

Create a KV namespace for idempotency:

```bash
npx wrangler kv namespace create IDEMPOTENCY
```

Put the returned namespace ID in `wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "IDEMPOTENCY"
id = "replace_with_namespace_id"
```

Set production secrets:

```bash
npx wrangler secret put WALLET_API_TOKEN
```

Generate an SMS Gate signing key:

```bash
openssl rand -hex 32
```

Save that same value in Cloudflare:

```bash
npx wrangler secret put SMS_GATE_SIGNING_KEY
```

For production, keep signature verification enabled in `wrangler.toml`:

```toml
[vars]
WALLET_API_BASE = "https://rest.budgetbakers.com/wallet"
REQUIRE_SMS_GATE_SIGNATURE = "true"
IDEMPOTENCY_TTL_SECONDS = "604800"
```

Deploy:

```bash
npm run deploy
```

Wrangler prints your Worker URL. It will look like:

```txt
https://sms-wallet-webhook.<your-workers-subdomain>.workers.dev
```

The webhook endpoint is:

```txt
https://sms-wallet-webhook.<your-workers-subdomain>.workers.dev/sms-webhook
```

Watch live logs:

```bash
npx wrangler tail sms-wallet-webhook
```

## Step 7: Set Up SMS Gate

Install SMS Gate on the Android phone from the official project:

```txt
https://github.com/capcom6/android-sms-gateway/releases/latest
```

The SMS Gate cloud server setting is not where the Worker URL goes. Leave the
cloud server on the SMS Gate default unless you are self-hosting SMS Gate itself.

Add a webhook for received SMS messages. If the app UI exposes webhooks, use:

```txt
URL:    https://sms-wallet-webhook.<your-workers-subdomain>.workers.dev/sms-webhook
Event:  sms:received
Method: POST
```

If you do not see webhook creation in the app UI, create it through the SMS Gate
API using your SMS Gate account credentials:

```bash
curl -X POST "https://api.sms-gate.app/3rdparty/v1/webhooks" \
  -u "<sms_gate_username>:<sms_gate_password>" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://sms-wallet-webhook.<your-workers-subdomain>.workers.dev/sms-webhook",
    "event": "sms:received"
  }'
```

List configured webhooks:

```bash
curl "https://api.sms-gate.app/3rdparty/v1/webhooks" \
  -u "<sms_gate_username>:<sms_gate_password>"
```

Set the SMS Gate webhook signing key to the same value you stored in the
Cloudflare `SMS_GATE_SIGNING_KEY` secret.

## Day-to-Day Changes

When Wallet accounts, categories, or labels change:

```bash
npm run sync:wallet
```

Then update references in `config/sms-rules.json` if IDs changed.

When a new SMS format appears:

1. Add the message to a local fixture or inspect it in `data/temp/`.
2. Update `parseRules` if the app cannot parse it.
3. Update `accountRoutes` if it routes to the wrong account.
4. Update `categorizationRules` only if you know the category/label.
5. Run `npm run typecheck && npm test`.
6. Deploy.

## Troubleshooting

`wallet_post_failed` with `HTTP 401` usually means the Cloudflare
`WALLET_API_TOKEN` secret is missing, expired, or set to a placeholder. Set the
real token with `npx wrangler secret put WALLET_API_TOKEN` and redeploy.

`sms_parse_unsupported` means no `parseRules` entry matched the SMS body. Add a
parse rule, test it, and deploy.

`account_route_missing` means the SMS parsed successfully but no account route
matched the parsed fields. Add or adjust an `accountRoutes` entry.

Duplicate-looking requests are ignored through Cloudflare KV idempotency. If you
replay the exact same message while testing production, it may be treated as
already processed until the TTL expires.

TLS or handshake errors against `workers.dev` are usually caused by using an old
or incorrect Worker URL. Use the exact URL printed by `npm run deploy`.

If a manual REST Client response tab closes in Cursor, check the REST Client
output panel or temporarily use `curl` from the terminal for the same request.

## Useful Commands

```bash
nvm use 24
npm install
npm run sync:wallet
npm run sync:records
npm run typecheck
npm test
npm run dev
npm run deploy
npx wrangler tail sms-wallet-webhook
```
