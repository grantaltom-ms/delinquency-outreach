# AGENTS.md

## Cursor Cloud specific instructions

### What this repo is

Single-product Node.js/TypeScript repo: **Milestone Delinquency Outreach Agent** (Express). Optional sibling package in `scripts/` for AppFolio CSV → Supabase sync. See `README_REFACTOR.md` for architecture; `README.md` for Zapier/AppFolio ops.

### Services

| Service | When needed |
|---------|-------------|
| **Agent** (`npm start` / `npm run test:dry`) | Primary dev surface — `GET /health`, `POST /run`, `POST /inbound` |
| **Supabase** (hosted) | Required for pipeline and sync script; no local DB in repo |
| **Anthropic / Zapier Twilio / Twilio** | Only for live (non–`DRY_RUN`) outbound SMS |

### Commands (standard)

From repo root:

- Install: `npm install` and `cd scripts && npm install`
- Build: `npm run build` (output in `dist/`)
- Dev server: `cp .env.example .env` then fill secrets; `npm run test:dry` for safe pipeline against live DB (reads only, no sends/writes)
- Prod-style run: `npm run build && npm run start:prod`

Sync script (from `scripts/`): `node appfolio_sync.js /path/to/delinquency.csv` with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (or anon key).

### Non-obvious gotchas

- **`ANTHROPIC_API_KEY` is required at process startup** even when `DRY_RUN=true` (imported in `agent/lib/claude.ts` before dry-run branches). Use any non-empty placeholder locally if you only need `/health` or Supabase-only dry runs.
- **`SUPABASE_URL` and `SUPABASE_ANON_KEY` must be valid** for `POST /run` to complete; invalid keys fail in `fetchCases` with `Invalid API key`.
- **`ZAPIER_WEBHOOK_SECRET`**: if unset, `/run` is unprotected; set it in `.env` and pass `Authorization: Bearer <secret>` on manual triggers.
- **No ESLint/Jest in repo** — validation is `npm run build` and manual HTTP checks.
- **Background dev server**: use tmux (e.g. session `delinquency-agent`) because the Express process is long-lived; default port **3000** (`PORT` in `.env`).
- Apply SQL in `migrations/*.sql` in the Supabase SQL Editor before expecting cases in the pipeline.
