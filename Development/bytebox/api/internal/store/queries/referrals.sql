-- name: CreateReferral :execrows
-- Records a redemption. The UNIQUE(invitee_id) guard makes this idempotent: a
-- second attempt affects 0 rows, so callers only reward when this returns 1.
INSERT INTO referrals (inviter_id, invitee_id, reward_bytes)
VALUES ($1, $2, $3)
ON CONFLICT (invitee_id) DO NOTHING;

-- name: ReferralStats :one
SELECT
    count(*)::bigint                       AS invited,
    COALESCE(sum(reward_bytes), 0)::bigint AS earned_bytes
FROM referrals
WHERE inviter_id = $1;
