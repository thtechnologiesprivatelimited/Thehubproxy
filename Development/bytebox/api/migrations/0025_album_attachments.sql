-- +goose Up
-- +goose StatementBegin

-- Telegram-style albums: an ordered list of file attachments per chat message
-- and per channel post. The existing messages.file_id / channel_posts.file_id
-- columns are kept as the COVER (== attachments[0]) so old clients that read a
-- single `attachment` still render. `position` is a dense 0-based index that
-- encodes album order.
CREATE TABLE message_attachments (
    message_id UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    file_id    UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    position   INT  NOT NULL,
    PRIMARY KEY (message_id, position)
);
-- Lookup by file for per-file download authorization (WHERE file_id = $2).
CREATE INDEX idx_message_attachments_file ON message_attachments(file_id);

CREATE TABLE channel_post_attachments (
    post_id  UUID NOT NULL REFERENCES channel_posts(id) ON DELETE CASCADE,
    file_id  UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    position INT  NOT NULL,
    PRIMARY KEY (post_id, position)
);
CREATE INDEX idx_channel_post_attachments_file ON channel_post_attachments(file_id);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS channel_post_attachments;
DROP TABLE IF EXISTS message_attachments;
-- +goose StatementEnd
