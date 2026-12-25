package testsuites

// Setting a staff member's password after their account exists.
//
// A password could only ever be given at the moment of creation. There was no
// reset and no change, so a packer who forgot theirs could not be helped — the
// only remedy was a second account under a different phone, splitting their
// work across two identities. A user created without one could never log in at
// all, which is how the Gatekeeper account ended up existing and unusable.

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// setPassword drives the endpoint under test.
func (e *env) setPassword(t *testing.T, role, userID, password string) (int, map[string]any) {
	t.Helper()
	rec, body := e.call(t, role, http.MethodPost, "/users/"+userID+"/password",
		map[string]any{"password": password}, "")
	return rec.Code, body
}

// login is the real thing, over HTTP, with a real hash check — the only way to
// prove a password works.
func (e *env) login(t *testing.T, phone, password string) (int, map[string]any) {
	t.Helper()
	rec, body := e.callRaw(t, http.MethodPost, "/auth/login",
		map[string]any{"phone": phone, "password": password})
	return rec.Code, body
}

func (e *env) createUser(t *testing.T, name, phone, roleID, password string) string {
	t.Helper()
	payload := map[string]any{"name": name, "phone": phone, "roleId": roleID}
	if password != "" {
		payload["password"] = password
	}
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/users", payload, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create user: %d %s", rec.Code, rec.Body.String())
	}
	return body["id"].(string)
}

// TestSetPasswordLetsAPasswordlessUserLogIn — the case that blocked the client:
// an account that existed and could not be used by anybody.
func TestSetPasswordLetsAPasswordlessUserLogIn(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)

	// Created with no password at all, exactly as the API allows.
	userID := e.createUser(t, "Gate Keeper", "9555590101", roles[rbac.RoleGatekeeper], "")

	// They cannot get in — there is no hash to match.
	if code, _ := e.login(t, "9555590101", "letmein"); code == http.StatusOK {
		t.Fatal("a user with no password logged in")
	}

	code, body := e.setPassword(t, rbac.RoleAdmin, userID, "letmein")
	if code != http.StatusOK {
		t.Fatalf("set password: %d %v", code, body)
	}
	if body["name"] != "Gate Keeper" {
		t.Errorf("the response should name who it was set for, got %v", body["name"])
	}

	// Now they can.
	code, lb := e.login(t, "9555590101", "letmein")
	if code != http.StatusOK {
		t.Fatalf("login after setting a password: %d %v", code, lb)
	}
	if lb["accessToken"] == nil {
		t.Error("login succeeded without returning a token")
	}
	// And with the role they were given, not some default.
	if got := lb["user"].(map[string]any)["role"]; got != rbac.RoleGatekeeper {
		t.Errorf("logged in as %v, want %s", got, rbac.RoleGatekeeper)
	}
}

// TestSetPasswordReplacesAnExistingOne. The forgotten-password case, which is
// the one that will actually be used.
func TestSetPasswordReplacesAnExistingOne(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Forgetful Packer", "9555590102", roles[rbac.RolePacker], "original@1")

	if code, _ := e.login(t, "9555590102", "original@1"); code != http.StatusOK {
		t.Fatalf("first login: %d", code)
	}
	if code, _ := e.setPassword(t, rbac.RoleAdmin, userID, "brandnew@1"); code != http.StatusOK {
		t.Fatalf("set password: %d", code)
	}
	if code, _ := e.login(t, "9555590102", "brandnew@1"); code != http.StatusOK {
		t.Errorf("the new password does not work: %d", code)
	}
	// The point of a reset: the old one stops opening the door.
	if code, _ := e.login(t, "9555590102", "original@1"); code == http.StatusOK {
		t.Error("the old password still works after a reset")
	}
}

// TestSettingAPasswordEndsExistingSessions. A reset is usually prompted by
// somebody else knowing the old password; leaving their phone logged in would
// defeat the whole act.
func TestSettingAPasswordEndsExistingSessions(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Session User", "9555590103", roles[rbac.RolePacker], "original@1")

	code, lb := e.login(t, "9555590103", "original@1")
	if code != http.StatusOK {
		t.Fatalf("first login: %d %v", code, lb)
	}
	token := lb["accessToken"].(string)
	refresh := lb["refreshToken"].(string)

	// The token works before the reset — otherwise the assertion below would
	// pass for the wrong reason.
	if rec := e.callWithToken(t, token, http.MethodGet, "/me", nil); rec.Code != http.StatusOK {
		t.Fatalf("token should work before the reset: %d %s", rec.Code, rec.Body.String())
	}

	if code, _ := e.setPassword(t, rbac.RoleAdmin, userID, "brandnew@1"); code != http.StatusOK {
		t.Fatalf("set password: %d", code)
	}

	// THE assertion: the access token they already hold stops working now,
	// rather than whenever it happens to expire.
	if rec := e.callWithToken(t, token, http.MethodGet, "/me", nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("an access token issued before the reset still works (%d) — the old session survived", rec.Code)
	}
	// And the long-lived half is gone too, or the session rebuilds itself.
	rec, _ := e.callRaw(t, http.MethodPost, "/auth/refresh", map[string]any{"refreshToken": refresh})
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("the refresh token survived the reset: %d", rec.Code)
	}
}

// TestOnlyAdminSetsPasswords. USR is Admin-only in the core matrix; a
// Supervisor resetting a colleague's password would be a way to become them.
func TestOnlyAdminSetsPasswords(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Target User", "9555590104", roles[rbac.RolePacker], "original@1")

	for _, role := range []string{rbac.RoleSupervisor, rbac.RolePacker, rbac.RoleGatekeeper, rbac.RoleDriver} {
		if _, ok := e.tokens[role]; !ok {
			t.Fatalf("no token for %s — the fixture no longer covers every core role", role)
		}
		if code, _ := e.setPassword(t, role, userID, "hijacked@1"); code != http.StatusForbidden {
			t.Errorf("%s must not set a password, got %d", role, code)
		}
	}
	// And the password really is untouched: the original still works.
	if code, _ := e.login(t, "9555590104", "original@1"); code != http.StatusOK {
		t.Errorf("a refused attempt changed the password anyway: %d", code)
	}
}

// TestPasswordMustBeLongEnough — modest, because these are warehouse staff on a
// phone at five in the morning and a rule strict enough to be written on the
// wall next to the terminal protects nobody.
func TestPasswordMustBeLongEnough(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Short Pass", "9555590105", roles[rbac.RolePacker], "original@1")

	code, body := e.setPassword(t, rbac.RoleAdmin, userID, "abc")
	if code != http.StatusBadRequest {
		t.Fatalf("a three-character password should be refused, got %d", code)
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "6") {
		t.Errorf("the refusal should say how long it must be, got %q", msg)
	}
	// Refused means nothing changed, sessions included.
	if code, _ := e.login(t, "9555590105", "original@1"); code != http.StatusOK {
		t.Errorf("a refused password still overwrote the old one: %d", code)
	}
	// Exactly the minimum is fine — the boundary, not one past it.
	if code, _ := e.setPassword(t, rbac.RoleAdmin, userID, "abcdef"); code != http.StatusOK {
		t.Errorf("six characters should be accepted, got %d", code)
	}
}

// TestSetPasswordOnAStrangerIsNotFound. A tenant must not be able to reset a
// password belonging to another business, and the id of a real user elsewhere
// must read the same as one that never existed.
func TestSetPasswordOnAStrangerIsNotFound(t *testing.T) {
	e := newEnv(t)
	if code, _ := e.setPassword(t, rbac.RoleAdmin, uuid.NewString(), "whatever@1"); code != http.StatusNotFound {
		t.Errorf("unknown user: got %d, want 404", code)
	}
	if code, _ := e.setPassword(t, rbac.RoleAdmin, "not-a-uuid", "whatever@1"); code != http.StatusBadRequest {
		t.Errorf("malformed id: got %d, want 400", code)
	}
}

// TestPasswordNeverAppearsInTheAuditTrail. What is worth keeping is that it was
// changed, for whom, and by whom.
func TestPasswordNeverAppearsInTheAuditTrail(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Audited User", "9555590106", roles[rbac.RolePacker], "")

	const secret = "hunter2secret"
	if code, _ := e.setPassword(t, rbac.RoleAdmin, userID, secret); code != http.StatusOK {
		t.Fatalf("set password: %d", code)
	}

	if n := e.auditCount(t, "user.password_set", userID); n != 1 {
		t.Fatalf("audit entries for the reset: %d, want 1", n)
	}

	// Read the whole trail back and look for the password in it.
	pool := pgtest.Pool(t)
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	var dump string
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(string_agg(COALESCE(before::text, '') || COALESCE(after::text, ''), ' '), '')
		FROM audit_log WHERE tenant_id = current_tenant()`).Scan(&dump); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(dump, secret) {
		t.Fatal("the password itself was written into the audit trail")
	}
	// Nor is it in the users table in the clear.
	var hash string
	if err := tx.QueryRow(ctx, `SELECT COALESCE(password_hash, '') FROM users
		WHERE tenant_id = current_tenant() AND id = $1`, uuid.MustParse(userID)).Scan(&hash); err != nil {
		t.Fatal(err)
	}
	if hash == "" || strings.Contains(hash, secret) {
		t.Fatalf("password_hash is not a hash of the password: %q", hash)
	}
}
