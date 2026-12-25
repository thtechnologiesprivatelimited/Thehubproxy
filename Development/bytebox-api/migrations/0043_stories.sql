-- +goose Up
-- +goose StatementBegin

-- Ephemeral stories (Telegram/Instagram-style): a photo/video that a user posts
-- and that auto-expires after 24h. Visible to the author's contacts + the author.
CREATE TABLE stories (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    author_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    file_id    UUID REFERENCES files(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL DEFAULT 'image' CHECK (kind IN ('image','video')),
    caption    TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_stories_author_active ON stories(author_id, expires_at);

-- Who has seen a story (drives the "seen" ring + the author's viewer list).
CREATE TABLE story_views (
    story_id  UUID NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    viewer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    viewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (story_id, viewer_id)
);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TABLE IF EXISTS story_views;
DROP TABLE IF EXISTS stories;

-- +goose StatementEnd
