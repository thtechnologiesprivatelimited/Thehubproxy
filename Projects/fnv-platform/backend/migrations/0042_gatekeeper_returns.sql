-- The gatekeeper checks goods back IN as well as out.
--
-- When a van comes back with stock a store rejected, somebody has to look at it
-- and say how much is still good and how much is waste. The endpoint for that
-- (/rtv-lines/{id}/reinspect) has existed and been tested since B13 — with no
-- screen calling it and nobody holding the permission, so in practice returned
-- goods were never re-checked at all.
--
-- The gate is the right place: it is where the van arrives, and the person there
-- already checks deliveries in. RTV:Write is what that takes.
--
-- Applied to every existing tenant, not only new ones — CoreRoles() in the Go
-- code seeds new tenants, and without this back-fill the role stays as it was
-- for everybody already running.
UPDATE roles
SET permissions = jsonb_set(permissions, '{RTV}', '"write"')
WHERE is_core AND name = 'Gatekeeper'
  AND COALESCE(permissions ->> 'RTV', '') <> 'write';
