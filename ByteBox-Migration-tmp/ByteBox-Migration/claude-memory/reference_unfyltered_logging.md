---
name: reference_unfyltered_logging
description: "Unfyltered chosen logging/observability stack — talker (Flutter dev flow), slog + access-log (Go), Sentry (errors both sides), Grafana Loki (prod aggregation), keep Crashlytics for native crashes"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 68952516-23ff-43a9-9000-73ed92bccc7a
---

Decided 2026-06-20 — Nikhil confirmed "we will be using this kind of logging system." The stack for [[project_unfyltered]] / [[reference_unfyltered_auth_loop_fix]] / [[reference_unfyltered_notifications]]:

**Client (Flutter, unfyltered-app):**
- Dev flow + error logging: **talker + talker_flutter + talker_dio_logger** — colored structured logs, auto-logs every Dio request/response/error, in-app shake-to-open log viewer. Keep the existing `lib/core/log.dart` `logD()` wrapper and route it THROUGH talker so call sites don't churn. (`logD` already mirrors `dev.log` → `debugPrint` so the auth→router→onboarding trace shows in the Xcode/Android-Studio console, not just the VM service.)
- Native crashes: keep **Firebase Crashlytics** (already wired in `main.dart`, prod-only).
- Dart non-fatal/flow errors + breadcrumbs: **Sentry (`sentry_flutter`)** — add behind an env DSN so it's inert until configured; talker can forward to it (`talker_sentry`).

**API (Go, unfyltered-api):**
- Structured logs: **slog** (already used, JSON) — keep. NEVER log secrets/tokens/PII.
- Request visibility: lean **accessLog middleware** (added 2026-06-20, `internal/httpapi/router.go`) logs method/path/status/latency for `/v1/auth*`, `/v1/me`, and any 4xx/5xx — this is how the sign-in flow is traced server-side.
- Error/panic tracking: **Sentry (`sentry-go`)** — same dashboard as the Flutter Sentry.
- Prod aggregation: **Grafana Loki** (+ Grafana + Alloy/Promtail) on the Hetzner box [[server_hetzner_netsphere]] (netsphere-prod). Zero-ops alternatives: Better Stack (Logtail) / Axiom. Datadog = enterprise/overkill for now.
- Later (optional): OpenTelemetry traces → Grafana Tempo.

**Status:** decision made; NOT fully wired yet. Already shipped: accessLog middleware + `logD` console visibility. Next: add `talker_flutter` + `talker_dio_logger` (route `logD` through it), stub Sentry behind an env DSN on both sides, add Loki when log volume justifies it.
