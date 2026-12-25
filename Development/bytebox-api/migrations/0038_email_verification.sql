-- +goose Up
-- +goose StatementBegin
-- Pending email-verification codes (one per user; hashed, expiring, attempt-capped).
CREATE TABLE email_verifications (
  user_id    UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts   INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- +goose StatementEnd
-- +goose StatementBegin
-- Grandfather every existing email account as verified, so only NEW email
-- signups are gated (existing users never received a code and must not be locked out).
UPDATE users SET email_verified = true WHERE email IS NOT NULL AND email_verified = false;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS email_verifications;
-- +goose StatementEnd
