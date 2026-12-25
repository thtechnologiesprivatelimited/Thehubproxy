---
name: reference-apple-credentials
description: Apple Developer / App Store Connect API access for creating apps + automation (IDs + key-file path only; secrets deliberately NOT stored)
metadata: 
  node_type: memory
  type: reference
  originSessionId: c2dd7001-1e4d-4a16-a9c1-1585ad5a529f
---

Apple Developer + App Store Connect (ASC) API access for app creation, TestFlight, IAP/subscription setup, and listing automation (asc_setup.py / fastlane / store scripts) across Nikhil's projects.

**Security boundary:** only non-secret identifiers + the key-file PATH are recorded here. The `.p8` private-key CONTENTS and the Apple ID PASSWORD are intentionally NOT stored — plaintext memory is not a secret vault. Read the `.p8` from its path; enter the password yourself when prompted.

- **Apple Team ID:** `PNQWDPQ48M`
- **Company org enrollment:** D-U-N-S `756131641` for **Netsphere Technologies Private Limited** (full entity details incl. CIN in [[reference-netsphere-entity]]). Use this to enroll the company as an Apple Developer **organization** (Nikhil has authority to bind the company). The `PNQWDPQ48M` team above may be an individual account; the org enrollment is separate and pending.
- **Apple ID login (account that owns the apps):** netsphere.official@gmail.com *(confirm)* — password NOT stored.
- **App Store Connect API key (active — used for Unfyltered ASC automation):**
  - Key ID: `PA2QJC6K96`
  - Issuer ID: `b76889b0-eb63-4631-8c3a-b900c2f89e8d`
  - Private key file on this Mac: `~/Downloads/AuthKey_PA2QJC6K96.p8`  ← read from here; never copy contents into chat or memory
- **Other ASC `.p8` keys present in `~/Downloads/`** (purpose unconfirmed — Nikhil to designate): `AuthKey_B6UMLGZZPP.p8`, `AuthKey_554JGG6F22.p8`
- **In-App Purchase key (StoreKit-2, separate from the AuthKey):** a `SubscriptionKey_*.p8` from ASC → Users & Access → Integrations → In-App Purchase tab (generate/download if missing).

**To use the ASC API from any chat:** point at the IDs + key path, e.g.
`--key-file ~/Downloads/AuthKey_PA2QJC6K96.p8 --key-id PA2QJC6K96 --issuer-id b76889b0-eb63-4631-8c3a-b900c2f89e8d`.

Related: [[reference-unfyltered-release]] (full release/store runbook), [[project-unfyltered]].
