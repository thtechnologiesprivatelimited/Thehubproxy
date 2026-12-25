-- +goose Up
-- +goose StatementBegin

-- Connection requests: a user asks to connect; the recipient accepts or rejects.
-- Replaces instant-add for "Add Friends". On accept, reciprocal 'contact'
-- relationships are created (mutual friends).
CREATE TABLE contact_requests (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requester_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status       TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','accepted','rejected','canceled')),
    message      TEXT NOT NULL DEFAULT '',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    responded_at TIMESTAMPTZ,
    CHECK (requester_id <> recipient_id),
    UNIQUE (requester_id, recipient_id)
);
CREATE INDEX idx_contact_requests_recipient ON contact_requests(recipient_id, status);
CREATE INDEX idx_contact_requests_requester ON contact_requests(requester_id, status);

-- Trust & safety: a user reports another user (or a specific message).
CREATE TABLE user_reports (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reporter_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_user_id    UUID REFERENCES users(id) ON DELETE CASCADE,
    target_message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
    reason            TEXT NOT NULL DEFAULT '',
    details           TEXT NOT NULL DEFAULT '',
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_user_reports_target ON user_reports(target_user_id);

-- Allow the new 'contact_request' notification kind.
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
    CHECK (kind IN ('info','upload','share','storage','referral','system','contact_request'));

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
    CHECK (kind IN ('info','upload','share','storage','referral','system'));
DROP TABLE IF EXISTS user_reports;
DROP TABLE IF EXISTS contact_requests;
-- +goose StatementEnd
