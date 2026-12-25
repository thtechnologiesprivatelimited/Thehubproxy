-- B6: the light CRM layer (M18) — contacts, notes, and follow-up reminders
-- attached to channels, stores, or vendors (the owner's new-scope request).

CREATE TABLE crm_contacts (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('channel', 'store', 'vendor')),
    entity_id   UUID NOT NULL,
    name        TEXT NOT NULL,
    role_title  TEXT NOT NULL DEFAULT '',
    phone       TEXT NOT NULL DEFAULT '',
    email       TEXT NOT NULL DEFAULT '',
    notes       TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
);
CREATE INDEX crm_contacts_entity ON crm_contacts (tenant_id, entity_type, entity_id);

CREATE TABLE crm_notes (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('channel', 'store', 'vendor', 'contact')),
    entity_id   UUID NOT NULL,
    body        TEXT NOT NULL,
    author_id   UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
);
CREATE INDEX crm_notes_entity ON crm_notes (tenant_id, entity_type, entity_id, created_at);

CREATE TABLE crm_reminders (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('channel', 'store', 'vendor', 'contact')),
    entity_id   UUID NOT NULL,
    title       TEXT NOT NULL,
    due_at      TIMESTAMPTZ NOT NULL,
    assignee_id UUID,
    status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
);
CREATE INDEX crm_reminders_due ON crm_reminders (tenant_id, status, due_at);

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['crm_contacts', 'crm_notes', 'crm_reminders'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY %I_tenant_isolation ON %I USING (tenant_id = current_tenant() OR is_platform_op()) WITH CHECK (tenant_id = current_tenant() OR is_platform_op())',
            t, t);
    END LOOP;
END $$;

DO $$ BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'fnv_app_test') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fnv_app_test;
    END IF;
END $$;
