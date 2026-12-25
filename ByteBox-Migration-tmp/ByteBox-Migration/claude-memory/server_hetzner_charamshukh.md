---
name: Hetzner production server (Charamshukh)
description: NEW Hetzner box at 91.98.150.209 hosting charamshukh.shop landing + admin Flutter web. Replaced the older 178.156.255.1 box. Caddy + /var/www/the-hub/{landing,admin,cdn-service,media} layout. Distinct from the vehicleduniya-prod box at 89.167.116.108.
type: reference
originSessionId: 600384af-7391-46ee-b12c-e2a1f049b71f
---
# Hetzner production server — Charamshukh

This is the live server for the **Charamshukh** stack (charamshukh.shop landing, admin.charamshukh.shop Flutter admin, cdn.charamshukh.shop, plus aura-farm). Confirmed by user 2026-05-03 as the current prod target — superseded the older `178.156.255.1` box that the in-app Infrastructure card still references (that doc is stale).

⚠️ **Do NOT confuse with the vehicleduniya-prod box at 89.167.116.108** (separate Hetzner machine, different project). See `server_hetzner.md` for that one.

## Identity

- **Provider:** Hetzner Cloud
- **Plan:** CX43 x86, 16 GB RAM, 160 GB disk
- **Hostname:** `ubuntu-16gb-fsn1-1`
- **Location:** Falkenstein (eu-central, FSN1)
- **IPv4:** `91.98.150.209`
- **OS:** Ubuntu 24.04.4 LTS
- **Web server:** Caddy (single instance, `/etc/caddy/Caddyfile`)
- **SSH:** `ssh root@91.98.150.209` (no `deploy` user yet — root-only)

## Directory layout

```
/var/www/the-hub/
  landing/        ← static charamshukh.shop site (rsync target for the landing repo at ~/StudioProjects/charamshukh-shop, excluding admin/migration/cloudflare-worker/.idea/.git/firebase*)
  admin/          ← Flutter web build (rsync target for ~/StudioProjects/charamshukh-shop/admin/build/web/)
  cdn-service/    ← Node service (separate)
  media/          ← user uploads
```

`landing/` also contains a `links/` subdirectory from a SEPARATE project (charamshukh-links). **Never use `rsync --delete` against `/var/www/the-hub/landing/`** — it would wipe `links/`.

## Deploy commands

Static landing (from `~/StudioProjects/charamshukh-shop/`):
```bash
rsync -avz \
  --exclude='admin/' --exclude='cloudflare-worker/' --exclude='migration/' \
  --exclude='.git/' --exclude='.claude/' --exclude='.idea/' --exclude='.backups/' \
  --exclude='.firebase/' --exclude='firebase.json' --exclude='firebase-debug.log' \
  --exclude='firestore.rules' --exclude='firestore.indexes.json' --exclude='.firebaserc' \
  --exclude='README.md' --exclude='aura-farm-page.js' --exclude='*.bak' --exclude='.DS_Store' \
  --exclude='links/' \
  ./ root@91.98.150.209:/var/www/the-hub/landing/
```

Admin (from `~/StudioProjects/charamshukh-shop/admin/`):
```bash
flutter build web --release
rsync -avz --delete build/web/ root@91.98.150.209:/var/www/the-hub/admin/
```
(`--delete` is fine for `/var/www/the-hub/admin/` — it's exclusively the Flutter build output.)

Caddy reload after content changes is usually unnecessary (file_server picks up new files immediately). Only reload if Caddyfile itself changed: `ssh root@91.98.150.209 'systemctl reload caddy'`.

## Cloudflare

charamshukh.shop and admin.charamshukh.shop are CF-proxied. The landing's `index.html` and JS files are served with cache headers that the user's existing Caddy config controls — verify with `curl -I` after deploys.

## Why the in-app Infrastructure card shows 178.156.255.1

That card in the admin's Settings → Infrastructure section is hardcoded text (`AdminInfoRow(label: 'IPv4', value: '178.156.255.1')` in `settings_page.dart`). It's stale documentation from an earlier server. **Update it next time the admin page is touched** if convenient — but production already moved to 91.98.150.209.
