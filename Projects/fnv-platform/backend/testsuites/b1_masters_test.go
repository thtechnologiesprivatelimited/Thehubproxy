// B1 integration suite: full-stack HTTP tests (auth middleware -> RBAC ->
// idempotency -> module handlers -> ledger) against a real database. Skips
// without TEST_DATABASE_URL; runs in CI.
package testsuites

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/anl"
	"github.com/netsphere/fnv-platform/backend/internal/modules/bar"
	"github.com/netsphere/fnv-platform/backend/internal/modules/chn"
	"github.com/netsphere/fnv-platform/backend/internal/modules/crm"
	"github.com/netsphere/fnv-platform/backend/internal/modules/crt"
	"github.com/netsphere/fnv-platform/backend/internal/modules/dsp"
	"github.com/netsphere/fnv-platform/backend/internal/modules/grd"
	"github.com/netsphere/fnv-platform/backend/internal/modules/ind"
	"github.com/netsphere/fnv-platform/backend/internal/modules/inv"
	"github.com/netsphere/fnv-platform/backend/internal/modules/itm"
	"github.com/netsphere/fnv-platform/backend/internal/modules/media"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pck"
	"github.com/netsphere/fnv-platform/backend/internal/modules/prc"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pur"
	"github.com/netsphere/fnv-platform/backend/internal/modules/rtv"
	"github.com/netsphere/fnv-platform/backend/internal/modules/seg"
	"github.com/netsphere/fnv-platform/backend/internal/modules/stk"
	"github.com/netsphere/fnv-platform/backend/internal/modules/ten"
	"github.com/netsphere/fnv-platform/backend/internal/modules/usr"
	"github.com/netsphere/fnv-platform/backend/internal/modules/vnd"
	"github.com/netsphere/fnv-platform/backend/internal/platform/auth"
	"github.com/netsphere/fnv-platform/backend/internal/platform/idem"
	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/storage"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

var jwtSecret = []byte("test-secret-test-secret-test-secret!")

type env struct {
	handler  http.Handler
	tenantID uuid.UUID
	tokens   map[string]string // role name -> bearer token
	manifest []httpapi.Route   // every declared route, consumed by the permission sweep
}

func newEnv(t *testing.T) *env {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := context.Background()

	tenantID := seedTenant(t, ctx, pool)

	reg := httpapi.NewRegistrar(
		httpapi.AuthMiddleware(jwtSecret, pool),
		idem.Middleware(pool),
	)
	httpapi.RegisterAuthRoutes(reg, pool, jwtSecret)
	deps := modules.Deps{Pool: pool}
	chn.Register(reg, deps)
	itm.Register(reg, deps)
	vnd.Register(reg, deps)
	ind.Register(reg, deps)
	pur.Register(reg, deps)
	mediaStore, err := storage.NewFS(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	stk.Register(reg, deps, mediaStore)
	grd.Register(reg, deps)
	prc.Register(reg, deps)
	crt.Register(reg, deps)
	pck.Register(reg, deps)
	seg.Register(reg, deps)
	bar.Register(reg, deps)
	dsp.Register(reg, deps)
	rtv.Register(reg, deps)
	inv.Register(reg, deps)
	usr.Register(reg, deps)
	ten.Register(reg, deps)
	anl.Register(reg, deps)
	crm.Register(reg, deps)
	media.Register(reg, deps, mediaStore, dsp.DispatchOwner(deps, "dispatchID"))

	return &env{
		handler:  reg.Handler(),
		tenantID: tenantID,
		tokens:   seedUsers(t, ctx, pool, tenantID),
		manifest: reg.Manifest(),
	}
}

func seedTenant(t *testing.T, ctx context.Context, pool *pgxpool.Pool) uuid.UUID {
	t.Helper()
	tenantID := uuid.New()
	tx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx,
		`INSERT INTO tenants (id, name) VALUES ($1, 'suite-tenant')`, tenantID); err != nil {
		t.Fatal(err)
	}
	if err := chn.Seed(ctx, tx, tenantID); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	return tenantID
}

func seedUsers(t *testing.T, ctx context.Context, pool *pgxpool.Pool, tenantID uuid.UUID) map[string]string {
	t.Helper()
	tx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)

	tokens := map[string]string{}
	i := 0
	for roleName, perms := range rbac.CoreRoles() {
		roleID, userID := uuid.New(), uuid.New()
		permsJSON, _ := json.Marshal(perms)
		if _, err := tx.Exec(ctx, `
			INSERT INTO roles (tenant_id, id, name, is_core, permissions)
			VALUES ($1, $2, $3, TRUE, $4)`, tenantID, roleID, roleName, permsJSON); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO users (tenant_id, id, name, phone, role_id)
			VALUES ($1, $2, $3, $4, $5)`,
			tenantID, userID, roleName+" User", fmt.Sprintf("9%s%04d", tenantID.String()[:4], i), roleID); err != nil {
			t.Fatal(err)
		}
		token, err := auth.IssueAccessToken(jwtSecret, userID, roleID, tenantID, 1, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		tokens[roleName] = token
		i++
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	return tokens
}

// call makes an authenticated request; mutating requests get a fresh
// idempotency key unless one is supplied.
func (e *env) call(t *testing.T, role, method, path string, body any, idemKey string) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, "/api/v1"+path, reader)
	req.Header.Set("Authorization", "Bearer "+e.tokens[role])
	if method != http.MethodGet && idemKey == "" {
		idemKey = uuid.NewString()
	}
	if idemKey != "" {
		req.Header.Set(idem.Header, idemKey)
	}
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)

	var parsed map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	return rec, parsed
}

func TestChannelsPreconfigured(t *testing.T) {
	e := newEnv(t)
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/channels", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /channels: %d %s", rec.Code, rec.Body.String())
	}
	channels := body["channels"].([]any)
	if len(channels) != 4 {
		t.Fatalf("want 4 preconfigured channels, got %d", len(channels))
	}
	names := map[string]bool{}
	for _, c := range channels {
		names[c.(map[string]any)["name"].(string)] = true
	}
	for _, want := range []string{"Blinkit", "Flipkart", "Zepto", "Swiggy Instamart"} {
		if !names[want] {
			t.Fatalf("missing channel %s in %v", want, names)
		}
	}
}

func TestKhataFlowOverHTTP(t *testing.T) {
	e := newEnv(t)

	// Create vendor with opening balance 5000 (TC-VND-01/05 shape).
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors", map[string]any{
		"name": "Ramesh Traders", "type": "mandi", "phone": "9000000001", "openingBalance": "5000",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("vendor create: %d %s", rec.Code, rec.Body.String())
	}
	vendorID := body["id"].(string)

	// Payment 2000 (UPI) and adjustment debit 500 with reason.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+vendorID+"/payments",
		map[string]any{"amount": "2000", "mode": "upi", "reference": "UTR123"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("payment: %d %s", rec.Code, rec.Body.String())
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+vendorID+"/adjustments",
		map[string]any{"direction": "debit", "amount": "500", "reason": "rate correction"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("adjustment: %d %s", rec.Code, rec.Body.String())
	}
	// Adjustment without a reason must be rejected (FR-VND-07).
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+vendorID+"/adjustments",
		map[string]any{"direction": "debit", "amount": "100", "reason": "  "}, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("reasonless adjustment accepted: %d", rec.Code)
	}

	// Khata book: balance = 5000 - 2000 - 500 = 2500 exactly (FR-VND-05).
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("khata: %d %s", rec.Code, rec.Body.String())
	}
	if bal := body["balance"].(string); bal != "2500" {
		t.Fatalf("balance = %s, want 2500", bal)
	}
	entries := body["entries"].([]any)
	if len(entries) != 3 {
		t.Fatalf("want 3 khata entries, got %d", len(entries))
	}
	last := entries[2].(map[string]any)
	if last["runningBalance"].(string) != "2500" {
		t.Fatalf("running balance on last row = %v", last["runningBalance"])
	}

	// Outstanding dashboard lists the vendor.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/khata/outstanding", nil, "")
	if rec.Code != http.StatusOK || len(body["outstanding"].([]any)) != 1 {
		t.Fatalf("outstanding: %d %s", rec.Code, rec.Body.String())
	}

	// Vendor with history cannot be deleted (FR-VND-10).
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodDelete, "/vendors/"+vendorID, nil, ""); rec.Code != http.StatusConflict {
		t.Fatalf("delete with history: %d, want 409", rec.Code)
	}
}

func TestPermissionEnforcementOverHTTP(t *testing.T) {
	e := newEnv(t)

	// Packer must not reach khata even via GET (SRS 4.2: VND none).
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodGet, "/vendors", nil, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("packer GET /vendors: %d, want 403", rec.Code)
	}
	// Driver must not reach items (ITM none for Driver).
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodGet, "/items", nil, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("driver GET /items: %d, want 403", rec.Code)
	}
	// Supervisor reads vendors (R) but cannot create (needs W).
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/vendors", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("supervisor GET /vendors: %d, want 200", rec.Code)
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/vendors",
		map[string]any{"name": "X", "type": "mandi"}, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("supervisor POST /vendors: %d, want 403", rec.Code)
	}
	// No token at all: 401.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/vendors", nil)
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous: %d, want 401", rec.Code)
	}
}

func TestItemAliasesAndChannelLinkConflict(t *testing.T) {
	e := newEnv(t)

	// Item with comma-separated aliases (TC-ITM-02).
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "APL-01", "nameEn": "Apple", "nameHi": "seb",
		"aliases": "A100, A-100X, LEGACY7", "crateKg": "20",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("item create: %d %s", rec.Code, rec.Body.String())
	}
	itemX := body["id"].(string)

	// Alias search finds the item.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?q=legacy7", nil, "")
	if rec.Code != http.StatusOK || len(body["items"].([]any)) != 1 {
		t.Fatalf("alias search: %d %s", rec.Code, rec.Body.String())
	}

	// Duplicate product code rejected (TC-ITM-01).
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "APL-01", "nameEn": "Apple Again",
	}, ""); rec.Code != http.StatusConflict {
		t.Fatalf("duplicate product code: %d, want 409", rec.Code)
	}

	// Channel link conflict names the conflicting item (FR-ITM-08, TC-ITM-07).
	_, chBody := e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels", nil, "")
	var blinkitID string
	for _, c := range chBody["channels"].([]any) {
		if c.(map[string]any)["code"].(string) == "BLINKIT" {
			blinkitID = c.(map[string]any)["id"].(string)
		}
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemX+"/channel-links",
		map[string]any{"channelId": blinkitID, "channelCode": "B123"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("first link: %d", rec.Code)
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "APL-02", "nameEn": "Apple Premium",
	}, "")
	itemY := body["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemY+"/channel-links",
		map[string]any{"channelId": blinkitID, "channelCode": "B123"}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("conflicting link: %d, want 409", rec.Code)
	}
	if msg := body["error"].(string); !strings.Contains(msg, "Apple") || !strings.Contains(msg, "APL-01") {
		t.Fatalf("conflict error must name the conflicting item: %q", msg)
	}
}

func TestIdempotentVendorCreate(t *testing.T) {
	e := newEnv(t)
	key := uuid.NewString()
	payload := map[string]any{"name": "Idem Farms", "type": "farm", "phone": "9000000077"}

	rec1, body1 := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors", payload, key)
	rec2, body2 := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors", payload, key)
	if rec1.Code != http.StatusCreated || rec2.Code != http.StatusCreated {
		t.Fatalf("codes: %d %d", rec1.Code, rec2.Code)
	}
	if body1["id"] != body2["id"] {
		t.Fatalf("replay created a second vendor: %v vs %v", body1["id"], body2["id"])
	}
	rec3, body3 := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors", nil, "")
	if rec3.Code != http.StatusOK {
		t.Fatal(rec3.Code)
	}
	count := 0
	for _, v := range body3["vendors"].([]any) {
		if v.(map[string]any)["name"] == "Idem Farms" {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("vendor exists %d times, want 1", count)
	}
}
