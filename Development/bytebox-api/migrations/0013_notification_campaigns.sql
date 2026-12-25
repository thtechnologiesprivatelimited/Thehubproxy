-- +goose Up
-- +goose StatementBegin

-- Admin-composed push campaigns: the history/state behind the notification
-- panel. A campaign is composed once, then delivered (immediately or on a
-- schedule) to a resolved audience; per-recipient delivery still writes rows to
-- the existing `notifications` inbox via the notify() helper, so this table is
-- the campaign-level record (who/what/when + aggregate counts), not a per-user
-- log. kind mirrors the notifications.kind CHECK so it feeds notify() cleanly.
CREATE TABLE notification_campaigns (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title           TEXT NOT NULL,
    body            TEXT NOT NULL DEFAULT '',
    image_url       TEXT,                              -- optional banner (public https URL)
    link            TEXT,                              -- optional deep link / in-app route
    kind            TEXT NOT NULL DEFAULT 'system'
                    CHECK (kind IN ('info','upload','share','storage','referral','system')),
    segment         TEXT NOT NULL DEFAULT 'all'
                    CHECK (segment IN ('all','plan:free','plan:premium','users')),
    target_user_ids UUID[] NOT NULL DEFAULT '{}',      -- used when segment = 'users'
    status          TEXT NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft','scheduled','sending','sent','failed','canceled')),
    scheduled_at    TIMESTAMPTZ,                       -- set when status = 'scheduled'
    recipients      INT NOT NULL DEFAULT 0,            -- device tokens targeted at send time
    sent_count      INT NOT NULL DEFAULT 0,
    failed_count    INT NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at         TIMESTAMPTZ
);
CREATE INDEX idx_campaigns_status_created ON notification_campaigns(status, created_at DESC);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS notification_campaigns;
-- +goose StatementEnd
