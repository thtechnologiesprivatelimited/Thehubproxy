---
name: reference_unfyltered_seo_engine
description: Unfyltered automated SEO blog engine — Gemini writes a dating post daily and auto-publishes it LIVE to unfyltered.com
metadata: 
  node_type: memory
  type: reference
  originSessionId: 6b852203-d6b4-4eaf-8513-93dd55cfb11e
---

Automated SEO blog engine for `unfyltered.com` — **LIVE since 2026-06-21**. Gemini writes a dating-angled post daily and it auto-publishes to the Astro marketing site [[project_unfyltered]] with no human in the loop.

**Pipeline (all in `unfyltered-api`):** asynq cron `content:plan` (`0 2 * * *` IST) → topic-bank gap-select → Gemini Google-Search **grounding** (themes only, no numbers) → **write on `gemini-2.5-pro`** (`CONTENT_WRITER_MODEL`; flash was too inconsistent) → self-critique → hard quality gates → enqueue `content:publish` at a **random IST time** (`ProcessAt`) → GitHub Contents API PUT `.md` to `unfyltered-site` `main` → **CI `deploy.yml` auto-builds+rsyncs to the box** → live. A failed gate skips the day. Files: `internal/jobs/content_{generation,publish,topics,quality,github}.go`, `internal/ai/content.go`, `ai.go` (`GenerateGrounded`, `GenerateJSONOpts` with model/maxTokens/thinkingBudget). Manual trigger: **`POST /internal/content/run`** (X-Internal-Token).

**Hard-won tuning lessons (don't regress):**
- `ai.GenerateJSON` MUST concatenate **all** candidate `Parts` — Gemini splits long JSON across parts; reading `Parts[0]` truncated every long post.
- **Ban statistics entirely** — even pro fabricated future-dated stats ("61% in 2025"); the writer now works purely qualitatively, the critic flags any stat/percentage/year-claim as a fabrication risk.
- Writer needs `maxOutputTokens` high (32768) + a bounded thinking budget; quality gate normalizes site-absolute internal links to relative; CTA must be exact `/#download`; no competitor app names even if grounding mentions them.

**Quality bar proven:** generated posts hit critique 0.95, ~1050-1320 words, similarity ~0.01, 0 em-dashes, real India texture, valid FAQ + internal links. First two posts live: `/blog/what-to-write-on-dating-profile/`, `/blog/first-date-safety-tips-for-women-india/`.

**Email alert:** on each LIVE publish the publisher emails `CONTENT_NOTIFY_EMAIL` (= netsphere.official@gmail.com) a high-importance alert (title + live URL) via the existing SMTP transport (`SMTP_FROM=hello@unfyltered.com`); `EmailMeta.Important` adds X-Priority/Importance headers. Best-effort, never blocks publish. Verified working 2026-06-21.

**Server state (netsphere-prod `/srv/unfyltered/.env`):** `CONTENT_ENGINE_ENABLED=true`, `CONTENT_DRY_RUN=false` (set true → drafts go to `content-bot` branch for review instead of publishing), `CONTENT_NOTIFY_EMAIL=netsphere.official@gmail.com`. `CONTENT_GITHUB_TOKEN` is set. **⚠️ SECURITY DEBT: that token is Nikhil's BROAD classic PAT (admin:org, delete_repo) pasted under time pressure — ROTATE to a fine-grained token scoped to `unfyltered-site` Contents:write, and revoke the old one (it's also in chat history).** `DEPLOY_SSH_KEY` secret on `unfyltered-site` repo = a dedicated `unfyltered-site-ci-deploy` ed25519 key authorized in root@91.99.100.173 authorized_keys.

**Docroot fact:** `unfyltered.com` serves from **`/var/www/unfyltered`** (server Caddy `/etc/caddy/sites/unfyltered.caddy`); the repo copy `unfyltered-api/deploy/sites/unfyltered.caddy` saying `/srv/static/unfyltered` is STALE. `package.json` `npm run deploy` (build+rsync over SSH) is the manual deploy and is correct. Deferred v2: Meta social distribution at IST peak hours, white-hat backlink-outreach drafting (placement NEVER automated). Worker deploy runbook: [[reference_unfyltered_backend_deploy]].
