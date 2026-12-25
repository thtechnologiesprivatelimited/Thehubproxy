-- +goose Up
-- +goose StatementBegin

-- Self-service invite links for group conversations.
CREATE TABLE conversation_invites (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    token           TEXT NOT NULL UNIQUE,
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    max_uses        INT NOT NULL DEFAULT 0,   -- 0 = unlimited
    uses            INT NOT NULL DEFAULT 0,
    expires_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_conversation_invites_conv ON conversation_invites(conversation_id);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS conversation_invites;
-- +goose StatementEnd
