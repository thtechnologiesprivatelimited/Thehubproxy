---
name: reference_unfyltered_likes_conversion
description: Unfyltered new-user likes→paywall conversion engine (delayed push + masked Likes hero); branches + activation deps
metadata: 
  node_type: memory
  type: reference
  originSessionId: 49a6e680-90b9-42e2-a191-c95d46e1f116
---

New-user **likes → paywall conversion engine** (the core free→Plus moment). Built 2026-06-22. **Backend committed + pushed + DEPLOYED to prod** (origin/main `f90e702`, goose v34, healthz ok — live). **App committed on branch `feat/likes-conversion-engine` (`96cb764`), NOT pushed/merged, not yet built to device.** Builds + analyzes clean; API tests + app likes/plus tests green. ⚠️ The app branch ALSO carries a separate commit `330483f` = a pre-existing floating-glass icon-only nav-bar redesign (NOT mine) that **breaks `test/home/home_nav_bar_test.dart`** (now icon-only, test still asserts text labels) — fix or drop that commit before app release.

**Flow:** user activates → reaches `/home` → 1–5 min later a "You've got a new like 💗" push fires → tap deep-links to `/likes` → masked liker + "Get their number / Chat" CTAs → `showPlusGate`.

**Backend (3 changes):**
- `internal/jobs/demo_seed.go` `HandleDemoSeedEngagement`: guarantees ≥1 inbound like — new fallback query `DemoCandidatesForUserAnywhere` (orientation match, NO geo/location dep) merged in when the 50km `DemoCandidatesForUser` is short. Push now SCHEDULED 1–5 min out via `notify.SendAtOpts` (type `like.received` → routes to /likes; old `likes.waiting` mis-routed to /notifications), dedup key `new_user_like:<uid>` = exactly-once. Delay helper `SampleNewUserLikeDelay()` = [60s,300s].
- `internal/httpapi/likes_handlers.go` `handleLikesReceived`: locked rows now carry a `teaser` `{verified,age,distance_km,intent}` via `lockedTeaser()` — NEVER name/photo (server-authoritative mask; Go test guards the leak).
- demo.sql query added → ran `sqlc generate`.

**Frontend:** `lib/features/likes/ui/likes_tab.dart` — `_LikesHero` (masked photo + teaser + Get their number/Chat CTAs → gate), enriched `_LockedCard` teaser overlay. `LikeTeaser` model in `likes_repository.dart`. Triggers `likes_number`/`likes_chat` in `plus_copy.dart`. `/likes`→LikesScreen renders LikesTab so the push lands on the hero.

**Activation deps (the "every user" guarantee):** app_settings `demo_enabled` + `demo_seed_enabled` must be ON, and synthpop must have population — fallback fixes distance, not a global toggle or empty demo table. `demo_seed_likes` default 4 → free user sees 1 unlocked + 3 masked. Push respects quiet hours (23:00–08:00 IST default → night signups batch to morning). See [[reference_unfyltered_notifications]], [[reference_unfyltered_backend_deploy]], [[reference_unfyltered_razorpay]].
