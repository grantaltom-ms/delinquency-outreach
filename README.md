# Delinquency Outreach System — Milestone Properties

One-way personalized SMS outreach for past-due tenants. Triggered daily via Zapier,
drafted by Claude AI, delivered via Twilio. Tenant data sourced from AppFolio CSV exports.

---

## File Structure

```
delinquency-outreach/
├── migrations/
│   └── 001_delinquency_tables.sql   # Supabase schema
├── zapier/
│   ├── daily_trigger_zap.js         # Daily 8 AM outreach Zap (all steps)
│   └── manual_override_zap.js       # Webhook-triggered manual send (all steps)
├── scripts/
│   ├── appfolio_sync.js             # AppFolio CSV → Supabase sync
│   └── package.json
└── README.md
```

---

## Environment Variables

Set these in your shell profile or a `.env` file (never commit secrets):

| Variable | Used By | Description |
|---|---|---|
| `SUPABASE_URL` | sync script | `https://augbrysfqwgekfhfokco.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | sync script | Service role key (full access, use for scripts) |
| `SUPABASE_ANON_KEY` | Zapier stored secret | Anon key (used inside Zap code steps) |
| `ANTHROPIC_API_KEY` | Zapier stored secret | Claude API key |
| `TWILIO_ACCOUNT_SID` | Zapier Twilio step | Twilio account SID |
| `TWILIO_AUTH_TOKEN` | Zapier Twilio step | Twilio auth token |
| `TWILIO_FROM_NUMBER` | Zapier Twilio step | Your Twilio number in E.164 (+12065551234) |

---

## Step 1 — Create the Supabase Tables

1. Open the Supabase dashboard → project `augbrysfqwgekfhfokco`
2. Navigate to **SQL Editor**
3. Paste the contents of `migrations/001_delinquency_tables.sql`
4. Click **Run**

This creates two tables:

- **`delinquency_cases`** — one row per active/resolved tenant delinquency
- **`delinquency_outreach_log`** — immutable audit log of every message sent

The migration is idempotent (`CREATE TABLE IF NOT EXISTS`, `DO $$ ... IF NOT EXISTS $$`
for policies) and safe to re-run.

> **Note on RLS policies:** The migration grants the `anon` key full read/write access
> to both tables so Zapier can operate without additional auth. For tighter security,
> switch Zapier to the `service_role` key and remove the anon policies.

---

## Step 2 — Configure the Daily Outreach Zap

Open Zapier and create a new Zap named **"Delinquency Outreach — Daily Trigger"**.

### Step 1: Trigger — Schedule by Zapier
- Frequency: **Every day**
- Time of day: **8:00 AM**
- Time zone: **US/Pacific**

### Step 2: Code by Zapier (JavaScript)
- Paste the code block under `-- PASTE INTO ZAPIER STEP 2 --` from `daily_trigger_zap.js`
- Configure **Input Data**:
  | Key | Value |
  |---|---|
  | `supabase_url` | `https://augbrysfqwgekfhfokco.supabase.co` |
  | `supabase_anon_key` | *(stored secret — your Supabase anon key)* |

### Step 3: Filter by Zapier
- Only continue if: **Step 2 `count`** (Number) **Greater than** `0`

### Step 4: Code by Zapier (JavaScript)
- Paste the code block under `-- PASTE INTO ZAPIER STEP 4 --` from `daily_trigger_zap.js`
- Configure **Input Data**:
  | Key | Value |
  |---|---|
  | `cases_json` | *(map from Step 2 `cases_json`)* |

### [Insert] Looping by Zapier
- Add a **Looping by Zapier** step between Step 4 and Step 5
- Set **Values** → map from Step 4 `qualifying_cases_json`
- This causes Steps 5–7 to run once per qualifying tenant

### Step 5: Code by Zapier (JavaScript)
- Paste the code block under `-- PASTE INTO ZAPIER STEP 5 --` from `daily_trigger_zap.js`
- Configure **Input Data**:
  | Key | Value |
  |---|---|
  | `case_id` | Loop Item `case_id` |
  | `tenant_name` | Loop Item `tenant_name` |
  | `property_name` | Loop Item `property_name` |
  | `balance_due` | Loop Item `balance_due` |
  | `days_past_due` | Loop Item `days_past_due` |
  | `phone_number` | Loop Item `phone_number` |
  | `message_tier` | Loop Item `message_tier` |
  | `contact_attempt_count` | Loop Item `contact_attempt_count` |
  | `is_seatac` | Loop Item `is_seatac` |
  | `notes` | Loop Item `notes` |
  | `anthropic_api_key` | *(stored secret — your Anthropic API key)* |

### [Optional] Filter before Twilio
Add a **Filter by Zapier** step:
- Only continue if: Step 5 `error` **Does not exist** AND Step 5 `phone_number` **Exists**

### Step 6: Twilio — Send SMS
- Account SID / Auth Token: *(stored credential)*
- From Number: *(your Twilio number)*
- To Number: → map from Step 5 `phone_number`
- Message: → map from Step 5 `message_body`

### Step 7: Code by Zapier (JavaScript)
- Paste the code block under `-- PASTE INTO ZAPIER STEP 7 --` from `daily_trigger_zap.js`
- Configure **Input Data**:
  | Key | Value |
  |---|---|
  | `case_id` | Step 5 `case_id` |
  | `days_past_due` | Step 5 `days_past_due` |
  | `message_body` | Step 5 `message_body` |
  | `claude_prompt` | Step 5 `claude_prompt` |
  | `message_tier` | Step 5 `message_tier` |
  | `contact_attempt_count` | Loop Item `contact_attempt_count` |
  | `supabase_url` | `https://augbrysfqwgekfhfokco.supabase.co` |
  | `supabase_anon_key` | *(stored secret)* |

---

## Step 3 — Configure the Manual Override Zap

Create a second Zap named **"Delinquency Case — Manual Trigger"**.

### Step 1: Trigger — Webhooks by Zapier (Catch Hook)
- Copy the generated webhook URL — this is what you POST to

**Webhook payload format:**
```json
{
  "case_id": "uuid-of-the-case",
  "override_tier": 3,
  "custom_note": "Optional context for Claude — e.g. tenant called, paying Friday"
}
```

**To trigger from the command line:**
```bash
curl -X POST https://hooks.zapier.com/hooks/catch/YOUR_HOOK_ID/ \
  -H "Content-Type: application/json" \
  -d '{"case_id":"uuid-here","override_tier":3,"custom_note":"Tenant agreed to pay by Friday"}'
```

### Steps 2–5
- Paste each code block from `manual_override_zap.js` into the corresponding
  Code by Zapier steps
- Map inputs as documented in the inline comments at the top of each step

---

## Step 4 — Run the AppFolio Sync Script

### Install dependencies
```bash
cd delinquency-outreach/scripts
npm install
```

### Export the delinquency report from AppFolio

1. Log into AppFolio → **Reports** → **Delinquency Report**
2. Set the date range to **current** (or as needed)
3. Click **Export to CSV**
4. Save the file (e.g. `delinquency_2026-03-30.csv`)

**Required CSV columns** (AppFolio's default export should include these):
```
Tenant Name, Unit, Property, Phone, Email, Balance Due, Days Past Due, AppFolio Tenant ID
```

> If your AppFolio export uses different column names, update the field references
> in `appfolio_sync.js` (look for `row['Tenant Name']` etc.).

### Run the sync
```bash
export SUPABASE_URL=https://augbrysfqwgekfhfokco.supabase.co
export SUPABASE_SERVICE_ROLE_KEY=your-service-role-key-here

node appfolio_sync.js /path/to/delinquency_2026-03-30.csv
```

**Example output:**
```
============================================================
AppFolio → Supabase Delinquency Sync
File: /Users/grant/Downloads/delinquency_2026-03-30.csv
Time: 2026-03-30T08:00:00.000Z
============================================================
Rows found in CSV: 14
------------------------------------------------------------
  NEW CASE: Sarah Johnson @ Rainier Vista Apts | $850.00 | 3 days past due
  UPDATED: Mike Torres @ Cascade Arms | Balance: $1,200.00 → $1,200.00 | Days: 8 → 10
  RESOLVED: Amy Chen — balance cleared
------------------------------------------------------------
SYNC COMPLETE
  New cases inserted: 8
  Cases updated:      4
  Cases resolved:     1
  Rows skipped:       1
  Errors:             0
============================================================
```

### Automate the sync (optional)
Add to crontab to run nightly after AppFolio generates its report:
```
0 7 * * * SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node /path/to/appfolio_sync.js /path/to/latest_export.csv >> /var/log/appfolio_sync.log 2>&1
```

---

## Message Tiers Reference

| Tier | Days Past Due | Tone | Max Length |
|---|---|---|---|
| 1 | 1–4 | Warm, friendly reminder | 160 chars |
| 2 | 5–9 | Firm with mild urgency | 160 chars |
| 3 | 10–19 | Final notice, formal action possible in 5 days | 320 chars |
| 4 | 20+ | Escalation; account flagged; Grant's cell number included | 320 chars |

**Contact frequency:** A case will not receive more than one message per 4 days,
even if the daily Zap runs every day.

**Tier 4 auto-escalation:** When `days_past_due >= 20`, the case `status` is
automatically set to `escalated` in Supabase after the message is sent.

---

## SeaTac Properties

Any property whose name contains "SeaTac" or "Sea-Tac" is automatically flagged
by the Zapier code as `is_seatac: yes`. This causes Claude to include a modified
instruction that avoids implying imminent formal action, per
**SeaTac Municipal Code Chapter 4.05**, which requires additional advance notice
before formal proceedings.

Review SeaTac cases manually before escalating to Tier 3 or 4.

---

## Compliance Notes

- All messages are governed by **Washington State RCW 59.18** (Residential Landlord-Tenant Act)
- The word "eviction" is never used in Tier 1, 2, or 3 messages
- No specific eviction dates are ever stated in automated messages
- Every Claude prompt includes the full `MESSAGE_GUARDRAILS` constant for compliance traceability
- Full prompts are stored in `delinquency_outreach_log.claude_prompt_used` for audit

---

## Viewing Audit Logs

In Supabase SQL Editor:
```sql
-- All messages sent in the last 7 days
SELECT
    c.tenant_name,
    c.property_name,
    c.balance_due,
    l.message_channel,
    l.trigger_day,
    l.message_body,
    l.sent_at,
    l.delivery_status
FROM delinquency_outreach_log l
JOIN delinquency_cases c ON c.id = l.case_id
WHERE l.sent_at >= now() - interval '7 days'
ORDER BY l.sent_at DESC;

-- All escalated cases
SELECT * FROM delinquency_cases
WHERE status = 'escalated'
ORDER BY days_past_due DESC;

-- Cases that haven't been contacted in 5+ days
SELECT * FROM delinquency_cases
WHERE status = 'open'
  AND (last_contact_date IS NULL OR last_contact_date < current_date - 5)
ORDER BY days_past_due DESC;
```

---

## Owner Signature (embedded in Tier 4 messages via Claude prompt)

```
Grant Carlson | Head of Operations, Milestone Properties
(C) 206-553-9098  (O) 206-775-7335
```
