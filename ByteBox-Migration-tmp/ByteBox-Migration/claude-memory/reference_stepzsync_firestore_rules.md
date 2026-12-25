---
name: reference_stepzsync_firestore_rules
description: StepzSync Firestore rules — permissive catch-all defeats all the locks (incl. auto-win-bug step lock)
metadata: 
  node_type: memory
  type: reference
  originSessionId: 3da1af3a-3203-46d7-865e-bde9210f68cd
---

`~/Development/stepzsync/firestore.rules` (deployed to `stepzsync-750f9`) ends with a permissive catch-all:
```
match /{document=**} { allow read, write: if request.auth != null; }
```
Firestore grants access if ANY matching rule allows it, so this catch-all **OR-overrides every `allow write: if false` lock above it** — payments, health_baselines, step_ledger, fraud_attempts, and critically the `races/{id}/participants` step lock that's meant to kill the **auto-win bug** ([[project_stepzsync]]). Net effect today: any signed-in user can write `steps=99999` directly via the SDK, and can read all PII collections. This likely explains why the auto-win bug survived 6+ client-side patches — the rule-level lock is nullified.

To make the locks real, the catch-all must be scoped (explicit per-collection rules for chat/friends/user_races/race_invites/etc. instead of a blanket recursive grant) and tested in the emulator. NOT done yet — Nikhil deferred it (2026-06-14) in favor of the server-authoritative migration to Hetzner.

Done 2026-06-14: added a create-only, shape-validated `account_deletion_requests` rule (the website [[project_stepzsync_website]] /delete-account form + the in-app form are unauthenticated; deployed, unauth read confirmed 403). Its authed-read restriction is still only partial until the catch-all is fixed.
