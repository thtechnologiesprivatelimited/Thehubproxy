-- +goose Up
-- +goose StatementBegin

-- Admin-editable mobile-app version gate. Replaces the env-only config behind
-- GET /v1/version so the force-update minimum (and messaging) can be changed
-- live from the admin panel without an API redeploy. Single-row table: the
-- CHECK (id = 1) makes it a singleton. Defaults mirror the previous env values
-- so behaviour is unchanged on first deploy.
CREATE TABLE app_config (
    id            INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    force_enabled BOOLEAN NOT NULL DEFAULT TRUE,   -- master switch for the hard gate
    skippable     BOOLEAN NOT NULL DEFAULT FALSE,  -- if true, the force screen offers "Later"
    min_build     INT  NOT NULL DEFAULT 1,         -- builds below this are force-gated
    latest_build  INT  NOT NULL DEFAULT 7,         -- builds below this get the soft nudge
    latest_name   TEXT NOT NULL DEFAULT '1.0.0',
    store_url     TEXT NOT NULL DEFAULT 'https://play.google.com/store/apps/details?id=app.bytebox.bytebox_app',
    force_message TEXT NOT NULL DEFAULT 'A new version of ByteBox is required to continue.',
    soft_message  TEXT NOT NULL DEFAULT 'A new version of ByteBox is available.',
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO app_config (id) VALUES (1) ON CONFLICT DO NOTHING;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS app_config;
-- +goose StatementEnd
