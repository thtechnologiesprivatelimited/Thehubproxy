-- name: AddRelationship :exec
INSERT INTO relationships (user_id, peer_id, kind)
VALUES ($1, $2, $3)
ON CONFLICT DO NOTHING;

-- UpsertContactWithAlias adds a contact keeping the best-known saved name: a
-- fresh non-null alias wins, otherwise any existing alias is preserved.
-- name: UpsertContactWithAlias :exec
INSERT INTO relationships (user_id, peer_id, kind, alias)
VALUES (sqlc.arg('user_id'), sqlc.arg('peer_id'), 'contact', sqlc.narg('alias'))
ON CONFLICT (user_id, peer_id, kind)
DO UPDATE SET alias = COALESCE(EXCLUDED.alias, relationships.alias);

-- name: RemoveRelationship :exec
DELETE FROM relationships
WHERE user_id = $1 AND peer_id = $2 AND kind = $3;

-- ListRelationships returns a user's contacts or blocked users (by kind) with the
-- peer's minimal public profile.
-- name: ListRelationships :many
SELECT u.id, u.display_name, u.avatar_url, u.username, r.created_at, r.alias
FROM relationships r
JOIN users u ON u.id = r.peer_id
WHERE r.user_id = sqlc.arg('user_id') AND r.kind = sqlc.arg('kind')
ORDER BY COALESCE(r.alias, u.display_name) ASC;

-- ListContactRelations powers relation-gated name masking: everyone the caller
-- has as a contact, with their saved name.
-- name: ListContactRelations :many
SELECT peer_id, alias FROM relationships
WHERE user_id = $1 AND kind = 'contact';

-- MatchUsersByPhones resolves a batch of E.164 numbers (device contact sync) to
-- registered users. Honours "find me by phone number" privacy and skips blocks
-- in either direction.
-- name: MatchUsersByPhones :many
SELECT u.id, u.display_name, u.username, u.avatar_url, u.phone
FROM users u
LEFT JOIN user_privacy p ON p.user_id = u.id
WHERE u.status = 'active'
  AND u.id <> sqlc.arg('me')
  AND u.phone = ANY(sqlc.arg('phones')::text[])
  AND COALESCE(p.phone_findable, 'everyone') <> 'nobody'
  AND (
        COALESCE(p.phone_findable, 'everyone') <> 'contacts'
        OR EXISTS (SELECT 1 FROM relationships rc
                   WHERE rc.user_id = u.id AND rc.peer_id = sqlc.arg('me') AND rc.kind = 'contact')
      )
  AND NOT EXISTS (
        SELECT 1 FROM relationships r
        WHERE r.kind = 'blocked'
          AND ((r.user_id = sqlc.arg('me') AND r.peer_id = u.id)
            OR (r.user_id = u.id AND r.peer_id = sqlc.arg('me')))
      );

-- IsBlockedBetween reports whether EITHER user has blocked the other — used to
-- sever chat in both directions (a block stops messaging both ways).
-- name: IsBlockedBetween :one
SELECT EXISTS (
    SELECT 1 FROM relationships
    WHERE kind = 'blocked'
      AND ((user_id = sqlc.arg('a') AND peer_id = sqlc.arg('b'))
        OR (user_id = sqlc.arg('b') AND peer_id = sqlc.arg('a')))
) AS blocked;
