-- Kernel schema: tenants, users/roles, refresh tokens, ledger engine,
-- idempotency keys, number series, audit log, job runs.
-- Conventions: every tenant-scoped table carries tenant_id, UNIQUE (tenant_id, id)
-- so all in-tenant FKs are composite, indexes lead with tenant_id, and RLS
-- filters on app.tenant_id (application scoping is the first layer; RLS is
-- defense in depth per SRS Section 13.1).

CREATE TABLE tenants (
    id          UUID PRIMARY KEY,
    name        TEXT NOT NULL,
    branding    JSONB NOT NULL DEFAULT '{}',
    config      JSONB NOT NULL DEFAULT '{}',
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE roles (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    name        TEXT NOT NULL,
    is_core     BOOLEAN NOT NULL DEFAULT FALSE,
    permissions JSONB NOT NULL DEFAULT '{}',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, name)
);

CREATE TABLE users (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    name        TEXT NOT NULL,
    phone       TEXT NOT NULL,
    password_hash TEXT,
    role_id     UUID NOT NULL,
    perm_v      INT NOT NULL DEFAULT 1,
    details     TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, phone),
    FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id)
);
-- Login happens before tenant scope exists, so phone lookup is global.
CREATE UNIQUE INDEX users_id_key ON users (id);

CREATE TABLE refresh_tokens (
    tenant_id    UUID NOT NULL,
    id           UUID NOT NULL,
    user_id      UUID NOT NULL,
    token_digest TEXT NOT NULL UNIQUE,
    expires_at   TIMESTAMPTZ NOT NULL,
    rotated_at   TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX refresh_tokens_user ON refresh_tokens (tenant_id, user_id);

-- ===== Ledger engine =====
-- One engine, one entries table; the richer domain tables (stock lots, khata
-- views, crate dashboards) are built by modules on top of these entries.

CREATE TABLE ledger_accounts (
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    kind            TEXT NOT NULL CHECK (kind IN ('stock_item', 'vendor_khata', 'crate_vendor', 'crate_store')),
    key             TEXT NOT NULL,
    cached_balance  NUMERIC(18,3) NOT NULL DEFAULT 0,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, kind, key)
);

CREATE TABLE ledger_entries (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    kind        TEXT NOT NULL,
    key         TEXT NOT NULL,
    delta       NUMERIC(18,3) NOT NULL,
    ref_type    TEXT NOT NULL,
    ref_id      TEXT NOT NULL,
    meta        JSONB NOT NULL DEFAULT '{}',
    created_by  UUID,
    ts          TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ledger_entries_account ON ledger_entries (tenant_id, kind, key, ts);
CREATE INDEX ledger_entries_ref ON ledger_entries (tenant_id, ref_type, ref_id);

-- Append-only: corrections are compensating reversal entries, never edits
-- (FR-STK-04, FR-GRD-08 semantics, generalized to all ledgers).
CREATE OR REPLACE FUNCTION forbid_ledger_mutation() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'ledger entries are append-only; post a compensating reversal instead';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_entries_append_only
    BEFORE UPDATE OR DELETE ON ledger_entries
    FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

-- ===== Idempotency (FR-NFR-06/07) =====

CREATE TABLE idempotency_keys (
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    key             UUID NOT NULL,
    endpoint        TEXT NOT NULL,
    request_hash    TEXT NOT NULL,
    state           TEXT NOT NULL DEFAULT 'in_flight' CHECK (state IN ('in_flight', 'completed')),
    response_status INT,
    response_body   BYTEA,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, key)
);

-- ===== Gap-free number series (FR-INV-02) =====

CREATE TABLE number_series (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    series_key  TEXT NOT NULL,
    prefix      TEXT NOT NULL DEFAULT '',
    next_number BIGINT NOT NULL DEFAULT 1,
    PRIMARY KEY (tenant_id, series_key)
);

-- ===== Audit log (FR-USR-06, retention per FR-NFR-11) =====

CREATE TABLE audit_log (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    user_id     UUID,
    action      TEXT NOT NULL,
    entity      TEXT NOT NULL,
    entity_id   TEXT NOT NULL,
    before      JSONB,
    after       JSONB,
    ts          TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
);
CREATE INDEX audit_log_entity ON audit_log (tenant_id, entity, entity_id, ts);
CREATE INDEX audit_log_ts ON audit_log (tenant_id, ts);

-- ===== Background job runs (progress reporting per FR-IND-02) =====

CREATE TABLE job_runs (
    tenant_id    UUID NOT NULL REFERENCES tenants(id),
    id           UUID NOT NULL,
    job_type     TEXT NOT NULL,
    state        TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'succeeded', 'failed')),
    progress_pct INT NOT NULL DEFAULT 0,
    summary      JSONB NOT NULL DEFAULT '{}',
    error        TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
);
CREATE INDEX job_runs_type ON job_runs (tenant_id, job_type, created_at);

-- ===== Row-level security =====
-- app.tenant_id is set per transaction by tenancy.Begin; platform operations
-- (tenant creation, maintenance) set app.platform_op instead.

CREATE OR REPLACE FUNCTION current_tenant() RETURNS uuid AS $$
    SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION is_platform_op() RETURNS boolean AS $$
    SELECT COALESCE(current_setting('app.platform_op', true), '') = 'true'
$$ LANGUAGE sql STABLE;

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'roles', 'users', 'refresh_tokens', 'ledger_accounts', 'ledger_entries',
        'idempotency_keys', 'number_series', 'audit_log', 'job_runs'
    ] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY %I_tenant_isolation ON %I USING (tenant_id = current_tenant() OR is_platform_op()) WITH CHECK (tenant_id = current_tenant() OR is_platform_op())',
            t, t);
    END LOOP;
END $$;

-- The tenants table itself is platform-level: a tenant may read its own row.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenants_self ON tenants
    USING (id = current_tenant() OR is_platform_op())
    WITH CHECK (is_platform_op());
