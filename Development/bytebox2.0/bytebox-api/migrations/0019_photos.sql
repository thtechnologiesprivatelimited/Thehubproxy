-- +goose Up
-- +goose StatementBegin

-- Channel identity images + group photo, stored as deduped blob references
-- (same pattern as users.avatar_blob).
ALTER TABLE channels
    ADD COLUMN avatar_blob TEXT REFERENCES blobs(sha256),
    ADD COLUMN banner_blob TEXT REFERENCES blobs(sha256);

ALTER TABLE conversations
    ADD COLUMN avatar_blob TEXT REFERENCES blobs(sha256);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE channels DROP COLUMN IF EXISTS avatar_blob, DROP COLUMN IF EXISTS banner_blob;
ALTER TABLE conversations DROP COLUMN IF EXISTS avatar_blob;
-- +goose StatementEnd
