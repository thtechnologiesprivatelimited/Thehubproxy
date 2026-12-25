# Contributing

This is a live product with paying users on Google Play. The bar is "would I be
comfortable if this shipped to production tonight", because it might.

## Getting set up

[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) has the full setup. Get the backend
running and the app talking to it before you write anything.

Then read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). A lot of what looks odd
in this codebase is a scar from a specific production incident, and that document
explains which is which.

## Branches and commits

Branch off `main`:

```
feat/short-description
fix/short-description
chore/short-description
```

Write commit messages that explain the change and why it was needed, not what the
diff already shows. One logical change per commit.

Open a pull request against `main`. Do not push directly to `main`.

## What has to pass

Run the checks for whatever you touched. Everything must be clean before review,
not after.

```bash
cd api    && go vet ./... && go test ./... -count=1
cd app    && flutter analyze && flutter test
cd web    && npm run build
cd admin  && npm run build
cd terabot/bot && npm test
```

`flutter analyze` should stay at its current level. Do not add new warnings and
then explain them in the pull request.

## Database changes

1. Add a **new** numbered file in `api/migrations/`. Never edit one that has
   already run in production.
2. Write or update the query in `api/internal/store/queries/`.
3. Run `make sqlc`.
4. Commit the generated code in `internal/store/gen/` along with the rest. Do not
   hand-edit it.

If your migration is destructive or long-running, say so in the pull request
description. Someone has to run it against live data.

## Things not to do

**Do not commit secrets.** Not in code, not in a config file, not in a test
fixture, not temporarily. If one lands in a commit, rotating the credential is the
fix. Deleting the file in a later commit is not, because the history keeps it.

**Do not put logic only in the client.** The app, the website and the admin panel
are all untrusted. Every rule has to be enforced server-side too.

**Do not read display names directly from the user row.** Route them through the
identity chokepoint in `api/internal/httpapi/identity.go`. That code exists
because a fallback once leaked users' phone numbers to strangers.

**Do not make object storage failures fatal.** A storage outage should break file
endpoints only, not login and chat.

**Do not add a global HTTP timeout.** It was there once and it killed long uploads
and would have cut video streams.

**Do not deploy or upload a store build without being asked.** Building and
testing locally is always fine. Anything that reaches users needs an explicit
go-ahead.

## Writing style in user-facing text

Anything a user reads (app copy, error messages, notifications, the website)
should sound like a person wrote it. Plain words, no filler, no em-dashes, no
marketing throat-clearing. Say the thing.

## Pull request checklist

- [ ] Tests and analysis pass for every component I touched
- [ ] Migration is new and numbered, generated code is regenerated and committed
- [ ] No secrets, keystores, `.env` files or provisioning profiles in the diff
- [ ] Server-side validation exists for anything the client enforces
- [ ] I ran it, not just built it
- [ ] The description says what breaks if this is wrong
