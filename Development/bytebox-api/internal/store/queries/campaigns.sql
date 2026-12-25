-- name: CreateCampaign :one
INSERT INTO notification_campaigns
    (title, body, image_url, link, kind, segment, target_user_ids, status, scheduled_at)
VALUES
    ($1, $2, $3, $4, $5, $6, sqlc.arg('target_user_ids')::uuid[], $7, $8)
RETURNING *;

-- name: GetCampaign :one
SELECT * FROM notification_campaigns WHERE id = $1;

-- name: ListCampaigns :many
SELECT * FROM notification_campaigns
WHERE (sqlc.narg('status')::text IS NULL OR status = sqlc.narg('status'))
  AND (
        sqlc.narg('q')::text IS NULL
        OR title ILIKE '%' || sqlc.narg('q') || '%'
        OR body  ILIKE '%' || sqlc.narg('q') || '%'
      )
ORDER BY created_at DESC
LIMIT sqlc.arg('lim') OFFSET sqlc.arg('off');

-- name: UpdateCampaign :one
-- Edit a draft in place (title/body/media/audience/schedule). Guard to drafts in
-- the handler so a sent campaign can't be mutated.
UPDATE notification_campaigns
SET title           = $2,
    body            = $3,
    image_url       = $4,
    link            = $5,
    kind            = $6,
    segment         = $7,
    target_user_ids = sqlc.arg('target_user_ids')::uuid[],
    status          = $8,
    scheduled_at    = $9,
    updated_at      = now()
WHERE id = $1
RETURNING *;

-- name: UpdateCampaignStatus :exec
UPDATE notification_campaigns
SET status = $2, updated_at = now()
WHERE id = $1;

-- name: SetCampaignResult :exec
UPDATE notification_campaigns
SET status     = $2,
    recipients = $3,
    sent_count = $4,
    failed_count = $5,
    sent_at    = now(),
    updated_at = now()
WHERE id = $1;

-- name: DeleteCampaign :exec
DELETE FROM notification_campaigns WHERE id = $1;
