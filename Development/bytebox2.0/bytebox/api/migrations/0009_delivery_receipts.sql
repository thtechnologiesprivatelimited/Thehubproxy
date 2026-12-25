-- +goose Up
-- +goose StatementBegin

-- Mirror of last_read_seq for the delivered (✓✓-grey) tick. A client bumps this
-- via a "delivered" WS frame on message receipt; the sender gets a "receipt" event.
ALTER TABLE conversation_members ADD COLUMN last_delivered_seq BIGINT NOT NULL DEFAULT 0;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE conversation_members DROP COLUMN IF EXISTS last_delivered_seq;
-- +goose StatementEnd
