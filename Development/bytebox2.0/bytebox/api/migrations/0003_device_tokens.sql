-- +goose Up
-- +goose StatementBegin
-- Push-notification device registrations (FCM tokens). One row per device token;
-- a token is globally unique and re-binds to whichever user last registered it
-- (handled by the UpsertDeviceToken ON CONFLICT). Cascades away with the user.
CREATE TABLE device_tokens (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token       TEXT NOT NULL UNIQUE,
    platform    TEXT,
    created_at  TIMESTAMPTZ DEFAULT now(),
    updated_at  TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX idx_device_tokens_user ON device_tokens(user_id);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE device_tokens;
-- +goose StatementEnd
