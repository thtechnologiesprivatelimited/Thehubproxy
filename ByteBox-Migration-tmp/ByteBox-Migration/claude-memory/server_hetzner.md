---
name: Hetzner production server
description: Multi-project static-hosting + future containerized-apps box at 89.167.116.108. Hosts vehicleduniya.com today; structured for additional projects (Saaheba, etc.) on the same machine.
type: server
originSessionId: f69490fa-420d-433f-ba59-eb3a5902d419
---
# Hetzner production server — `vehicleduniya-prod`

User's primary production VPS. Set up clean on **2026-05-03** with a multi-project layout. Whenever the user mentions "the server", "the Hetzner box", "deploy this", "the production server", or names a domain pointing here, this is what they mean.

## Identity

- **Provider:** Hetzner Cloud
- **Order:** CCX33 (32 GB RAM dedicated vCPU), order ID `#122936365`
- **Location:** `ubuntu-32gb-hel1-1` → Helsinki
- **OS:** Ubuntu 24.04.4 LTS, kernel 6.8 x86_64
- **IPv4:** `89.167.116.108`
- **IPv6 prefix:** `2a01:4f9:c010:8b11::/64` (no AAAA records yet)
- **Hostname:** `vehicleduniya-prod`
- **Timezone:** `Asia/Kolkata` (IST +0530)

## SSH access (from this Mac)

- `ssh root@89.167.116.108` — root, full access
- `ssh deploy@89.167.116.108` — deploy user (use this for deploys)
  - Sudo limited to: `systemctl reload caddy`, `systemctl restart caddy`, `systemctl status caddy`, `caddy validate`
- Both keyed with the user's local SSH key (host key already accepted on this Mac)

## What's installed

| Tool | Why |
|---|---|
| **Caddy 2.11.2** (native, from Cloudsmith repo) | Reverse-proxy + static file server. Listens on :80 and :443. NOT in Docker. |
| **Docker + containerd** | Kept for future containerized apps. Log rotation configured (10MB × 3 in `/etc/docker/daemon.json`). |
| **ufw** | Firewall. Only ports 22, 80, 443 (tcp+udp) allowed. |
| **fail2ban** | SSH brute-force defense (sshd jail, 5 retries / 10 min → 1h ban via ufw). |
| **unattended-upgrades** | Auto security patches |
| **journald** | Capped to 200 MB (`/etc/systemd/journald.conf.d/00-size.conf`) |

## Directory layout (multi-project)

```
/srv/
  web/                          ← static-site root, one subdir per domain
    vehicleduniya.com/          ← Flutter Web build (rsync target)
    _default/                   ← "coming soon" placeholder for direct-IP hits
    <new-domain.com>/           ← drop new project builds here
  apps/                         ← future Docker compose stacks
    <project>/docker-compose.yml

/etc/caddy/
  Caddyfile                     ← single config, one site block per domain
  cf-origin/                    ← Cloudflare Origin Cert (15-year validity)
    cert.pem  (644, caddy:caddy)
    key.pem   (600, caddy:caddy)
```

`/srv/web` and `/srv/apps` are owned by `deploy:deploy`.

## TLS strategy

- **Cloudflare Origin Certificate** installed at `/etc/caddy/cf-origin/{cert.pem,key.pem}` — covers `vehicleduniya.com` + `*.vehicleduniya.com` (wildcard), valid 2026-05-03 → 2041-04-29.
- **Auto-HTTPS off** in Caddy global block — we manage certs manually because the CF Origin cert isn't a public CA.
- **Cloudflare SSL/TLS mode: Full (strict)** with proxy ON (orange cloud). Edge-to-user TLS handled by CF; CF-to-origin TLS uses the Origin Cert.
- For a NEW domain on this server, generate a fresh Origin Cert in Cloudflare (or reuse the wildcard if it's a `*.vehicleduniya.com` subdomain) and drop into `/etc/caddy/cf-origin/`. Each domain can use its own pair if needed.

## Caddyfile structure

The Caddyfile uses a reusable `(flutter_web)` snippet so adding a new Flutter Web site is one block + one rsync.

```caddyfile
{
  auto_https off
  email noreply@vehicleduniya.com
}

(flutter_web) {
  root * {args[0]}
  encode zstd gzip
  file_server
  try_files {path} /index.html

  @hashed path /canvaskit/* /assets/* /icons/* *.woff2 *.ttf
  header @hashed Cache-Control "public, max-age=31536000, immutable"

  @nocache path / /index.html /flutter_service_worker.js /firebase-messaging-sw.js /manifest.json /version.json /flutter_bootstrap.js /main.dart.js /flutter.js
  header @nocache Cache-Control "no-cache, no-store, must-revalidate"

  header {
    X-Content-Type-Options nosniff
    Referrer-Policy strict-origin-when-cross-origin
    -Server
  }
}

vehicleduniya.com, www.vehicleduniya.com {
  tls /etc/caddy/cf-origin/cert.pem /etc/caddy/cf-origin/key.pem
  import flutter_web /srv/web/vehicleduniya.com
}

http://vehicleduniya.com, http://www.vehicleduniya.com {
  redir https://vehicleduniya.com{uri} permanent
}

:80 {
  root * /srv/web/_default
  file_server
}
```

## Deploying a Flutter Web project (existing or new)

From the Mac, in the project's directory:

```bash
flutter build web --release

# First-time: ensure dir exists
ssh deploy@89.167.116.108 'mkdir -p /srv/web/<domain>'

# Deploy
rsync -avz --delete build/web/ deploy@89.167.116.108:/srv/web/<domain>/

# Reload Caddy (zero-downtime)
ssh deploy@89.167.116.108 'sudo /bin/systemctl reload caddy'
```

## Adding a NEW domain to this server

1. **Cloudflare DNS:** Add `A <newdomain.com> → 89.167.116.108` (proxied) and `A www → 89.167.116.108` (proxied). SSL/TLS mode: Full (strict).
2. **Cloudflare Origin Cert:** SSL/TLS → Origin Server → Create Certificate, hostnames `<newdomain.com>` + `*.<newdomain.com>`. Save cert + key to a chat.
3. **Install cert** at `/etc/caddy/<newdomain>-origin/{cert.pem,key.pem}` (mode 644 / 600, owner caddy:caddy). Verify with `openssl x509 -modulus -noout` matches `openssl rsa -modulus -noout`.
4. **Edit Caddyfile** to append:
   ```
   <newdomain.com>, www.<newdomain.com> {
     tls /etc/caddy/<newdomain>-origin/cert.pem /etc/caddy/<newdomain>-origin/key.pem
     import flutter_web /srv/web/<newdomain.com>
   }
   http://<newdomain.com>, http://www.<newdomain.com> {
     redir https://<newdomain.com>{uri} permanent
   }
   ```
5. `caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy`
6. Deploy build via rsync (above).

For non-Flutter sites: write an explicit site block instead of importing `flutter_web`. For Docker apps: drop `docker-compose.yml` under `/srv/apps/<project>/` and add a `reverse_proxy` block in Caddyfile.

## Domains currently configured

- `vehicleduniya.com` (apex) — consumer-web (Flutter Web buyer app) + reverse-proxied PHP API for Meta auctions (see below)
- `www.vehicleduniya.com` — DNS pending; same site block, will work once user adds the A record
- `admin.vehicleduniya.com` — RESERVED but not yet configured. When the user moves admin off Firebase (currently at `vehicle-duniya-198e5.web.app`), use the wildcard cert and add a site block.

## Meta API (PHP) — migration from DigitalOcean

Old DO droplet: **`production-vm` at 139.59.61.140** (Ubuntu 22.04, Apache + PHP 7.4, Laravel queue worker via supervisor, ServerName `vehicleduniya.com`). DigitalOcean account has past-due $205.35 — needs migration off before account restriction.

**Migrated to Hetzner on 2026-05-03:**
- 3 PHP proxy files for Meta Portal (`https://metaportal.in/api/platform/v1/bid/...`) lifted from `/var/www/app/api/firebase/` on DO to `/srv/apps/vd-api/firebase/` on Hetzner: `meta-bid.php`, `meta-get-bid.php`, `meta-highest-bid.php`. **Stateless, no DB, no env file** — they only need PHP-FPM + curl extension.
- Hetzner has `php-fpm` (PHP 8.3.6) installed; socket at `/run/php/php8.3-fpm.sock`. The PHP files are PHP-7-syntax compatible (just header/json/curl) and run unmodified on 8.3.
- Auth: requests must carry `X-Firebase-Proxy-Token: vd_firebase_meta_proxy_2024_secure` (hardcoded in the PHP files).
- Hardcoded organizer auth keys are in `meta-get-bid.php` and `meta-bid.php` for LNT, TCF, MNBAF, HDBF, CWCF.

**Meta IP whitelist gotcha (resolved 2026-05-03):** Meta Portal IP-whitelists by IPv4 only. Hetzner has both IPv4 (`89.167.116.108`, whitelisted) and IPv6 (`2a01:4f9:c010:8b11::1`, NOT whitelisted). PHP curl on Linux defaults to IPv6 when the upstream resolves to both, so requests went out via v6 and Meta returned `"Request from Non-Whitelisted IP Address"`. **Fix:** every `curl_init()` in the 3 PHP files has `CURLOPT_IPRESOLVE => CURL_IPRESOLVE_V4` set right after `CURLOPT_RETURNTRANSFER` so PHP always reaches Meta from the whitelisted IPv4 address. If Meta ever needs more IPs added to the whitelist, that's `89.167.116.108` (don't ask them to whitelist v6 — just keep forcing v4 in PHP).

**Live Caddyfile (active 2026-05-03):**
```caddy
vehicleduniya.com, www.vehicleduniya.com {
  tls /etc/caddy/cf-origin/cert.pem /etc/caddy/cf-origin/key.pem
  handle_path /api/firebase/* {
    root * /srv/apps/vd-api/firebase
    php_fastcgi unix//run/php/php8.3-fpm.sock
    file_server
  }
  handle { import flutter_web /srv/web/vehicleduniya.com }
}
```
Admin's Meta calls (`https://vehicleduniya.com/api/firebase/meta-get-bid.php`) flow CF → Hetzner Caddy → local PHP-FPM → Meta. Verified all 5 organizer keys (LNT, TCF, MNBAF, HDBF, CWCF) reach Meta successfully and get the legitimate `"You do not have access to this event"` response (which means: auth_key valid, IP whitelist passed, just bad event ID — production calls with real event IDs will return real data).

**DO droplet** at 139.59.61.140 is now NOT in the request path for Meta API. It's only still needed for the Laravel queue worker (supervisor running 4× `php artisan queue:work` against the DO managed MySQL). If the queue is also moved off DO, the droplet can be decommissioned and the $205 past-due bill avoided.

**What is NOT migrated yet (still on DO, only critical if decommissioning):**
- Laravel project at `/var/www/app/project/` (uses DO managed MySQL `private-db-cluster-do-user-10669588-0.f.db.ondigitalocean.com:25060`)
- Supervisor running 4× `laravel-worker` queue workers
- The legacy phpmyadmin / vd_data_2022 / project sub-pages

If we eventually move the Laravel app too, it can use the same DO managed MySQL (whitelist Hetzner IP at the cluster) and DO Spaces bucket (S3-compatible — works from anywhere). Spaces bucket: `vd-prod-space.sgp1.digitaloceanspaces.com`, ~175 GB, 996k items — keep on DO for now.

## Common ops

```bash
# View Caddy logs
ssh root@89.167.116.108 'journalctl -u caddy -n 100 --no-pager'

# Caddy status
ssh root@89.167.116.108 'systemctl status caddy --no-pager'

# Caddyfile validate without reload
ssh root@89.167.116.108 'caddy validate --config /etc/caddy/Caddyfile'

# Disk usage
ssh root@89.167.116.108 'df -h / && du -shx /srv /var/lib/docker /var/lib/containerd 2>/dev/null'

# fail2ban status
ssh root@89.167.116.108 'fail2ban-client status sshd'
```

## Cloudflare cache invalidation

Caching headers from Caddy: `index.html`, `main.dart.js`, `flutter.js`, service workers → `no-cache`. `canvaskit/*`, `assets/*`, `icons/*`, fonts → `immutable, max-age=1y`. So most updates propagate without a CF purge.

If a stale asset slips through (e.g. you toggled cache headers): **Cloudflare → Caching → Configuration → Purge Everything** (one-time). Or use the Cloudflare API with a token (Zone:Cache:Purge) to script it.

## What got wiped on initial cleanup

For the record (so nobody asks "where did X go"):
- Two Docker stacks were deleted: `bytebox-*` (infra-api, infra-worker, postgres, redis, nginx, web, minio) and `docker-*` (web, worker, postgres, redis, caddy, db-backup, minio, meilisearch). All container data + volumes + images gone.
- `/opt/jabalpur-computers/` deleted.
- ~175 GB of Docker overlay storage reclaimed.
- The new server is a clean slate as of 2026-05-03.

## Don't break

- Don't run `docker rm` / `docker volume prune` without checking — once the user puts apps back on, they'll have data.
- Don't `apt remove caddy` — production traffic depends on it.
- Don't `ufw reset` without re-adding 22/80/443 in the same command.
- Don't change SSH config to disallow root before confirming `deploy` user keyed access works (currently it does).
- Don't deploy directly to `/srv/web/` without the trailing slash on rsync source — `rsync build/web deploy@…/srv/web/<domain>/` would create `/srv/web/<domain>/web/`. Always use `build/web/` (trailing slash).
