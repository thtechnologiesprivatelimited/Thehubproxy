---
name: project-volko
description: "VOLKO EV scooter marketing site — LIVE at https://www.volko.in (Cloudflare + vehicleduniya Hetzner box); origin-cert upgrade + Email Routing pending"
metadata: 
  node_type: memory
  type: project
  originSessionId: ab45a7dc-8b30-4613-a7d9-de9e911c975d
---

VOLKO EV — electric scooter brand site for client Bhanu (5 models VX1 Lite–VX5 Cargo, mfg DLF Gurugram, office Sharda Chowk Madan Mahal Jabalpur, phone 9977901818). Local: `~/Development/volko`.

- **GitHub: https://github.com/netsphereofficial-jpg/volko-website** (private, branch `main`, gh CLI authed as netsphereofficial-jpg via keyring).
- **Cloudflare** (account `vehicleduniya7@gmail.com`): zone `volko.in`, Zone ID `7ef766da510553517a36226334fb3a06`, Account ID `6b36c86e8db4566e3ef43c3566269de4`, NS `chad`+`jill.ns.cloudflare.com`. Domain registered at GoDaddy (registration stays there; DNS on CF). No CF API token created — dashboard-only so far; TLS private keys live only on the server, never in memory/repo.

- Stack: Astro 5.18 (pinned, NOT v6) + Tailwind v4 CSS-first; zero backend — quote + dealership forms open prefilled WhatsApp to 9977901818. Lighthouse mobile 100/100/100/100.
- Theme: **LIGHT** (client-requested 2026-06-10) — white/off-white + amber #F59E0B; amber-deep #B45309 for text accents on light (AA). Product photos normalized to identical 1000×1000 white squares via `npm run assets:prep` (sources kept as `*-src.jpg`); cards use object-cover aspect-square.
- Deploy: `npm run deploy` (rsync dist/ → `deploy@89.167.116.108:/srv/web/volko.in/` on [[server-hetzner-vehicleduniya]]). Built 2026-06-10.
- **LIVE 2026-06-10**: https://www.volko.in through Cloudflare (zone in user's CF account `vehicleduniya7@gmail.com`, NS chad+jill, both records proxied, Universal SSL active). Live Caddy vhost = `/etc/caddy/sites/volko.in.caddy` (imported via `import /etc/caddy/sites/*.caddy`); :8080 preview + ufw rule removed. HSTS on. Canonical = www.volko.in.
- **Origin TLS is INTERIM self-signed** at `/etc/caddy/selfsigned-volko/{cert,key}.pem` (CF mode Full, not strict) — `tls internal` didn't work (global `auto_https off` blocks internal issuance). When user pastes a CF Origin CA cert: install `/etc/caddy/cf-origin-volko/{cert,key}.pem`, swap the `tls` line in sites/volko.in.caddy, reload, then set CF SSL mode Full (strict).
- **Email still pending**: no MX on volko.in — user to enable Cloudflare Email Routing for info@/sales@/dealership@ → Bhanu's inbox (upgrade path: Zoho Mail free for send-as). Also pending: Always Use HTTPS toggle, Min TLS 1.2, Google Search Console submission.
- Open items from client: per-model photos (current image↔model mapping is best-judgment; NO real cargo photo for VX5), spec sheets (cards have a specs slot, none rendered), warranty disclaimer text, social handles (/volkoev unverified — omitted). OEM shots still carry "FUSION DIGIRYD" decal (VX3) + tiny "DR" badge (VX4) — retouch later.
- Gotcha: pamphlet prints volkoev.com + "COMING SOON" — client confirmed volko.in; toll-free 1800 309 8888 on the AI poster is unverified filler, do not use.
- Asset prep is scripted: `npm run assets:prep` (tools/prep-assets.mjs — crops, favicons, OG from ~/Development/volko/src/assets originals).
