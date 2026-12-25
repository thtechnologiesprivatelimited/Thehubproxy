-- +goose Up
-- +goose StatementBegin
-- Telegram-style phone privacy: who can SEE my number, and who can FIND me by it.
-- phone_visibility defaults to 'contacts' (private-by-default, like Telegram).
-- phone_findable defaults to 'everyone' so contact-sync keeps working; the legacy
-- phone_discoverable boolean is backfilled into it (false → 'nobody').
ALTER TABLE user_privacy
    ADD COLUMN phone_visibility TEXT NOT NULL DEFAULT 'contacts'
        CHECK (phone_visibility IN ('everyone','contacts','nobody')),
    ADD COLUMN phone_findable TEXT NOT NULL DEFAULT 'everyone'
        CHECK (phone_findable IN ('everyone','contacts','nobody'));
UPDATE user_privacy SET phone_findable = 'nobody' WHERE phone_discoverable = false;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE user_privacy DROP COLUMN phone_visibility, DROP COLUMN phone_findable;
-- +goose StatementEnd
