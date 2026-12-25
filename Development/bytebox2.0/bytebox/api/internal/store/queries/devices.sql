-- name: UpsertDeviceToken :exec
INSERT INTO device_tokens (user_id, token, platform)
VALUES ($1, $2, $3)
ON CONFLICT (token) DO UPDATE
SET user_id    = excluded.user_id,
    platform   = excluded.platform,
    updated_at = now();

-- name: ListAllDeviceTokens :many
SELECT * FROM device_tokens ORDER BY created_at;

-- name: ListUserDeviceTokens :many
SELECT * FROM device_tokens WHERE user_id = $1;

-- ── Admin notification targeting ────────────────────────────────────────────

-- name: ListDeviceTokensByPlan :many
SELECT dt.* FROM device_tokens dt
JOIN users u ON u.id = dt.user_id
WHERE u.plan = $1 AND u.status = 'active';

-- name: ListDeviceTokensForUsers :many
SELECT * FROM device_tokens
WHERE user_id = ANY(sqlc.arg('user_ids')::uuid[]);

-- name: CountAllDeviceTokens :one
SELECT count(*) FROM device_tokens;

-- name: CountDeviceTokensByPlan :one
SELECT count(*) FROM device_tokens dt
JOIN users u ON u.id = dt.user_id
WHERE u.plan = $1 AND u.status = 'active';

-- name: CountDeviceTokensForUsers :one
SELECT count(*) FROM device_tokens
WHERE user_id = ANY(sqlc.arg('user_ids')::uuid[]);
