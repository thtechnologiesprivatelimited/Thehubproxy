-- name: GetAppConfig :one
SELECT * FROM app_config WHERE id = 1;

-- name: UpdateAppConfig :one
UPDATE app_config
SET force_enabled = $1,
    skippable     = $2,
    min_build     = $3,
    latest_build  = $4,
    latest_name   = $5,
    store_url     = $6,
    force_message = $7,
    soft_message  = $8,
    updated_at    = now()
WHERE id = 1
RETURNING *;
