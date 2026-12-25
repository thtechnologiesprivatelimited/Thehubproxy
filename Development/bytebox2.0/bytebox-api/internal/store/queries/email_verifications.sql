-- name: UpsertEmailCode :exec
INSERT INTO email_verifications (user_id, code_hash, expires_at, attempts, created_at)
VALUES ($1, $2, $3, 0, now())
ON CONFLICT (user_id) DO UPDATE
  SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, attempts = 0, created_at = now();

-- name: GetEmailCode :one
SELECT user_id, code_hash, expires_at, attempts, created_at
FROM email_verifications WHERE user_id = $1;

-- name: IncEmailCodeAttempts :exec
UPDATE email_verifications SET attempts = attempts + 1 WHERE user_id = $1;

-- name: DeleteEmailCode :exec
DELETE FROM email_verifications WHERE user_id = $1;
