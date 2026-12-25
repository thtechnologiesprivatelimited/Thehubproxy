-- +goose Up
-- +goose StatementBegin

-- Reply / forward / edit / delete metadata on messages.
ALTER TABLE messages ADD COLUMN reply_to_id UUID REFERENCES messages(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN forward_from_message_id UUID REFERENCES messages(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN forward_from_user_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN edited_at TIMESTAMPTZ;
ALTER TABLE messages ADD COLUMN is_deleted BOOLEAN NOT NULL DEFAULT false;

-- Pinned messages per conversation.
CREATE TABLE conversation_pins (
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id      UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    pinned_by       UUID REFERENCES users(id) ON DELETE SET NULL,
    pinned_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, message_id)
);
CREATE INDEX idx_conversation_pins_conv ON conversation_pins(conversation_id, pinned_at DESC);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS conversation_pins;
ALTER TABLE messages DROP COLUMN IF EXISTS is_deleted;
ALTER TABLE messages DROP COLUMN IF EXISTS edited_at;
ALTER TABLE messages DROP COLUMN IF EXISTS forward_from_user_id;
ALTER TABLE messages DROP COLUMN IF EXISTS forward_from_message_id;
ALTER TABLE messages DROP COLUMN IF EXISTS reply_to_id;
-- +goose StatementEnd
