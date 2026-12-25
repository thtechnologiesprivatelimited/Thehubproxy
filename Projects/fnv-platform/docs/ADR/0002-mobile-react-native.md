# ADR 0002 — Mobile app: React Native + Expo (supersedes Flutter)

Date: 2026-07-15 · Status: accepted

## Context

The SRS (Section 11.2) specified Flutter for the field app, and M0 shipped a
Flutter shell. The product owner has since decided the app will be built in a
different stack; React Native + Expo was chosen.

## Decision

- React Native + Expo (TypeScript), app at `mobile/app`, replacing the Flutter
  scaffold (which remains in git history before commit `M0`+2).
- Rationale: one language and skillset across admin web and mobile
  (TypeScript/React), shared mental model for the API client (bearer +
  Idempotency-Key conventions are identical to `admin-web/src/lib/api.ts`),
  single codebase for Android + iOS.
- The architectural contracts carry over unchanged: feature-registry pattern
  (one folder + one registry entry per feature), role-composed home from the
  permission set, offline outbox with op-id-as-idempotency-key, Hindi/English,
  48dp warehouse UI.

## Consequences and risks

- **Thermal printers (M10/B4)**: TSPL/ZPL/ESC-POS over Bluetooth classic +
  TCP:9100 needs native modules under Expo (dev-client / config plugins). This
  was flagged as the project's top hardware risk under Flutter too; the M0
  printer spike must be REDONE for React Native before B4 — schedule it during
  B3. Server-side label rendering (label.render) keeps the app a byte
  transporter, which contains the risk.
- **Video capture with background upload (B3)**: expo-camera / expo-file-system
  cover capture and resumable upload; verify background behavior on Android
  during B3.
- **Offline store**: skeleton uses AsyncStorage; B3 moves the outbox to SQLite
  (expo-sqlite) for durability and indexed reads, per the original design.
- CI runs typecheck + jest (no emulator); bundle integrity via
  `expo export` locally.
