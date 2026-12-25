-- +goose Up
-- Platform moderation: triage state for abuse reports, and a takedown ledger.
--
-- Until now `user_reports` was write-only — `CreateUserReport` is the only query
-- that touches it, there is no read path, and nothing records whether a report
-- was ever looked at. Reports have been accumulating unseen since 2026-06.
--
-- Widening user_reports is safe: it has no `SELECT *` query, so no generated
-- scan can overflow (contrast app_config/files/users, where an ALTER without a
-- matching `sqlc generate` silently breaks reads).

ALTER TABLE user_reports
    ADD COLUMN IF NOT EXISTS status          text        NOT NULL DEFAULT 'open',
    ADD COLUMN IF NOT EXISTS resolved_at     timestamptz,
    -- TEXT, not a FK: there is no admin identity yet. Phase 0 writes the
    -- break-glass pseudo-actor; once admin_users exists this carries the admin
    -- email, which is what you want in an audit trail anyway (it survives the
    -- admin row being deleted).
    ADD COLUMN IF NOT EXISTS resolved_by     text        NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS resolution_note text        NOT NULL DEFAULT '';

ALTER TABLE user_reports DROP CONSTRAINT IF EXISTS user_reports_status_check;
ALTER TABLE user_reports ADD CONSTRAINT user_reports_status_check
    CHECK (status IN ('open', 'reviewing', 'actioned', 'dismissed'));

-- The queue is always read newest-open-first.
CREATE INDEX IF NOT EXISTS idx_user_reports_status_created
    ON user_reports (status, created_at DESC);

-- Takedown ledger.
--
-- Takedowns are enforced at a single choke point rather than by adding checks to
-- every read path: taking a file down soft-deletes it and revokes its shares in
-- one transaction, and every existing query already carries `AND deleted_at IS
-- NULL`. This table is what makes that reversible and attributable, and what
-- stops the owner un-deleting it from their own recycle bin.
CREATE TABLE IF NOT EXISTS content_takedowns (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    target_kind text NOT NULL,
    target_id   uuid NOT NULL,
    -- Denormalised so the ledger still reads correctly after the target row is
    -- hard-deleted by the janitor.
    owner_id    uuid REFERENCES users(id) ON DELETE SET NULL,
    report_id   uuid REFERENCES user_reports(id) ON DELETE SET NULL,
    reason      text        NOT NULL,
    actor       text        NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now(),
    reverted_at timestamptz,
    reverted_by text        NOT NULL DEFAULT '',
    CONSTRAINT content_takedowns_kind_check
        CHECK (target_kind IN ('file', 'channel', 'channel_post', 'message', 'story', 'share'))
);

-- One ACTIVE takedown per target; reverted rows stay as history.
--
-- ⚠ This is a PARTIAL unique index. Postgres will not infer it for ON CONFLICT
-- unless the statement repeats the predicate verbatim, so anything upserting
-- here must say `ON CONFLICT (target_kind, target_id) WHERE reverted_at IS NULL`
-- or it fails at runtime with SQLSTATE 42P10 — which sqlc cannot catch, because
-- sqlc.yaml has no `database:` block and codegen is static-parse only. The
-- handlers deliberately check-then-insert inside a transaction instead, and rely
-- on this index only as a backstop against a race.
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_takedowns_active
    ON content_takedowns (target_kind, target_id) WHERE reverted_at IS NULL;

-- Ledger browsing (newest first, and per-owner drill-down).
CREATE INDEX IF NOT EXISTS idx_content_takedowns_created
    ON content_takedowns (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_content_takedowns_owner
    ON content_takedowns (owner_id);

-- +goose Down
DROP INDEX IF EXISTS idx_content_takedowns_owner;
DROP INDEX IF EXISTS idx_content_takedowns_created;
DROP INDEX IF EXISTS idx_content_takedowns_active;
DROP TABLE IF EXISTS content_takedowns;

DROP INDEX IF EXISTS idx_user_reports_status_created;
ALTER TABLE user_reports DROP CONSTRAINT IF EXISTS user_reports_status_check;
ALTER TABLE user_reports
    DROP COLUMN IF EXISTS resolution_note,
    DROP COLUMN IF EXISTS resolved_by,
    DROP COLUMN IF EXISTS resolved_at,
    DROP COLUMN IF EXISTS status;
