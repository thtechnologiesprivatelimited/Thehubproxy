-- +goose Up
-- +goose StatementBegin

-- Identity repair: stop phone numbers travelling inside the `name` field.
--
-- Phone signup (auth_handlers.go) seeded display_name with the raw E.164
-- number, and EVERY "name" the API emits derives from display_name — so ~3.1k
-- phone numbers reach every surface, including unauthenticated share pages,
-- unauthenticated storefronts, and a ~4.9k-member public channel roster that
-- any logged-in account can dump in one request.
--
-- Order matters: snapshot for rollback, give every account a stable opaque
-- @handle, overwrite the leaking names with it, then install a storage-layer
-- trigger so the invariant holds for rows written by the OLD binary during the
-- ~60s between `migrate` finishing and the api container restarting.

-- 1. Rollback snapshot, so Down is a true inverse rather than a no-op.
CREATE TABLE users_identity_backup_0051 AS
SELECT id, display_name AS old_display_name, username AS old_username, now() AS taken_at
FROM users;
ALTER TABLE users_identity_backup_0051 ADD PRIMARY KEY (id);

-- 2. Chosen vs auto-assigned. The app's "pick a username" gate keys off this:
--    after the backfill nobody has a NULL username, so a `username IS NULL`
--    gate could never fire again.
ALTER TABLE users ADD COLUMN IF NOT EXISTS username_set_at TIMESTAMPTZ;
UPDATE users SET username_set_at = now() WHERE username IS NOT NULL;

-- 3. Assign a handle to every non-deleted account that lacks one.
--    Deterministic in the row's own id (so a re-run is idempotent) with a
--    re-salting retry, which makes it provably collision-free and unable to
--    steal one of the handles users already chose.
DO $$
DECLARE r RECORD; cand TEXT; n INT;
BEGIN
  FOR r IN SELECT id FROM users WHERE status <> 'deleted' AND username IS NULL LOOP
    n := 0;
    LOOP
      cand := 'user_' || substr(md5(r.id::text || 'bytebox-handle-v1' || n::text), 1, 8);
      EXIT WHEN NOT EXISTS (SELECT 1 FROM users WHERE username = cand);
      n := n + 1;
      IF n > 32 THEN RAISE EXCEPTION 'handle generation exhausted for %', r.id; END IF;
    END LOOP;
    -- username_set_at deliberately stays NULL: this handle was not chosen.
    UPDATE users SET username = cand WHERE id = r.id;
  END LOOP;
END $$;

-- 4. Kill the leak. display_name := the handle, so chats stay tellable apart
--    (a shared "ByteBox user" would make 1.2k direct conversations identical).
--
--    The predicate strips separators first, which is what catches every real
--    shape: +91XXXXXXXXXX, 91XXXXXXXXXX, bare 10-digit, spaced, punctuated,
--    and other-country. It deliberately does NOT match names like
--    'ahadkhan6363195' — all 76 such rows have phone IS NULL, i.e. they are
--    self-chosen names, and renaming them would be damage with no privacy gain.
--
--    The second clause covers display_names that are a full email address:
--    same leak rails, different class of PII, invisible to any phone predicate.
UPDATE users
SET display_name = username, updated_at = now()
WHERE status <> 'deleted'
  AND ( regexp_replace(display_name, '[[:space:]()+.-]', '', 'g') ~ '^[0-9]{7,15}$'
        OR display_name ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' );

-- 5. Blank / unslugifiable names (Devanagari, emoji, empty) get the handle too.
--    Real non-Latin names are NOT leaks and are left alone by step 4.
UPDATE users SET display_name = username, updated_at = now()
WHERE status <> 'deleted' AND btrim(display_name) = '';

-- 6. Storage-layer invariant. Scoped to the identity columns on UPDATE so the
--    hot paths (AddUsedBytes on every upload, trackActivity on every request)
--    never pay for it.
CREATE OR REPLACE FUNCTION users_ensure_identity() RETURNS trigger AS $fn$
DECLARE cand TEXT; n INT := 0; nm TEXT;
BEGIN
  -- DeleteAccount tombstones the row (username NULL, name 'Deleted account');
  -- never fight it.
  IF NEW.status = 'deleted' THEN
    RETURN NEW;
  END IF;

  nm := btrim(coalesce(NEW.display_name, ''));
  IF regexp_replace(nm, '[[:space:]()+.-]', '', 'g') ~ '^[0-9]{7,15}$'
     OR nm ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
    nm := '';  -- a phone number or an email address is never a name
  END IF;

  IF NEW.username IS NULL THEN
    LOOP
      cand := 'user_' || substr(md5(NEW.id::text || 'bytebox-handle-v1' || n::text), 1, 8);
      EXIT WHEN NOT EXISTS (SELECT 1 FROM users WHERE username = cand);
      n := n + 1;
      IF n > 32 THEN RAISE EXCEPTION 'handle generation exhausted for %', NEW.id; END IF;
    END LOOP;
    NEW.username := cand;
  END IF;

  IF nm = '' THEN
    nm := NEW.username;
  END IF;
  NEW.display_name := nm;
  RETURN NEW;
END $fn$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_ensure_identity_ins
  BEFORE INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION users_ensure_identity();

CREATE TRIGGER trg_users_ensure_identity_upd
  BEFORE UPDATE OF display_name, username, status ON users
  FOR EACH ROW EXECUTE FUNCTION users_ensure_identity();

-- 7. Enforce "every live account has a handle" WITHOUT breaking self-delete:
--    DeleteAccount (users.sql) nulls username to free it for re-registration,
--    so a blanket NOT NULL would make account deletion fail. NOT VALID first
--    avoids holding ACCESS EXCLUSIVE across a full scan.
ALTER TABLE users ADD CONSTRAINT users_username_present
  CHECK (status = 'deleted' OR username IS NOT NULL) NOT VALID;
ALTER TABLE users VALIDATE CONSTRAINT users_username_present;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_username_present;
DROP TRIGGER IF EXISTS trg_users_ensure_identity_upd ON users;
DROP TRIGGER IF EXISTS trg_users_ensure_identity_ins ON users;
DROP FUNCTION IF EXISTS users_ensure_identity();

-- Restore ONLY rows we wrote that nobody has since changed, so a rollback can
-- never clobber a handle a real user picked in the meantime.
UPDATE users u
SET display_name = b.old_display_name,
    username     = b.old_username,
    updated_at   = now()
FROM users_identity_backup_0051 b
WHERE u.id = b.id
  AND u.username_set_at IS NULL
  AND u.username IS NOT DISTINCT FROM (
        CASE WHEN b.old_username IS NULL
             THEN 'user_' || substr(md5(u.id::text || 'bytebox-handle-v1' || '0'), 1, 8)
             ELSE b.old_username END);

ALTER TABLE users DROP COLUMN IF EXISTS username_set_at;
DROP TABLE IF EXISTS users_identity_backup_0051;

-- +goose StatementEnd
