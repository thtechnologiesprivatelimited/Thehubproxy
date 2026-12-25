package testsuites

// Developer request #11: one person, several roles.
//
// The claim being tested is narrow and easy to get wrong in both directions:
// effective permissions are the UNION of every role held, taking the highest
// level per module. A packer who also drives must be able to do both jobs from
// one login, an extra role must never take access away, and removing a role
// must take effect on the token already in the user's pocket rather than
// whenever it happens to expire.

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/auth"
	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// roleIDsByName reads the tenant's roles so a test can name one.
func (e *env) roleIDsByName(t *testing.T) map[string]string {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/roles", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /roles: %d %s", rec.Code, rec.Body.String())
	}
	out := map[string]string{}
	for _, r := range body["roles"].([]any) {
		m := r.(map[string]any)
		out[m["name"].(string)] = m["id"].(string)
	}
	return out
}

// makeUser creates a user with a primary role plus extras and returns their id
// and a freshly minted access token. Tokens are minted rather than obtained by
// logging in so the test never handles a password.
func (e *env) makeUser(t *testing.T, name, primaryRoleID string, extraRoleIDs []string) (string, string) {
	t.Helper()
	payload := map[string]any{
		"name":   name,
		"phone":  fmt.Sprintf("8%09d", time.Now().UnixNano()%1e9),
		"roleId": primaryRoleID,
	}
	if extraRoleIDs != nil {
		payload["roleIds"] = extraRoleIDs
	}
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/users", payload, "")
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("POST /users: %d %s", rec.Code, rec.Body.String())
	}
	userID := body["id"].(string)
	return userID, e.tokenFor(t, userID, primaryRoleID)
}

// tokenFor mints an access token at the user's CURRENT perm_v. Read from the
// database rather than assumed, because every role change bumps it and a token
// minted at a stale value is correctly rejected.
func (e *env) tokenFor(t *testing.T, userID, roleID string) string {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	var permV int
	if err := tx.QueryRow(ctx, `SELECT perm_v FROM users
		WHERE tenant_id = current_tenant() AND id = $1`, uuid.MustParse(userID)).Scan(&permV); err != nil {
		t.Fatal(err)
	}
	tok, err2 := auth.IssueAccessToken(jwtSecret, uuid.MustParse(userID), uuid.MustParse(roleID),
		e.tenantID, permV, time.Now())
	if err2 != nil {
		t.Fatal(err2)
	}
	return tok
}

// perms drives /me and returns the permission map the server resolved.
func (e *env) perms(t *testing.T, token string) map[string]any {
	t.Helper()
	e.tokens["__multirole"] = token
	defer delete(e.tokens, "__multirole")
	rec, body := e.call(t, "__multirole", http.MethodGet, "/me", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /me: %d %s", rec.Code, rec.Body.String())
	}
	return body["user"].(map[string]any)["permissions"].(map[string]any)
}

// statusAs drives one route with an explicit token and returns the status.
func (e *env) statusAs(t *testing.T, token, method, path string) int {
	t.Helper()
	e.tokens["__multirole"] = token
	defer delete(e.tokens, "__multirole")
	rec, _ := e.call(t, "__multirole", method, path, nil, "")
	return rec.Code
}

// TestMultiRoleUnionGrantsBothJobs is the headline case: the packer who also
// drives. GET /channels needs CHN (Driver has it, Packer does not) and GET
// /items needs ITM (Packer has it, Driver does not), so one login clearing both
// can only happen if the two roles were unioned.
func TestMultiRoleUnionGrantsBothJobs(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)

	// Controls first: each single role is denied the other's route. Without
	// these the union assertion could pass on a route everybody can reach.
	if code := e.statusAs(t, e.tokens[rbac.RolePacker], http.MethodGet, "/channels"); code != http.StatusForbidden {
		t.Fatalf("packer alone on GET /channels: want 403, got %d", code)
	}
	if code := e.statusAs(t, e.tokens[rbac.RoleDriver], http.MethodGet, "/items"); code != http.StatusForbidden {
		t.Fatalf("driver alone on GET /items: want 403, got %d", code)
	}

	_, token := e.makeUser(t, "Packs and Drives", roles[rbac.RolePacker], []string{roles[rbac.RoleDriver]})

	if code := e.statusAs(t, token, http.MethodGet, "/items"); code != http.StatusOK {
		t.Fatalf("packer+driver on GET /items (from the packer role): want 200, got %d", code)
	}
	if code := e.statusAs(t, token, http.MethodGet, "/channels"); code != http.StatusOK {
		t.Fatalf("packer+driver on GET /channels (from the driver role): want 200, got %d", code)
	}

	// And the resolved map itself is the union, not either role's map.
	got := e.perms(t, token)
	// Levels serialise as their names, not their ordinals.
	for module, want := range map[string]string{
		string(rbac.ITM): rbac.Read.String(),     // packer only
		string(rbac.PCK): rbac.WriteOwn.String(), // packer only
		string(rbac.CHN): rbac.Read.String(),     // driver only
		string(rbac.DSP): rbac.WriteOwn.String(), // driver only
		string(rbac.CRT): rbac.Write.String(),    // driver only
	} {
		if got[module] != want {
			t.Errorf("permissions[%s] = %v, want %v", module, got[module], want)
		}
	}
	// A module neither role has stays absent — the union is not a blanket.
	if lvl, ok := got[string(rbac.USR)]; ok && lvl != rbac.None.String() {
		t.Errorf("permissions[USR] = %v, want none", lvl)
	}
}

// TestSingleRoleUnaffected pins the no-op case: a user with one role resolves
// to exactly that role's permissions. This is the regression that matters most,
// because every existing user is this user.
func TestSingleRoleUnaffected(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	_, token := e.makeUser(t, "Just a Packer", roles[rbac.RolePacker], nil)

	got := e.perms(t, token)
	want := rbac.CoreRoles()[rbac.RolePacker]
	if len(got) != len(want) {
		t.Fatalf("single-role permissions have %d modules, want %d: %v", len(got), len(want), got)
	}
	for module, level := range want {
		if got[string(module)] != level.String() {
			t.Errorf("permissions[%s] = %v, want %v", module, got[string(module)], level)
		}
	}
	if code := e.statusAs(t, token, http.MethodGet, "/channels"); code != http.StatusForbidden {
		t.Errorf("single packer on GET /channels: want 403, got %d", code)
	}
}

// TestExtraRoleNeverDowngrades: a narrow second role must not pull a wide
// primary down. Taking the wrong side of the max — or letting the last role
// read win — would silently strip an Admin's write access the moment somebody
// gave them a read-only role for a side duty.
func TestExtraRoleNeverDowngrades(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/roles", map[string]any{
		"name":        "Catalogue Viewer",
		"permissions": map[string]any{string(rbac.ITM): rbac.Read.String()},
	}, "")
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("POST /roles: %d %s", rec.Code, rec.Body.String())
	}
	viewerID := body["id"].(string)

	_, token := e.makeUser(t, "Admin Who Also Views", roles[rbac.RoleAdmin], []string{viewerID})
	if got := e.perms(t, token)[string(rbac.ITM)]; got != rbac.Full.String() {
		t.Fatalf("admin+viewer ITM = %v, want %s — the narrow role downgraded the wide one",
			got, rbac.Full)
	}
}

// TestRoleRemovalRevokesLiveToken: taking a role away has to bite immediately.
// perm_v is bumped on the set change, which invalidates the access token the
// user is already holding; without that bump the removed role stays usable for
// the rest of the token's life.
func TestRoleRemovalRevokesLiveToken(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID, token := e.makeUser(t, "Briefly a Driver", roles[rbac.RolePacker], []string{roles[rbac.RoleDriver]})

	if code := e.statusAs(t, token, http.MethodGet, "/channels"); code != http.StatusOK {
		t.Fatalf("before removal, GET /channels: want 200, got %d", code)
	}

	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/users/"+userID,
		map[string]any{"roleIds": []string{}}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH /users: %d %s", rec.Code, rec.Body.String())
	}

	// The token in their pocket is dead, not merely narrowed.
	if code := e.statusAs(t, token, http.MethodGet, "/channels"); code != http.StatusUnauthorized {
		t.Fatalf("old token after role removal: want 401, got %d", code)
	}
	// And a fresh token has lost the driver's access but kept the packer's.
	fresh := e.tokenFor(t, userID, roles[rbac.RolePacker])
	if code := e.statusAs(t, fresh, http.MethodGet, "/channels"); code != http.StatusForbidden {
		t.Errorf("fresh token after role removal, GET /channels: want 403, got %d", code)
	}
	if code := e.statusAs(t, fresh, http.MethodGet, "/items"); code != http.StatusOK {
		t.Errorf("fresh token after role removal, GET /items: want 200, got %d", code)
	}
}

// TestPrimaryRoleAlwaysHeld: the primary role is what the token carries and
// what every screen labels the person with. It must survive a role-set edit
// that forgets to mention it, or the user list would show a role that grants
// nothing.
func TestPrimaryRoleAlwaysHeld(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID, _ := e.makeUser(t, "Set Without Primary", roles[rbac.RolePacker], nil)

	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/users/"+userID,
		map[string]any{"roleIds": []string{roles[rbac.RoleDriver]}}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH /users: %d %s", rec.Code, rec.Body.String())
	}

	_, list := e.call(t, rbac.RoleAdmin, http.MethodGet, "/users", nil, "")
	held := map[string]bool{}
	for _, u := range list["users"].([]any) {
		m := u.(map[string]any)
		if m["id"].(string) != userID {
			continue
		}
		for _, r := range m["roles"].([]any) {
			held[r.(map[string]any)["name"].(string)] = true
		}
	}
	if !held[rbac.RolePacker] {
		t.Errorf("primary role dropped from the set: %v", held)
	}
	if !held[rbac.RoleDriver] {
		t.Errorf("assigned role missing from the set: %v", held)
	}
}

// TestRoleDeleteBlockedBySecondaryHolder: the delete guard counted
// users.role_id, which stopped seeing holders the moment a role could be held
// as somebody's second. Deleting it would then hit the foreign key and surface
// as a 500 rather than the explanation the operator needs.
func TestRoleDeleteBlockedBySecondaryHolder(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/roles", map[string]any{
		"name":        "Weekend Cover",
		"permissions": map[string]any{string(rbac.ITM): rbac.Read.String()},
	}, "")
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("POST /roles: %d %s", rec.Code, rec.Body.String())
	}
	coverID := body["id"].(string)
	e.makeUser(t, "Covers Weekends", roles[rbac.RolePacker], []string{coverID})

	rec, del := e.call(t, rbac.RoleAdmin, http.MethodDelete, "/roles/"+coverID, nil, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("DELETE /roles held as a second role: want 409, got %d %s", rec.Code, rec.Body.String())
	}
	if msg, _ := del["error"].(string); msg == "" {
		t.Errorf("409 carried no explanation: %v", del)
	}
}
