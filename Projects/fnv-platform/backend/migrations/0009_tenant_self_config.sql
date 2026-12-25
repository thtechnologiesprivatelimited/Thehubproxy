-- M17 (FR-TEN-02/04): a tenant edits its own branding and config through the
-- ten module. The original tenants_self policy allowed reads but pinned WRITE
-- to platform ops only; that blocks self-service branding/config updates.
--
-- We widen the policy so a tenant may UPDATE its own row, and add a guard
-- trigger that keeps the platform-owned columns (id, name, status) immutable
-- for anyone but a platform op. Net effect: a tenant-scoped caller can change
-- branding/config on its own row and nothing else; platform ops are unchanged.

DROP POLICY IF EXISTS tenants_self ON tenants;
CREATE POLICY tenants_self ON tenants
    USING (id = current_tenant() OR is_platform_op())
    WITH CHECK (id = current_tenant() OR is_platform_op());

CREATE OR REPLACE FUNCTION tenants_guard_platform_cols() RETURNS trigger AS $$
BEGIN
    IF is_platform_op() THEN
        RETURN NEW;
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.name IS DISTINCT FROM OLD.name
       OR NEW.status IS DISTINCT FROM OLD.status THEN
        RAISE EXCEPTION 'tenant id, name, and status are platform-managed and cannot be changed by a tenant';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS tenants_platform_cols_locked ON tenants;
CREATE TRIGGER tenants_platform_cols_locked
    BEFORE UPDATE ON tenants
    FOR EACH ROW EXECUTE FUNCTION tenants_guard_platform_cols();
