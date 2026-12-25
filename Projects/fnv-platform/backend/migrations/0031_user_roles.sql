-- Developer request #11: a person can hold more than one role.
--
-- The team is small and one person packs in the morning and drives in the
-- afternoon. users.role_id forced a choice, so the workaround was a second
-- login — which breaks the audit trail (two identities for one person) and the
-- own-scoping that decides which work orders a packer sees.
--
-- user_roles is the source of truth for what a person may do; effective
-- permissions are the union across their roles, taking the highest level per
-- module. users.role_id stays as the PRIMARY role: it is what the token's role
-- claim carries, what perm_v invalidation keys on, and what every screen shows
-- as "their" role. Keeping it avoids rewriting the token model to add a
-- capability nobody asked for.
CREATE TABLE user_roles (
    tenant_id  UUID NOT NULL REFERENCES tenants(id),
    user_id    UUID NOT NULL,
    role_id    UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id, role_id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id)
);

CREATE INDEX user_roles_role ON user_roles (tenant_id, role_id);

ALTER TABLE user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY user_roles_tenant_isolation ON user_roles
    USING (tenant_id = current_tenant() OR is_platform_op())
    WITH CHECK (tenant_id = current_tenant() OR is_platform_op());

-- Every existing user keeps exactly the role they have, so nobody's access
-- changes on deploy. The primary role is always also a member.
INSERT INTO user_roles (tenant_id, user_id, role_id)
SELECT tenant_id, id, role_id FROM users
ON CONFLICT DO NOTHING;

COMMENT ON TABLE user_roles IS
    'Every role a user holds (request #11). Effective permissions are the '
    'union, highest level per module. users.role_id is the primary role and is '
    'always one of these rows.';
