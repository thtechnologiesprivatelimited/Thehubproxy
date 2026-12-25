-- +goose Up
-- +goose StatementBegin

-- Server-tunable ad behaviour, exposed publicly at GET /v1/config so the client
-- AdManager can be retuned (or ads killed entirely) with no app release. Kept as
-- its own singleton table rather than columns on app_config, whose GetAppConfig
-- query is `SELECT *` — adding columns there would break its fixed scan.
CREATE TABLE ads_config (
    id                       INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    ads_enabled              BOOLEAN NOT NULL DEFAULT TRUE,  -- master kill-switch
    ads_free_only            BOOLEAN NOT NULL DEFAULT TRUE,  -- suppress ads for premium
    ads_interstitial_min_sec INT     NOT NULL DEFAULT 75,    -- min gap between interstitials
    ads_appopen_min_sec      INT     NOT NULL DEFAULT 14400, -- min gap between app-open ads
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO ads_config (id) VALUES (1) ON CONFLICT DO NOTHING;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS ads_config;
-- +goose StatementEnd
