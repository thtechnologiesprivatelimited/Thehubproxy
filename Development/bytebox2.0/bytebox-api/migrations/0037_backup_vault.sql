-- +goose Up
-- +goose StatementBegin
-- Permanent backup vault: a non-NULL backed_up_at marks a file as an archived
-- backup copy — it stays in Backup/Restore even when deleted from Files, and the
-- janitor never purges it (see ListExpiredTrashRefs).
ALTER TABLE files ADD COLUMN backed_up_at TIMESTAMPTZ;
-- +goose StatementEnd
-- +goose StatementBegin
-- Backfill: keep today's Restore contents (every live photo & video) in the vault
-- so switching Restore to a backed_up_at filter doesn't empty existing users' view.
UPDATE files SET backed_up_at = created_at
  WHERE deleted_at IS NULL AND kind IN ('image', 'video');
-- +goose StatementEnd
-- +goose StatementBegin
CREATE INDEX idx_files_backed_up ON files (owner_id, backed_up_at DESC)
  WHERE backed_up_at IS NOT NULL;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS idx_files_backed_up;
ALTER TABLE files DROP COLUMN IF EXISTS backed_up_at;
-- +goose StatementEnd
