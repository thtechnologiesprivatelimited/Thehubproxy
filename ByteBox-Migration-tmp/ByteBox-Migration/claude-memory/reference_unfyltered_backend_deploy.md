---
name: reference_unfyltered_backend_deploy
description: Unfyltered Go API (unfyltered-api) prod deploy runbook — push to main + run deploy.sh on netsphere-prod
metadata: 
  node_type: memory
  type: reference
  originSessionId: 979b667b-b3b7-494b-a24c-46559df412c2
---

Canonical deploy procedure for the **unfyltered-api** Go backend (prod = `https://api.unfyltered.com`). Server is netsphere-prod `root@91.99.100.173` (see [[server_hetzner_netsphere.md]]); stack lives at `/srv/unfyltered/` (docker compose: api, worker, centrifugo, postgres, valkey, livekit). Related: [[reference_unfyltered_auth_loop_fix]], app-side release = [[reference_unfyltered_release]].

**One-time-per-deploy steps (from ~/Development/unfyltered-api):**
1. `git add <files> && git commit` (conventional-commit msg; end with the Co-Authored-By line). Repo is on `main`, origin = github netsphereofficial-jpg/unfyltered-api (HTTPS, push works).
2. `git push origin main`.
3. `ssh root@91.99.100.173 'bash /srv/unfyltered/deploy.sh'` — safe to run by hand; idempotent.

**What `/srv/unfyltered/deploy.sh` does:**
- `git -C src fetch origin main && git -C src reset --hard origin/main` (deploys exactly origin/main HEAD — local server edits are discarded).
- `docker compose build api`.
- Runs goose migrations: `docker compose run --rm --no-deps --entrypoint /app/goose api -dir /app/migrations postgres "$DATABASE_URL" up` (DB_URL read from `/srv/unfyltered/.env`). No new migration files → "no migrations to run".
- `docker compose up -d api worker centrifugo` (recreates → brief ~5–10s api blip).
- `sleep 3 && curl -fsS http://127.0.0.1:8100/healthz` → prints `{"db":"up","status":"ok"}` + "deploy OK".

**Verify after:** `curl -fsS https://api.unfyltered.com/healthz`; `docker logs unfyltered-api --since 90s` should show `"msg":"api listening","port":"8080","env":"production"`.

**CI note:** a `.github/workflows/ci.yml` change gates the CI `docker`+`deploy` jobs behind `workflow_dispatch` OR a push to main whose commit message contains `[deploy]` (older origin behavior = deploy on every main push). Manual `deploy.sh` always works regardless of CI. So to deploy via CI, put `[deploy]` in the commit message; otherwise deploy by hand.

**DB access:** `docker exec -i unfyltered-postgres psql -U unfyltered -d unfyltered` (local trust socket — no password needed; do NOT dump env/creds). Migration version: `select max(version_id) from goose_db_version;` (was 33 on 2026-06-20).
