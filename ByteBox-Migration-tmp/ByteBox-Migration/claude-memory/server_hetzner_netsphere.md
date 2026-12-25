---
name: Hetzner — netsphere-prod (Shubhly LIVE; StepzSync planned co-tenant)
description: Nuremberg CPX42 at 91.99.100.173. Ubuntu 24.04. AS OF 2026-05-11 hosts Shubhly (https://shubhly.in) via docker-compose + Caddy on the host. Coolify is installed but unused for Shubhly. StepzSync co-tenancy still planned but not yet deployed.
type: server
originSessionId: 6c6944ed-2e12-4474-83d7-a7bdb0696ef8
---
**Box:** `netsphere-prod` — Hetzner Cloud CPX42 in Nuremberg (eu-central).

- **IPv4:** `91.99.100.173`
- **Type:** CPX42 — 8 vCPU AMD EPYC-Genoa @ 2.0 GHz (4th gen Zen 4), 16 GB RAM, 320 GB NVMe (~301 GB usable on `/dev/sda1`)
- **OS:** Ubuntu 24.04.4 LTS (Noble Numbat), kernel 6.8.0-107-generic
- **Backups:** ✅ Enabled (+20% surcharge)
- **Cost:** ~$36/mo all-in
- **Provisioned:** 2026-05-09
- **Owner project:** StepzSync race backend migration (Firebase → Hetzner hot path)
- **Latency from India (Mac):** ~150ms RTT typical (one outlier 186ms in initial ping). Acceptable for step-sync workload; if real-time race UX needs <100ms, consider Singapore read replica later.

**Access:**
- SSH key: `~/.ssh/id_ed25519` (same key used for vehicleduniya-prod and charamshukh)
- Login: `ssh root@91.99.100.173` (root SSH still enabled — fresh box, harden before prod traffic)

**State at provision (2026-05-09):**
- Bare Ubuntu 24.04. **No swap configured** (Hetzner default — add 4 GB swapfile as safety net for memory spikes; Postgres workloads tolerate but benefit from emergency swap).
- No firewall rules at OS level. Hetzner Cloud Firewall recommended at network level (allow 22/80/443 only).
- No services installed. Needs: Caddy + Postgres 16 + Redis + Node 20 + PM2/systemd.
- Hostname already set to `netsphere-prod`.

**Hardening checklist (before any prod traffic):**
1. `apt update && apt upgrade -y` and reboot
2. Create `deploy` user (matches vehicleduniya-prod convention), copy SSH key, add to sudo
3. `/etc/ssh/sshd_config`: disable root login (`PermitRootLogin no`), disable password auth (`PasswordAuthentication no`)
4. UFW rules: `22, 80, 443/tcp` allow, default deny inbound
5. Hetzner Cloud Firewall: same rules at network edge (defence in depth)
6. Add 4 GB swapfile (`fallocate -l 4G /swapfile`, mkswap, swapon, /etc/fstab)
7. Install fail2ban
8. Set timezone to UTC for consistency with Postgres (`timedatectl set-timezone UTC`)

**Stack to install:**
- **Caddy** (same pattern as vehicleduniya-prod / charamshukh — Cloudflare Origin TLS in front)
- **PostgreSQL 16** (apt or official repo) — for races, participants, leaderboards
- **Redis** — for hot leaderboard cache, Socket.io adapter, BullMQ scheduled jobs
- **Node.js 20 LTS** (NodeSource repo) — Express API + Socket.io
- **PM2 or systemd** — for keeping API + workers alive
- **Firebase Admin SDK** in the Node app — to validate Firebase ID tokens issued to the Flutter client

**Layout (proposed, mirroring vehicleduniya `/srv/web/<domain>/`):**
- `/srv/api/stepzsync/` — Node API code
- `/var/lib/postgresql/16/main/` — Postgres data dir (default)
- `/etc/caddy/Caddyfile` — reverse proxy config
- `/etc/redis/redis.conf` — Redis config (bind 127.0.0.1, no remote)

**DNS to set up (in Cloudflare):**
- `api.stepzsync.com` → `91.99.100.173` (proxied, orange cloud)
- Origin Certificates from Cloudflare for Caddy

**Why:** Originally provisioned to host StepzSync's race + step-sync hot path off Firebase. As of 2026-05-10 also planned to co-host Sevana's Next.js web app (separate Coolify application, separate Postgres/Redis instances, separate Docker network — see `project_sevana.md` and `~/Development/sevana/DEPLOYMENT.md`). The 8c/16GB box has headroom for both, but watch RAM if Sevana takes off.

**Co-tenant resource budget (planned):**
- Sevana app + worker + Soketi: ~4 GB RAM, 2 vCPU
- Sevana Postgres: ~4 GB RAM
- Sevana Redis: ~1 GB RAM
- StepzSync Node API + workers: ~4 GB RAM
- System reserve: ~3 GB RAM
- If load grows past this, snapshot + resize to CCX series (dedicated cores).

**How to apply:**
- Two projects share this box — never put StepzSync into the Shubhly Postgres or vice versa. Use separate databases on the host's docker-compose, not a shared instance.
- Same SSH key as other Hetzner boxes — no new keypair needed.
- For Shubhly deploys: see the LIVE STATE section below — docker-compose, NOT Coolify-managed.
- For StepzSync backend changes: deploy target is this same box, separate docker-compose stack at `/srv/stepzsync/` when it lands.

---

## LIVE STATE (as of 2026-05-11) — Shubhly stack

The box was provisioned + hardened on 2026-05-11. Coolify v4 was installed via `~/Development/sevana/scripts/setup-hetzner.sh` but **the Shubhly app does NOT run through Coolify** — direct docker-compose + Caddy on the host is simpler for a single-tenant box.

**Hardened state:**
- ✅ apt updated, fail2ban enabled, unattended-upgrades on
- ✅ 4 GB swap (`/swapfile`, swappiness=10)
- ✅ UFW active: allow 22 (SSH) + 80 (HTTP) + 443 (HTTPS) + 6001 (Coolify realtime, unused)
- ⚠️ Root SSH still enabled (not yet hardened — TODO: create `deploy` user + disable root)
- Hostname: `netsphere-prod`

**Layout (at `/srv/shubhly/`):**
```
/srv/shubhly/
├── docker-compose.yml    # 4 services: pg + redis + soketi + app
├── .env                  # chmod 600 — DB password, MSG91 keys, AUTH_SECRET, etc.
├── migration.sql         # one-off seed (drizzle/0000_init.sql copy)
└── seed-prod.sql         # one-off coupon + pros bootstrap (already applied)
```

**Services running:**
| Container | Image | Internal Port | Host Port |
|---|---|---|---|
| `shubhly-app` | `ghcr.io/netsphereofficial-jpg/sevana:latest` | 3000 | 127.0.0.1:3000 |
| `shubhly-pg` | `postgres:16-alpine` | 5432 | (internal only) |
| `shubhly-redis` | `redis:7-alpine` | 6379 | (internal only) |
| `shubhly-soketi` | `quay.io/soketi/soketi:1.6-16-alpine` | 6010 | 127.0.0.1:6010 |

Coolify also has its own stack running (`coolify`, `coolify-db`, `coolify-redis`, `coolify-realtime` on ports 6001-6002 + 8000). These don't conflict with Shubhly because Soketi was bound to 6010 to avoid 6001 collision.

**Reverse proxy: Caddy 2.11.2 on the host** (not in Docker). Config at `/etc/caddy/Caddyfile`:
- `shubhly.in` + `www.shubhly.in` → `127.0.0.1:3000` (Next.js app)
- `shubhly.com` + `www.shubhly.com` → 301 redirect to `https://shubhly.in`
- `ws.shubhly.in` → `127.0.0.1:6010` (Soketi WebSockets)
- Let's Encrypt certs auto-provisioned for all 5 hostnames. Renewal automatic.
- Security headers (HSTS preload, X-Content-Type-Options, X-Frame-Options, Permissions-Policy) baked in. `-Server` to suppress fingerprinting.

**DNS:** Cloudflare zones for both `shubhly.in` + `shubhly.com`, NS `ethan.ns.cloudflare.com` + `val.ns.cloudflare.com`. SSL/TLS mode is **Full** (origin cert is Let's Encrypt — would be "Full (strict)" if we want to validate origin chain; currently Full).

**Production env file** (`/srv/shubhly/.env`, chmod 600):
- `DATABASE_URL=postgres://shubhly:<pg-pw>@pg:5432/shubhly`
- `REDIS_URL=redis://redis:6379`
- `AUTH_SECRET` (32-byte rand)
- `SOKETI_SECRET` + `SOKETI_KEY` + `SOKETI_APP_ID=shubhly`
- `NEXT_PUBLIC_MSG91_WIDGET_ID=36656b6d3552313039373432`
- `NEXT_PUBLIC_MSG91_TOKEN_AUTH=515542THY0A44G6a01e6b6P1`
- `MSG91_AUTH_KEY=515542AeKOWkV16a01e7baP1`
- `MOCK_OTP=false` + `NEXT_PUBLIC_OTP_IS_MOCK=false` (real MSG91 in widget mode)
- `NEXT_PUBLIC_UPI_VPA=8349337625@hdfc` etc.
- A local backup is at `~/Development/sevana/.env.prod.local` (gitignored).

**GHCR pull credentials:** root user already docker-logged-in to GHCR with the gh CLI's token. `docker pull` from `ghcr.io/netsphereofficial-jpg/sevana:latest` works without re-auth.

**Database state (last verified 2026-05-11):**
- 7 services, 15 packages, 174 checklist stages
- 4 coupons (JBP100, CLEAN20, WELCOME150, SHUBHLY50)
- 6 professionals
- N users + bookings (live data)

**Standard redeploy:**
```bash
ssh root@91.99.100.173 'cd /srv/shubhly && docker compose pull app && docker compose up -d app'
```
That pulls the latest GHCR image (CI built it on every push to main) and rolls the app container. Postgres + Redis + Soketi stay running. Healthcheck takes ~10s to flip green.

**Watching logs (after observability commit landed):**
```bash
ssh root@91.99.100.173 'docker logs -f shubhly-app 2>&1 | grep "^{" | jq -c .'
```
See `~/Development/sevana/LOGGING.md` for grep+jq recipes.

**StepzSync co-tenancy status:** Not yet deployed. When it lands, plan is `/srv/stepzsync/docker-compose.yml` with its own pg/redis/api containers on a separate Docker bridge network. Caddy already has the host:443 listener; add a new server block.
