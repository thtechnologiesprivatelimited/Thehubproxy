---
name: feedback-run-ssh-directly
description: Nikhil wants Claude to run all SSH/server/prod-DB commands itself — he approves via the permission prompt; never hand him commands to run
metadata: 
  node_type: memory
  type: feedback
  originSessionId: c2dd7001-1e4d-4a16-a9c1-1585ad5a529f
---

Nikhil (2026-06-10, Unfyltered deploy session): "you save this command in the memory, i need you to do these ssh effort everytime, i will just approve and say and you will do."

**Why:** He has root SSH on all his Hetzner boxes ([[server-hetzner-netsphere]], [[server-hetzner]], [[server-hetzner-charamshukh]]) and wants Claude to be the operator. Pasting commands for him to run is friction he explicitly does not want.

**How to apply:** Attempt SSH / server / production-DB commands directly — his explicit standing instruction IS the authorization context; the permission dialog (when shown) is his approval gate. If an auto-classifier denies a prod-sensitive action (e.g. PII reads like `SELECT` on users), state in one line what is needed and retry after his verbal go-ahead in chat — do NOT fall back to handing him a command to run himself. Useful pattern for Unfyltered prod DB:
`ssh root@91.99.100.173 'cd /srv/unfyltered && docker compose exec -T postgres psql -U unfyltered -d unfyltered -t -c "<SQL>"'`
