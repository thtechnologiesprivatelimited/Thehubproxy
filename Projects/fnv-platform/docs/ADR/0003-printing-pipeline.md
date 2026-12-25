# ADR 0003 — Label printing pipeline (React Native)

Date: 2026-07-15 · Status: accepted (hardware verification pending)

## Context

FR-BAR-01..09 require printing Blinkit/Flipkart-format labels on Bluetooth
and LAN thermal printers (TSPL/ZPL/ESC-POS) from the field app, with local
queueing, retry, and reprint audit. ADR 0002 moved the app to React Native +
Expo, invalidating the Flutter printer plugin evaluation from M0.

## Decision — three-layer pipeline

1. **Payload (backend, done)**: `GET /work-order-lines/{id}/label` returns
   structured label data — item, channel code, symbology per the EAN-13
   check-digit rule (FR-BAR-02, unit-tested), pack size/date, store, price,
   tenant footer. The channel-code match guard (FR-BAR-09) and the print-job
   audit trail (FR-BAR-04/07) live here.
2. **Rendering (app, pure TS)**: `src/core/printer/tspl.ts` renders the
   payload to TSPL command text deterministically — fully unit-testable
   without hardware. ZPL/ESC-POS renderers are additive when a printer
   demands them (same input type).
3. **Transport (app, pluggable)**:
   - `PreviewTransport` — Expo Go and tests; shows the rendered payload.
   - `TcpTransport` — LAN printers via raw TCP:9100 using
     `react-native-tcp-socket` (native module; requires an Expo dev-client
     build; lazily required with a graceful "needs the dev build" fallback).
   - `BtTransport` — NOT yet implemented. Bluetooth classic SPP needs a
     native module evaluation (`react-native-bluetooth-classic` is the lead
     candidate) inside a dev-client build with the physical printer.

## What hardware verification must still prove (test plan §2.3)

- TCP:9100 path against the LAN printer (TSC/Zebra desktop class): TSPL and
  ZPL variants, 20-label batch under 3 s (FR-NFR-02).
- Bluetooth pairing + SPP write on the 2–3" mobile printer from mid-range
  Android; reconnect behavior after printer power-cycle (FR-BAR-06 queue and
  retry — the app-side queue holds jobs visible until `printed`).
- Barcode scan verification with a physical scanner (TC-BAR-02).

## Consequences

- An Expo dev-client build (`npx expo run:android` or EAS) becomes part of
  the release process; Expo Go remains the demo path with print preview.
- Print jobs are server-recorded before transport, so even a transport crash
  never loses the audit trail; `failed` jobs stay visible for retry.
