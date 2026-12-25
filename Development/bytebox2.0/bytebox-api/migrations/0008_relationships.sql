-- +goose Up
-- +goose StatementBegin

-- Directional social graph: a user marks a peer as a contact or blocks them.
-- (user_id, peer_id, kind) is the PK, so 'contact' and 'blocked' are independent
-- rows — blocking does not require an existing contact and vice-versa.
CREATE TABLE relationships (
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    peer_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('contact','blocked')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, peer_id, kind),
    CHECK (user_id <> peer_id)
);
-- Reverse lookups: "who blocked me?" / "who has me as a contact?"
CREATE INDEX idx_relationships_peer ON relationships(peer_id, kind);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS relationships;
-- +goose StatementEnd
