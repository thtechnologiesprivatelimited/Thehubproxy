-- +goose Up
-- Per-member read cursor for channel unread badges. A channel's post_seq is the
-- high-water mark of posts; unread = post_seq - last_read_seq (floored at 0).
-- Defaults to 0, so every existing member starts with "all posts unread" until
-- they next open the channel — acceptable, and self-corrects on first open.
ALTER TABLE channel_members ADD COLUMN last_read_seq BIGINT NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE channel_members DROP COLUMN last_read_seq;
