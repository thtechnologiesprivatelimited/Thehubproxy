-- +goose Up
-- +goose StatementBegin

-- Suggested Users (Instagram-style discovery on the Chats tab).
-- discoverable: opt-out flag for appearing in other users' suggestions.
-- Kept on user_privacy so a missing row still means "discoverable" (the
-- loadPrivacy default), matching every other privacy field.
ALTER TABLE user_privacy ADD COLUMN discoverable BOOLEAN NOT NULL DEFAULT true;

-- Short profile blurb shown on suggestion cards.
ALTER TABLE users ADD COLUMN bio TEXT;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE user_privacy DROP COLUMN IF EXISTS discoverable;
ALTER TABLE users DROP COLUMN IF EXISTS bio;
-- +goose StatementEnd
