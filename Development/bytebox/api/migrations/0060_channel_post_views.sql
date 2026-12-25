-- +goose Up
-- Per-user view ledger for channel posts.
--
-- channel_posts.view_count existed since 0006 but was only ever advanced when
-- someone opened a post's COMMENTS (comments_handlers.go), which almost nobody
-- does — so the whole feed rendered "0 views" on 8.5k-subscriber channels and
-- the number read as broken.
--
-- The PK is the whole dedup story: a view is counted the first time a given
-- user sees a given post and never again, so the count means "people who saw
-- this" rather than "times it scrolled past", and a user re-opening a channel
-- cannot inflate it.
CREATE TABLE channel_post_views (
    post_id   UUID NOT NULL REFERENCES channel_posts(id) ON DELETE CASCADE,
    user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    viewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (post_id, user_id)
);

-- +goose Down
DROP TABLE channel_post_views;
