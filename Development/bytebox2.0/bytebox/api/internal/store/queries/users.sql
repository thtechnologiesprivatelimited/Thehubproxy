-- name: GetUserByID :one
SELECT * FROM users WHERE id = $1 LIMIT 1;

-- name: GetUserByEmail :one
SELECT * FROM users WHERE email = $1 LIMIT 1;

-- name: GetUserByPhone :one
SELECT * FROM users WHERE phone = $1 LIMIT 1;

-- name: CreateUser :one
INSERT INTO users (email, phone, password_hash, display_name, email_verified, phone_verified)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING *;

-- name: UpdateUserProfile :one
-- username_set_at is stamped the first time a user actually CHOOSES a handle.
-- The app's "pick a username" gate keys off it: after migration 0051 every
-- account has a handle, so a NULL-username gate could never fire again.
UPDATE users
SET display_name    = COALESCE(sqlc.narg('display_name'), display_name),
    avatar_url      = COALESCE(sqlc.narg('avatar_url'), avatar_url),
    username        = COALESCE(sqlc.narg('username'), username),
    bio             = COALESCE(sqlc.narg('bio'), bio),
    username_set_at = CASE
                        WHEN sqlc.narg('username') IS NOT NULL THEN now()
                        ELSE username_set_at
                      END,
    updated_at      = now()
WHERE id = sqlc.arg('id')
RETURNING *;

-- name: GetUserByUsername :one
SELECT * FROM users WHERE username = $1 LIMIT 1;

-- ── Admin: notification audience + user picker ──────────────────────────────

-- name: ListActiveUserIDs :many
SELECT id FROM users WHERE status = 'active';

-- name: ListActiveUserIDsByPlan :many
SELECT id FROM users WHERE status = 'active' AND plan = $1;

-- name: CountActiveUsers :one
SELECT count(*) FROM users WHERE status = 'active';

-- name: CountActiveUsersByPlan :one
SELECT count(*) FROM users WHERE status = 'active' AND plan = $1;

-- name: SearchUsers :many
SELECT * FROM users
WHERE status = 'active'
  AND (
        sqlc.narg('q')::text IS NULL
        OR email        ILIKE '%' || sqlc.narg('q') || '%'
        OR display_name ILIKE '%' || sqlc.narg('q') || '%'
        OR username     ILIKE '%' || sqlc.narg('q') || '%'
        OR phone        ILIKE '%' || sqlc.narg('q') || '%'
      )
ORDER BY created_at DESC
LIMIT sqlc.arg('lim');

-- name: SetUserPlan :exec
UPDATE users SET plan = $2, quota_bytes = $3, updated_at = now() WHERE id = $1;

-- name: AddUsedBytes :exec
UPDATE users SET used_bytes = used_bytes + $2, updated_at = now() WHERE id = $1;

-- name: SubUsedBytes :exec
UPDATE users SET used_bytes = GREATEST(used_bytes - $2, 0), updated_at = now() WHERE id = $1;

-- AddQuotaBytes bumps a finite quota (referral rewards). Premium accounts carry
-- quota_bytes = -1 (unlimited) and are intentionally skipped.
-- name: AddQuotaBytes :exec
UPDATE users SET quota_bytes = quota_bytes + $2, updated_at = now()
WHERE id = $1 AND quota_bytes >= 0;

-- name: SetUserPassword :exec
UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1;

-- name: SetEmailVerified :exec
UPDATE users SET email_verified = true, updated_at = now() WHERE id = $1;

-- name: SetUserReferralCode :exec
UPDATE users SET referral_code = $2, updated_at = now() WHERE id = $1;

-- name: GetUserByReferralCode :one
SELECT * FROM users WHERE referral_code = $1::text LIMIT 1;

-- name: SetUserReferredBy :exec
UPDATE users SET referred_by = $2, updated_at = now() WHERE id = $1;

-- name: SetUserAvatarBlob :exec
UPDATE users SET avatar_blob = $2, avatar_url = $3, updated_at = now() WHERE id = $1;

-- name: GetIdentity :one
SELECT * FROM auth_identities WHERE provider = $1 AND subject = $2 LIMIT 1;

-- name: CreateIdentity :one
INSERT INTO auth_identities (user_id, provider, subject)
VALUES ($1, $2, $3)
RETURNING *;

-- name: DeleteAccount :exec
-- Anonymize + tombstone a user on self-delete: free email/phone/username for
-- re-registration, drop the password + avatar, and mark status='deleted'. The
-- row is kept (not hard-deleted) so FKs from owned channels/messages stay valid.
UPDATE users SET
    status        = 'deleted',
    email         = NULL,
    phone         = NULL,
    username      = NULL,
    password_hash = NULL,
    display_name  = 'Deleted account',
    avatar_url    = NULL,
    avatar_blob   = NULL,
    updated_at    = now()
WHERE id = $1;

-- ── Admin user management ───────────────────────────────────────────────────

-- name: ListUsersAdmin :many
-- Paginated, filterable list across ALL statuses (the picker SearchUsers is
-- active-only). Filters are optional (NULL = no filter).
SELECT id, email, phone, display_name, username, plan, status, used_bytes,
       last_active_at, created_at
FROM users
WHERE (sqlc.narg('status')::text IS NULL OR status = sqlc.narg('status'))
  AND (sqlc.narg('plan')::text IS NULL OR plan = sqlc.narg('plan'))
  AND (
        sqlc.narg('q')::text IS NULL
        OR email        ILIKE '%' || sqlc.narg('q') || '%'
        OR display_name ILIKE '%' || sqlc.narg('q') || '%'
        OR username     ILIKE '%' || sqlc.narg('q') || '%'
        OR phone        ILIKE '%' || sqlc.narg('q') || '%'
      )
ORDER BY created_at DESC
LIMIT sqlc.arg('lim') OFFSET sqlc.arg('off');

-- name: CountUsersAdmin :one
SELECT count(*)::bigint FROM users
WHERE (sqlc.narg('status')::text IS NULL OR status = sqlc.narg('status'))
  AND (sqlc.narg('plan')::text IS NULL OR plan = sqlc.narg('plan'))
  AND (
        sqlc.narg('q')::text IS NULL
        OR email        ILIKE '%' || sqlc.narg('q') || '%'
        OR display_name ILIKE '%' || sqlc.narg('q') || '%'
        OR username     ILIKE '%' || sqlc.narg('q') || '%'
        OR phone        ILIKE '%' || sqlc.narg('q') || '%'
      );

-- name: SetUserStatus :exec
UPDATE users SET status = $2, updated_at = now() WHERE id = $1;

-- name: SetUserPlanByID :exec
-- Admin plan change: quota follows the plan automatically (free=1TiB, premium=-1).
UPDATE users SET plan = $2,
    quota_bytes = (SELECT quota_bytes FROM plans WHERE plans.id = $2),
    updated_at = now()
WHERE users.id = $1;

-- name: AdminUserStats :one
SELECT
    (SELECT count(*) FROM files WHERE files.owner_id = $1 AND deleted_at IS NULL)::bigint AS file_count,
    (SELECT count(*) FROM shares WHERE shares.owner_id = $1 AND revoked_at IS NULL)::bigint AS share_count;

-- name: UsernameTaken :one
SELECT EXISTS(SELECT 1 FROM users WHERE username = $1) AS taken;
