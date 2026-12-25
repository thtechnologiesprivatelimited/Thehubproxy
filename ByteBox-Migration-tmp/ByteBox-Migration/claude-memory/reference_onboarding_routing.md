---
name: reference_onboarding_routing
description: New-user onboarding gate — carry verify-response status into session state; never route an unresolved identity to home. Reusable across OTP-auth apps
metadata: 
  node_type: memory
  type: reference
  originSessionId: 37f29864-1713-4dba-8f1f-0f1a5571b909
---

Reusable lesson from the Unfyltered "new user skips onboarding" bug (2026-06-17, confirmed by a 19-agent audit). Applies to any app where verify (OTP/social) → session → a router decides onboarding-vs-home. Flutter+Riverpod+go_router specifics below, but the principle is framework-agnostic. Relates to [[reference-msg91-widget-verify]], [[project-unfyltered-v11]].

## The bug class
Onboarding was gated ONLY on a second `GET /me` round-trip (`needsOnboarding = me.status == 'onboarding'`). The verify response ALREADY carried the authoritative `status` + `is_new`, but `completeSignIn` discarded them. So:
1. If `/me` errored — a network blip, a 5xx from a NON-degrading sub-query, or a stale pre-token 401 cached at app start — the router's signed-in branch saw `me == null && hasError` and **fell through to `/home`**. An errored `/me` is indistinguishable from an 'active' user, so a brand-new (status='onboarding') user landed on the main app with no profile.
2. No retry: `/me` stayed errored until some unrelated screen called `.refresh()`.

Backend was correct (new user = column default `status='onboarding'`; `/me` returns it; seed/synthpop only touch demo phones). The defect was 100% client-side routing.

## The fix (3 layers — apply all)
1. **Carry the authoritative status from the verify response into session state.** The verify body returns `user.status` + `is_new`; seed a `knownStatus` on the session at `completeSignIn`. Gate onboarding on it when `/me` is unresolved → a new user reaches onboarding even if `/me` is momentarily down. Don't depend SOLELY on a second network call for a critical gate.
2. **Never treat an unresolved identity as 'active'.** In the router, when the identity object is null (loading OR errored): route to onboarding if `knownStatus=='onboarding'`, else HOLD the splash — never fall through to home.
3. **Refetch + bounded self-heal.** Invalidate the me-provider on sign-in (fresh fetch with the new token; clears the stale pre-token error). On the splash, a bounded backoff retry of `/me` so a transient error recovers instead of stranding the user (cap it so a real outage can't spin).

## Riverpod / go_router gotchas
- Use `ref.invalidate(meProvider)` (re-runs build, stores a re-failure as AsyncError) — NOT `.refresh()` which does `state = AsyncData(await fetch())` and throws UNHANDLED on re-error.
- Don't mutate a provider during a router redirect ("modified during build") — defer with `Future.microtask`.
- `ref.listen(meProvider)` at router build eagerly initializes the provider at app start (signed-out → `/me` 401 → AsyncError); that stale error survives sign-in unless you invalidate.
- A model's `fromJson` defaulting a missing status to 'onboarding' is safe ONLY if an object exists; an errored fetch builds no object, so the router must handle "no identity yet" explicitly.

Unfyltered impl: `lib/features/auth/providers/session_controller.dart` (knownStatus + invalidate on completeSignIn), `lib/app/router.dart` (signedIn branch + `_SplashScreen` bounded retry). Shipped `main a736c8c`, 233 tests pass.
