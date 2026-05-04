# Delinquency Outreach — Refactor Notes

## What Changed

The original implementation spread all decision logic across 7 Zapier Code steps.
This worked, but had practical limits: no unit tests, poor visibility into why a
message was or wasn't sent, and no way to add scoring logic without re-learning Zapier's
JavaScript environment. The new architecture moves everything into a typed Node.js agent.

| Layer | Before (Zapier) | After (Node.js agent) |
|---|---|---|
| Trigger | Schedule by Zapier (8 AM) | **Kept** — Zapier fires daily POST to `/run` |
| Fetch cases | Zapier Code step | `pipeline/fetchCases.ts` — richer join, log history |
| Tier logic | Zapier Code step | `pipeline/decideAction.ts` — suppression rules + Tier 0 |
| Payment scoring | Not implemented | `pipeline/scoreCase.ts` — gl_transactions analysis |
| Claude call | Zapier Code step | `pipeline/draftMessage.ts` — full prompt, validation |
| SMS delivery | **Kept** — Twilio step | `pipeline/sendMessage.ts` → POSTs to existing Twilio relay Zap |
| Supabase update | Zapier Code step | `pipeline/logOutreach.ts` — atomic log + case update |
| Manual override | Separate Zap | Same `/run` endpoint, `mode: "manual"` in POST body |
| Observability | Zap history only | Structured JSON console logs + `RunSummary` on each run |

The `appfolio_sync.js` script is unchanged.

---

## New Decision Logic

### Tier 0 — Early Window
Before a case technically has "days past due," the agent can send a warm nudge
if the tenant is past their historical pay day and hasn't paid yet. Requires
`typical_pay_day` to be set (populated by `scoreCase.ts` from `gl_transactions`).

### Installment Guard
Tenants who regularly split rent into 2+ payments won't receive a reminder if
they've already paid ≥ 50% of their monthly rent this month.

### ACH Pending Suppression
If a tenant pays via eCheck or ECP (ACH), the agent gives 3 days for the
payment to clear before sending another message.

### Portal Nudge
A one-time portal signup message replaces the standard payment reminder for
tenants who haven't activated their online account. Fired once (when
`contact_attempt_count = 0`), logged with `trigger_day = -1`.

---

## Running Locally

```bash
# 1. Install dependencies
npm install

# 2. Copy and fill in environment variables
cp .env.example .env
# Edit .env — at minimum set SUPABASE_URL, SUPABASE_ANON_KEY, ANTHROPIC_API_KEY

# 3. Run the agent (server starts on PORT, default 3000)
npm start

# 4. Test with a manual trigger
curl -X POST http://localhost:3000/run \
  -H "Authorization: Bearer your-webhook-secret" \
  -H "Content-Type: application/json" \
  -d '{"mode": "full"}'

# 5. Health check
curl http://localhost:3000/health
```

---

## DRY_RUN Mode

Safe to run against the production database. Reads all live data, runs the
full decision pipeline, but:
- Does **not** call the Claude API
- Does **not** POST to the Twilio relay
- Does **not** write to `delinquency_outreach_log`
- Does **not** update any `delinquency_cases` fields

```bash
# Option A: env var in shell
DRY_RUN=true npm start

# Option B: npm script shortcut
npm run test:dry
```

**Recommended sequence before going live:**
1. Run `DRY_RUN=true` and review console output for all cases
2. Verify tier assignments look correct for each tenant
3. Verify suppression decisions (especially installment guard and ACH pending)
4. Flip `DRY_RUN=false` and do a single manual trigger for one low-stakes case
5. Enable the daily Zapier schedule

---

## Deploying to Railway or Render

### Railway

```bash
# Install Railway CLI
npm install -g @railway/cli
railway login
railway init
railway up
```

In the Railway dashboard:
- Add all environment variables from `.env.example`
- Set start command: `npm run start:prod` (runs compiled JS)
- Or use: `npm start` (runs ts-node directly — fine for low-traffic)
- Railway auto-assigns a public URL — copy it for the next step

### Render

1. Connect your GitHub repo in the Render dashboard
2. Create a new **Web Service**
3. Build command: `npm install && npm run build`
4. Start command: `npm run start:prod`
5. Add all environment variables in the Render dashboard

---

## Updating Zapier to Point to the New Agent

### Daily cron Zap

Open the existing "Delinquency Outreach — Daily Trigger" Zap:

1. Remove the old Code steps (Steps 2–7)
2. Replace them with a single **Webhooks by Zapier** step:
   - Method: `POST`
   - URL: `https://your-agent-url.railway.app/run`
   - Headers:
     - `Authorization`: `Bearer your-webhook-secret`
     - `Content-Type`: `application/json`
   - Body (JSON):
     ```json
     { "mode": "full" }
     ```
3. The Twilio step stays in Zapier and continues to handle actual SMS delivery.
   The agent POSTs `{ to, body }` to `ZAPIER_TWILIO_WEBHOOK_URL`.

### Manual override

POSTing to `/run` with `mode: "manual"` replaces the old manual override Zap entirely:

```bash
curl -X POST https://your-agent-url.railway.app/run \
  -H "Authorization: Bearer your-webhook-secret" \
  -H "Content-Type: application/json" \
  -d '{"mode": "manual", "case_id": "uuid-here", "override_tier": 3}'
```

The old "Delinquency Case — Manual Trigger" Zapier Zap can be turned off.

---

## Running the Database Migration

```sql
-- In Supabase SQL Editor → paste contents of migrations/002_agent_fields.sql
-- The migration is idempotent and safe to re-run.
```

New columns added to `delinquency_cases`:
- `typical_pay_day` — median pay day from history
- `pay_consistency` — early / mid / late
- `is_installment_payer` — boolean
- `cumulative_paid_this_month` — refreshed each pipeline run
- `monthly_rent_amount` — from rent_roll or appfolio_sync
- `online_portal_activated` — false triggers one-time portal nudge
- `seatac_property` — enables SeaTac-specific compliance language
- `payment_type` — eCheck / CC / ECP (ACH suppression)

---

## Observability

Every case produces a structured JSON log line. Pipe to your preferred log tool.

```jsonc
// Suppressed case
{"timestamp":"2026-03-30T08:01:23Z","case_id":"...","tenant_name":"Sarah Johnson","property":"Rainier Vista","action":"suppressed","suppression_reason":"contacted_recently"}

// Sent case
{"timestamp":"2026-03-30T08:01:24Z","case_id":"...","tenant_name":"Mike Torres","property":"Cascade Arms","action":"sent","tier":2,"message_preview":"Hi Mike, your balance of $1,200.00..."}

// Error (does not stop other cases)
{"timestamp":"2026-03-30T08:01:25Z","case_id":"...","tenant_name":"Amy Chen","property":"Bon Vista","action":"error","error":"sendMessage: phone number could not be normalized from \"\""}

// End-of-run summary
{"timestamp":"2026-03-30T08:01:30Z","event":"run_complete","summary":{"total_cases":14,"contacted":8,"suppressed_by_reason":{"contacted_recently":4,"installment_partial_paid":1},"escalated":1,"errors":1,"dry_run":false,"duration_ms":7231}}
```

---

## Schema Assumptions

`scoreCase.ts` queries `gl_transactions` with these assumed column names:
- `unit_id` — links to `delinquency_cases.unit_id`
- `transaction_date` — date of transaction
- `amount` — positive for payments received
- `transaction_type` — string containing "payment", "receipt", "cash", "check", or "ach"
- `description` — optional free-text

If your `gl_transactions` table uses different column names, update the
`GlTransaction` interface and query in `agent/pipeline/scoreCase.ts`.

`rent_roll` is assumed to have:
- `unit_id` — join key
- `monthly_rent` — numeric rent amount

---

## Owner Signature (Tier 4 messages only)

```
Grant Carlson | Head of Operations, Milestone Properties
(C) 206-553-9098  |  (O) 206-775-7335
```
