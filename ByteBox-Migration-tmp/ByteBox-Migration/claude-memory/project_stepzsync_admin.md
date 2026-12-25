---
name: stepzsync-admin-flutter-mobile-admin-app
description: "Separate private repo netsphereofficial-jpg/stepzsync-admin — Flutter+GetX Firebase admin console for StepzSync. Cloned at ~/Development/stepzsync-admin. CANONICAL BRANCH is abhi_stepzsyn_admin, NOT main."
metadata: 
  node_type: memory
  type: project
  originSessionId: dd58917d-cf9f-42e0-830d-d28876203101
---

Distinct from the main [[project_stepzsync]] Flutter app. This is the **admin/operator console** — a Flutter (GetX, Firebase) mobile app.

- **Repo:** `netsphereofficial-jpg/stepzsync-admin` (private). Local clone: `~/Development/stepzsync-admin`.
- **Latest code lives on branch `abhi_stepzsyn_admin`**, not `main`.

**Why:** `main` is stale — last commit 2026-01-24 (`128b439a`). The newest work is `6cc08b2` (2026-04-06, "Fix users not showing…"), which sits only on `abhi_stepzsyn_admin` (1 commit ahead of `main`, 0 behind).

**How to apply:** When working on the admin app, check out / branch from `abhi_stepzsyn_admin`. Don't assume `main` is current. pubspec name `stepzsync_admin`, version `1.0.1+2`. Structure: `lib/{config,models,routes,screens,services}`; screens cover auth, dashboard, users (incl. premium mgmt), races (list/detail/monitor/create-marathon), push notifications. Repo also has `functions/` + `seed_admins*.js`. Backend is the same Firebase project as the main app (`stepzsync-750f9`).
