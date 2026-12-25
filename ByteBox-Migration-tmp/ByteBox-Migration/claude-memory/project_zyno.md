---
name: Zyno
description: Zyno fitness iOS app + Fastify backend monorepo at ~/Development/zyno; SwiftUI / iOS 17+ / XcodeGen. v1.0 in App Store submission prep.
type: project
originSessionId: 3ee618c4-cf1e-4082-9e50-2cfbedaa88c9
---
**Zyno** — fitness app monorepo. Cloned from local backup at `~/Development/zyno/`.

**Stack & layout:**
- `Zyno/` — iOS app sources (Swift 5.9, SwiftUI only, MVVM with one root `AppState`)
- `ZynoTests/` — unit tests
- `ZynoWidgets/` — iOS widget extension (Live Activities, home widget)
- `ZynoShared/` — code shared between app + widgets
- `Resources/` — fonts and Assets.xcassets for the iOS target
- `backend/` — Fastify + Prisma API (Node.js), deploys to Hetzner via Docker (`docker-compose.prod.yml`, `Caddyfile.snippet`)
- `design/` — Claude Design HTML/JSX bundles (v1 + v2) the iOS UI was built from
- `project.yml` — XcodeGen spec
- `bootstrap.sh` — runs XcodeGen to regenerate `Zyno.xcodeproj`
- `ARCHITECTURE.md` — one-page iOS architecture doc

**Targets:** iOS 17+ minimum (uses Observation framework `@Observable`). No UIKit screens. Architecture rules in [`ARCHITECTURE.md`](~/Development/zyno/ARCHITECTURE.md): screens never import other screens; everything shared goes through `State/` or `Components/`.

**Quick start:**
```
# iOS
cd ~/Development/zyno
./bootstrap.sh              # installs XcodeGen, regenerates Zyno.xcodeproj
open Zyno.xcodeproj         # build & run on iPhone 15+ simulator

# Backend
cd ~/Development/zyno/backend
cp .env.example .env
# set JWT_SECRET=$(openssl rand -hex 32)
npm install
# see backend/DEPLOY.md for prod deploy
```

**Auth (recent activity):** Email/password sign-up + sign-in + magic-link verify + reset is wired up. Latest commits include flipping createUser to sign-in on `emailAlreadyInUse`.

**Git state:**
- Remote `backup` points at backup volume. No real GitHub origin configured locally.

How to apply:
- This is a **native iOS app**, not Flutter. Open with Xcode, not Android Studio.
- The Swift code lives under `Zyno/` (the inner dir). Don't confuse with the repo root `~/Development/zyno/`.
- For backend changes, work in `backend/` — Fastify routes, Prisma schema. Hetzner deploy via the included Docker stack.
- If you need to regenerate the Xcode project, run `./bootstrap.sh` rather than editing `Zyno.xcodeproj` directly (it's generated).

**App Store submission materials** (separate from the code repo) live at `~/Desktop/Zyno-Production/`:
- `00-README.md` — index of everything
- `01-screenshots/iPhone-6.7-1284x2778/` — App-Store-ready 6.7" screenshots (UPLOAD THESE)
- `01-screenshots/iPhone-17-Pro/` — original 1206×2622 captures (NOT Apple-accepted, kept for reference)
- `02-logo/zyno-app-icon-1024.png` — 1024×1024, opaque, sRGB (Apple-compliant)
- `03-app-store-metadata/` — name, description, keywords, categories, privacy labels, etc.
- `05-checklists/pre-submission-checklist.md` — gating doc, run top-to-bottom before "Submit for Review"

When working on Zyno submission, treat that folder as source of truth — read its 00-README and the pre-submission-checklist first, update in place, do not duplicate.
