# ADR 0006 — The platform-operator console stays a CLI

Date: 2026-07-30 · Status: accepted (no code change — records why `platformctl` is the answer to FR-TEN-05)

## Context

FR-TEN-05 (TC-TEN-05) names a "platform operator console" whose expected result
is: a new tenant is created with seeded channel masters and empty masters ready
for bulk upload, and its Admin can log in immediately and upload items and
vendors.

That capability exists today as `cmd/platformctl create-tenant`. A Section-4
audit recorded TEN-05 as PARTIAL on the grounds that the console is a CLI and
`admin-web` has no operator UI, which raised the question of whether to add a
tenant-creation endpoint and screen.

`cmd/platformctl/main.go` already states the constraint in its own header:
tenant creation is deliberately NOT an API surface for tenant admins; it is
restricted to the platform operator per the SRS §4.2 note on M17.

## Decision

Keep tenant creation in the CLI. Do not add a tenant-creation endpoint to the
tenant-scoped API, and do not add a creation screen to the tenant admin app.

## Why

Every route in the API is reached with a tenant-scoped token, and isolation
rests on `current_tenant()` predicates plus (once the serving role is switched,
see the MIGRATE_DATABASE_URL split) row-level security. A tenant-creation
endpoint is inherently cross-tenant: it cannot be scoped by `current_tenant()`,
because the tenant it creates does not exist yet. Serving it from the same
surface would mean a second, unscoped authorization path next to the one the
whole isolation story depends on — for an operation performed a handful of
times in a product's life.

A GUI would also need an operator identity distinct from any tenant user, which
is a new auth surface (its own credentials, session, audit trail) built to
create rows a `psql`-adjacent binary already creates correctly.

## Verified

`platformctl create-tenant` was run end to end on preview (2026-07-30), creating
TENANT-C. The result matches TC-TEN-05's expected result exactly:

- 4 channel masters seeded, 4 immutable core roles, 1 Admin user
- 0 items and 0 vendors — empty masters, ready for bulk upload
- the Admin logs in and receives a working token
- that token sees its own empty masters, NOT the other tenant's 135 items
- branding applied from the `--color` flag (`#8A2BE2`)

So the requirement's substance is met. What is absent is a graphical wrapper,
not a capability.

## Consequences

- Onboarding a tenant needs shell access to the deployment host. Acceptable at
  the current cadence; revisit if tenant onboarding becomes routine or is
  delegated to non-engineers.
- TC-TEN-05 should be exercised through the CLI, and the test plan's
  "operator console" read as the operator's tooling rather than a web screen.
- If a console is ever built, it belongs on a separate operator surface with its
  own authentication — not bolted onto the tenant API.
