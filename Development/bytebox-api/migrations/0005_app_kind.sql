-- +goose Up
-- +goose StatementBegin
-- Add an 'app' file kind for installers/binaries (.apk, .exe, .ipa, .dmg, .msi,
-- .deb, .appimage). These previously bucketed as 'other'; new uploads classify
-- as 'app' so the apps can group/badge them. Existing rows are untouched.
ALTER TABLE files
    DROP CONSTRAINT IF EXISTS files_kind_check;
ALTER TABLE files
    ADD CONSTRAINT files_kind_check
    CHECK (kind IN ('video','image','doc','audio','archive','app','other'));
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
-- Reverting requires no 'app' rows to remain; reclassify them to 'other' first
-- so the narrower constraint can be re-applied.
UPDATE files SET kind = 'other' WHERE kind = 'app';
ALTER TABLE files
    DROP CONSTRAINT IF EXISTS files_kind_check;
ALTER TABLE files
    ADD CONSTRAINT files_kind_check
    CHECK (kind IN ('video','image','doc','audio','archive','other'));
-- +goose StatementEnd
