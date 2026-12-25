package testsuites

// M16 USR (test plan §4.16). The headline is TC-USR-04: the automated
// permission sweep that drives every registered route as each of the four core
// roles and asserts the live 403/allow outcome matches the SRS §4.2 matrix —
// server-side, regardless of what the client UI hides. TestAuditLogCovers*
// closes TC-USR-06 (all mutating actions, including RTV edits, land in the
// Admin-only audit log), and TestUserAndRoleMasterEvidence closes the employee
// master + immutable-core-role evidence (TC-USR-01/02) and the deactivation
// picker behaviour (TC-USR-05).

import (
	"fmt"
	"net/http"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestPermissionSweep is the FR-USR-04 / FR-NFR-08 automated permission sweep.
// For every non-public route in the manifest and each core role it compares the
// server's actual 403/non-403 to rbac.Check against the same §4.2 table the
// middleware enforces, so the test and the server share one source of truth.
//
// Swept resource IDs are random UUIDs the caller never owns, so a WriteOwn role
// is evaluated as a non-owner — exactly what the middleware's ownership check
// resolves to for these requests (own-scoped write on someone else's record is
// correctly denied). "Allowed" only asserts the request clears RBAC; the
// handler's own validation/404 on the synthetic body is not an auth concern.
func TestPermissionSweep(t *testing.T) {
	e := newEnv(t)

	// Derived from CoreRoles, not listed by hand. A hardcoded list silently
	// stops covering any role added later: Gatekeeper (migration 0037) was
	// seeded, given a token, and swept by nothing — the suite went green
	// without ever driving a single route as it.
	core := rbac.CoreRoles()
	roles := make([]string, 0, len(core))
	for name := range core {
		roles = append(roles, name)
	}
	sort.Strings(roles)

	combos := 0
	for _, rt := range e.manifest {
		if rt.Public {
			continue // login/refresh/health run without auth or a module
		}
		path := substituteParams(rt.Pattern)
		var body any
		if rt.Method != http.MethodGet {
			body = map[string]any{}
		}
		for _, role := range roles {
			have := core[role].Level(rt.Module)
			want := rbac.Check(have, rt.Need, false)

			code := 0
			func() {
				defer func() {
					if p := recover(); p != nil {
						t.Errorf("panic on %s %s as %s: %v", rt.Method, rt.Pattern, role, p)
						code = -1
					}
				}()
				rec, _ := e.call(t, role, rt.Method, path, body, "")
				code = rec.Code
			}()
			if code == -1 {
				continue
			}
			forbidden := code == http.StatusForbidden

			switch {
			case want.Allowed && forbidden:
				t.Errorf("%s %s as %s: got 403 but §4.2 allows (%s=%s, need=%s)",
					rt.Method, rt.Pattern, role, rt.Module, have, rt.Need)
			case !want.Allowed && !forbidden:
				t.Errorf("%s %s as %s: got %d but §4.2 forbids (%s=%s, need=%s) — a forbidden combination must 403 even when the UI hides the function",
					rt.Method, rt.Pattern, role, code, rt.Module, have, rt.Need)
			}
			combos++
		}
	}
	if combos == 0 {
		t.Fatal("sweep exercised no route/role combinations")
	}
	t.Logf("permission sweep: %d route×role combinations across %d routes match the §4.2 matrix", combos, len(e.manifest))
}

// substituteParams replaces every chi {param} segment with a random UUID so the
// path routes to the handler; the value is immaterial because RBAC runs before
// any of it is read.
func substituteParams(pattern string) string {
	segs := strings.Split(pattern, "/")
	for i, s := range segs {
		if strings.HasPrefix(s, "{") && strings.HasSuffix(s, "}") {
			segs[i] = uuid.NewString()
		}
	}
	return strings.Join(segs, "/")
}

// TestAuditLogCoversRTVEditAndIsAdminOnly closes TC-USR-06: a store receiving
// (the "RTV edit") is now written to the audit log alongside the day's other
// mutating actions, every entry carries an actor and timestamp, and the log is
// readable by Admin only.
func TestAuditLogCoversRTVEditAndIsAdminOnly(t *testing.T) {
	e := newEnv(t)
	day := "2026-10-06"
	dispatchID, tripLineID, storeID, _ := e.confirmedDispatch(t, day)

	// Record the store's receiving: 58 accepted + 2 not-sent of the 60
	// dispatched. This path previously created rtv rows without an audit entry.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/receivings",
		map[string]any{
			"storeId": storeID, "acknowledgmentRef": "ACK-1",
			"lines": []map[string]any{{"dispatchLineId": tripLineID, "acceptedQty": "58", "notSentReasonCode": "other", "notSentQty": "2"}},
		}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("receiving: %d %s", rec.Code, rec.Body.String())
	}

	// Admin reads the audit log; it must carry the import, the dispatch
	// confirmation, and the newly audited receiving, each with actor + timestamp.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/audit-log", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("audit-log: %d %s", rec.Code, rec.Body.String())
	}
	actions := map[string]bool{}
	for _, raw := range body["entries"].([]any) {
		en := raw.(map[string]any)
		actions[en["action"].(string)] = true
		if ts, _ := en["ts"].(string); ts == "" {
			t.Errorf("audit entry %v has no timestamp", en["action"])
		}
		if en["userName"] == nil {
			t.Errorf("audit entry %v has no actor", en["action"])
		}
	}
	for _, wantAction := range []string{"indent.imported", "dispatch.confirmed", "rtv.receiving_recorded"} {
		if !actions[wantAction] {
			t.Errorf("audit log missing %q; recorded actions = %v", wantAction, actions)
		}
	}

	// FR-USR-06: the audit log is Admin-only (USR=Full). Supervisor is refused.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/audit-log", nil, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("supervisor read audit log: %d, want 403", rec.Code)
	}
}

// TestUserAndRoleMasterEvidence closes the employee-master and core-role
// evidence: the four §4.2 roles are seeded immutable (TC-USR-02), phone is a
// unique per-tenant login id and a user's role can be edited (TC-USR-01), and a
// deactivated packer drops out of the assignment picker while their record
// survives (TC-USR-05).
func TestUserAndRoleMasterEvidence(t *testing.T) {
	e := newEnv(t)

	// TC-USR-02: exactly the four core roles, each is_core, with the §4.2 set.
	_, rolesBody := e.call(t, rbac.RoleAdmin, http.MethodGet, "/roles", nil, "")
	byName := map[string]map[string]any{}
	for _, raw := range rolesBody["roles"].([]any) {
		r := raw.(map[string]any)
		byName[r["name"].(string)] = r
	}
	if want := len(rbac.CoreRoles()); len(byName) != want {
		t.Fatalf("want %d core roles, got %d", want, len(byName))
	}
	for name, wantPerms := range rbac.CoreRoles() {
		got, ok := byName[name]
		if !ok {
			t.Fatalf("core role %q missing", name)
		}
		if got["isCore"] != true {
			t.Errorf("core role %q not marked isCore", name)
		}
		perms := got["permissions"].(map[string]any)
		for module, level := range wantPerms {
			if perms[module] != level.String() {
				t.Errorf("role %q module %s: seeded %v, want §4.2 %s", name, module, perms[module], level)
			}
		}
	}
	packerRoleID := byName[rbac.RolePacker]["id"].(string)
	supRoleID := byName[rbac.RoleSupervisor]["id"].(string)

	// TC-USR-01: create an employee as Packer; phone is unique per tenant; then
	// edit the role to Supervisor.
	_, made := e.call(t, rbac.RoleAdmin, http.MethodPost, "/users", map[string]any{
		"name": "Ravi Kumar", "phone": "9700000055", "roleId": packerRoleID, "password": "ravi@123",
	}, "")
	newUserID := made["id"].(string)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/users", map[string]any{
		"name": "Dup Phone", "phone": "9700000055", "roleId": packerRoleID,
	}, ""); rec.Code != http.StatusConflict {
		t.Fatalf("duplicate phone accepted: %d, want 409", rec.Code)
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/users/"+newUserID,
		map[string]any{"roleId": supRoleID}, ""); rec.Code != http.StatusOK {
		t.Fatalf("role edit: %d", rec.Code)
	}
	_, usersBody := e.call(t, rbac.RoleAdmin, http.MethodGet, "/users", nil, "")
	edited := false
	for _, raw := range usersBody["users"].([]any) {
		if u := raw.(map[string]any); u["id"] == newUserID {
			if u["roleName"] != rbac.RoleSupervisor {
				t.Errorf("role after edit = %v, want Supervisor", u["roleName"])
			}
			edited = true
		}
	}
	if !edited {
		t.Fatal("edited user not found in the master list")
	}

	// TC-USR-05: a deactivated packer disappears from the picker while their
	// record persists (soft delete).
	_, pickBefore := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/packing/workers", nil, "")
	var packerID string
	for _, raw := range pickBefore["workers"].([]any) {
		if wk := raw.(map[string]any); wk["role"] == rbac.RolePacker {
			packerID = wk["id"].(string)
		}
	}
	if packerID == "" {
		t.Fatal("no packer in the assignment picker to deactivate")
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/users/"+packerID,
		map[string]any{"status": "deactivated"}, ""); rec.Code != http.StatusOK {
		t.Fatal("deactivate failed")
	}
	_, pickAfter := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/packing/workers", nil, "")
	if workersContain(pickAfter, packerID) {
		t.Error("deactivated packer still appears in the assignment picker")
	}
	_, usersAfter := e.call(t, rbac.RoleAdmin, http.MethodGet, "/users", nil, "")
	survives := false
	for _, raw := range usersAfter["users"].([]any) {
		if u := raw.(map[string]any); u["id"] == packerID && u["status"] == "deactivated" {
			survives = true
		}
	}
	if !survives {
		t.Error("deactivated packer vanished from the user master (should soft-delete, records intact)")
	}
}

func workersContain(body map[string]any, id string) bool {
	ws, ok := body["workers"].([]any)
	if !ok {
		return false
	}
	for _, raw := range ws {
		if raw.(map[string]any)["id"] == id {
			return true
		}
	}
	return false
}

// The preview tenant's only Admin deactivated its own account on 2026-08-09 and
// locked itself out. Deactivation revokes the user's refresh tokens and bumps
// perm_v, so the session ends at once and the login that would undo it is the
// login the change just blocked — with one Admin on a tenant there is no route
// back through the product at all. It took direct database access to restore.
//
// Both halves are asserted together, because a guard that simply switched
// deactivation off would satisfy the first assertion on its own.
func TestCannotDeactivateTheAccountYouAreSignedInAs(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)

	selfID, selfToken := e.makeUser(t, "Self Deactivator", roles[rbac.RoleAdmin], nil)

	// The account tries to switch ITSELF off.
	rec := e.callWithToken(t, selfToken, http.MethodPatch, "/users/"+selfID,
		map[string]any{"status": "deactivated"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("self-deactivation was allowed: %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "signed in as") {
		t.Errorf("refusal does not say why: %s", rec.Body.String())
	}

	// The refusal must actually have prevented the write, not merely reported
	// an error after it: the account is still usable.
	if rec := e.callWithToken(t, selfToken, http.MethodGet, "/me", nil); rec.Code != http.StatusOK {
		t.Fatalf("the refused request deactivated the account anyway: /me = %d", rec.Code)
	}

	// ...and deactivating SOMEONE ELSE still works. Without this the guard
	// could be a blanket "no deactivation" and the test above would still pass.
	otherID, otherToken := e.makeUser(t, "Ordinary Leaver", roles[rbac.RolePacker], nil)
	rec = e.callWithToken(t, selfToken, http.MethodPatch, "/users/"+otherID,
		map[string]any{"status": "deactivated"})
	if rec.Code != http.StatusOK {
		t.Fatalf("an admin could not deactivate another user: %d %s", rec.Code, rec.Body.String())
	}
	if rec := e.callWithToken(t, otherToken, http.MethodGet, "/me", nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("the deactivated user's token still works: %d", rec.Code)
	}
}

// The backstop: a tenant must never be left without an active Admin.
//
// Driven through the ROLE SET, not the status field. Replacing your own roles
// is not a deactivation, so the self-deactivation guard never fires — yet it
// strands the tenant identically, and it is one click away on the same screen.
// That is why the invariant is asserted as a post-condition rather than by
// predicting which field was edited.
//
// Note what is NOT a lockout: changing only the PRIMARY role leaves the old one
// behind as an extra (setUserRoles keeps existing extras when roleIds is
// absent), so the user stays an Admin. Asserting that here too, because a guard
// that refused it would be wrong, and my first draft of this test assumed it
// was a lockout and failed against correct code.
func TestCannotStrandTenantWithoutAnActiveAdmin(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)

	adminID, adminToken := e.makeUser(t, "Only Admin", roles[rbac.RoleAdmin], nil)

	// Park every OTHER active Admin so the one above is genuinely the last.
	for _, id := range e.activeAdminIDsExcept(t, adminID) {
		rec := e.callWithToken(t, adminToken, http.MethodPatch, "/users/"+id,
			map[string]any{"status": "deactivated"})
		if rec.Code != http.StatusOK {
			t.Fatalf("could not park admin %s: %d %s", id, rec.Code, rec.Body.String())
		}
	}

	// The real lockout FIRST, while the caller's token is still fresh. A
	// refused call is rolled back, so it does not bump perm_v and the token
	// survives it.
	//
	// BOTH fields, because the role set always includes the primary role
	// (setUserRoles) — roleIds alone cannot drop Admin, and roleId alone keeps
	// it as an extra. Only moving both at once actually removes it, which is
	// precisely what the edit form posts when someone changes a role.
	rec := e.callWithToken(t, adminToken, http.MethodPatch, "/users/"+adminID,
		map[string]any{
			"roleId":  roles[rbac.RolePacker],
			"roleIds": []string{roles[rbac.RolePacker]},
		})
	if rec.Code != http.StatusConflict {
		t.Fatalf("the last Admin dropped Admin from their role set: %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "last active administrator") {
		t.Errorf("refusal does not name the reason: %s", rec.Body.String())
	}

	// The refusal must have rolled the write back, not merely reported after
	// the fact: the account is still an administrator and can still act.
	if rec := e.callWithToken(t, adminToken, http.MethodGet, "/users", nil); rec.Code != http.StatusOK {
		t.Fatalf("the last Admin lost their access anyway: /users = %d", rec.Code)
	}

	// Moving the primary role alone keeps Admin as an extra — still an Admin,
	// so this is allowed and must stay allowed.
	rec = e.callWithToken(t, adminToken, http.MethodPatch, "/users/"+adminID,
		map[string]any{"roleId": roles[rbac.RolePacker]})
	if rec.Code != http.StatusOK {
		t.Fatalf("changing the primary role was refused, but Admin is retained: %d %s", rec.Code, rec.Body.String())
	}
	// That change was permission-sensitive, so it bumped perm_v and correctly
	// invalidated the token it was made with. Mint a fresh one; permissions
	// resolve to the UNION of the user's roles, so Admin still applies.
	adminToken = e.tokenFor(t, adminID, roles[rbac.RolePacker])

	// ...and the guard is not a blanket ban. With a SECOND Admin in place the
	// very same edit is allowed. Created with adminToken, because the suite's
	// seeded Admin was parked above and its token is correctly dead.
	rec = e.callWithToken(t, adminToken, http.MethodPost, "/users",
		map[string]any{
			"name":   "Second Admin",
			"phone":  fmt.Sprintf("8%09d", time.Now().UnixNano()%1e9),
			"roleId": roles[rbac.RoleAdmin],
		})
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("could not create a second Admin: %d %s", rec.Code, rec.Body.String())
	}
	rec = e.callWithToken(t, adminToken, http.MethodPatch, "/users/"+adminID,
		map[string]any{
			"roleId":  roles[rbac.RolePacker],
			"roleIds": []string{roles[rbac.RolePacker]},
		})
	if rec.Code != http.StatusOK {
		t.Fatalf("an Admin could not step down while another Admin exists: %d %s", rec.Code, rec.Body.String())
	}
}

// activeAdminIDsExcept lists the tenant's active Admins, skipping one.
func (e *env) activeAdminIDsExcept(t *testing.T, skip string) []string {
	t.Helper()
	_, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/users", nil, "")
	var out []string
	for _, raw := range body["users"].([]any) {
		u := raw.(map[string]any)
		id, _ := u["id"].(string)
		if id == skip || u["status"] != "active" {
			continue
		}
		// Both halves: `roleName` is the PRIMARY role and `roles` is the whole
		// set. Reading only the set missed a user whose Admin role is primary,
		// which is how the seeded administrator is set up — and a missed Admin
		// makes this whole test vacuous, since the invariant would then be
		// satisfied by someone the test never parked.
		isAdmin := u["roleName"] == rbac.RoleAdmin
		for _, rr := range asSlice(u["roles"]) {
			if r, ok := rr.(map[string]any); ok && r["name"] == rbac.RoleAdmin {
				isAdmin = true
			}
		}
		if isAdmin {
			out = append(out, id)
		}
	}
	return out
}

func asSlice(v any) []any {
	s, _ := v.([]any)
	return s
}
