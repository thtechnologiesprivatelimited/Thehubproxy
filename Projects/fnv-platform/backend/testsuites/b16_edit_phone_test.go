package testsuites

// Changing a staff member's name and phone after their account exists.
//
// The phone was set once at creation and never again — and it is the login
// identity, so somebody who changed their number could not be corrected, only
// abandoned and recreated under a second account. That splits one person's work
// across two identities, which is the same failure the duplicate-item mess came
// from.
//
// A phone change is treated as taking the account away from whoever holds it
// now: sessions end. A name change is not, or an admin fixing a spelling would
// sign a packer out mid-shift.

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func (e *env) patchUser(t *testing.T, userID string, body map[string]any) (int, map[string]any) {
	t.Helper()
	rec, out := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/users/"+userID, body, "")
	return rec.Code, out
}

// userRow reads one user back off the list, so assertions are made against what
// the API actually serves rather than against the database directly.
func (e *env) userRow(t *testing.T, userID string) map[string]any {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/users", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /users: %d", rec.Code)
	}
	for _, u := range body["users"].([]any) {
		m := u.(map[string]any)
		if m["id"] == userID {
			return m
		}
	}
	t.Fatalf("user %s not in the list", userID)
	return nil
}

// TestPhoneCanBeChanged is the case that prompted this: the gatekeeper created
// against a placeholder number who needs their real one.
func TestPhoneCanBeChanged(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Gate Keeper", "6666", roles[rbac.RoleGatekeeper], "gate@1234")

	if code, body := e.patchUser(t, userID, map[string]any{"phone": "9812345678"}); code != http.StatusOK {
		t.Fatalf("change phone: %d %v", code, body)
	}
	if got := e.userRow(t, userID)["phone"]; got != "9812345678" {
		t.Errorf("phone on the list = %v, want the new number", got)
	}
	// The new number is the login identity now...
	if code, _ := e.login(t, "9812345678", "gate@1234"); code != http.StatusOK {
		t.Errorf("cannot log in with the new number: %d", code)
	}
	// ...and the old one opens nothing.
	if code, _ := e.login(t, "6666", "gate@1234"); code == http.StatusOK {
		t.Error("the old number still logs in")
	}
}

// TestChangingThePhoneEndsSessions. The number may have been handed to a
// different person; the previous holder must not stay signed in.
func TestChangingThePhoneEndsSessions(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Reassigned", "9555591001", roles[rbac.RolePacker], "orig@1234")

	code, lb := e.login(t, "9555591001", "orig@1234")
	if code != http.StatusOK {
		t.Fatalf("login: %d", code)
	}
	token, refresh := lb["accessToken"].(string), lb["refreshToken"].(string)
	if rec := e.callWithToken(t, token, http.MethodGet, "/me", nil); rec.Code != http.StatusOK {
		t.Fatalf("token should work before the change: %d", rec.Code)
	}

	if code, _ := e.patchUser(t, userID, map[string]any{"phone": "9555591002"}); code != http.StatusOK {
		t.Fatalf("change phone: %d", code)
	}

	if rec := e.callWithToken(t, token, http.MethodGet, "/me", nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("the access token survived the phone change: %d", rec.Code)
	}
	rec, _ := e.callRaw(t, http.MethodPost, "/auth/refresh", map[string]any{"refreshToken": refresh})
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("the refresh token survived the phone change: %d", rec.Code)
	}
}

// TestEditingOnlyTheNameKeepsThemSignedIn — the other half of the rule. An edit
// form posts every field, so resubmitting an unchanged phone must be a no-op.
func TestEditingOnlyTheNameKeepsThemSignedIn(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Sunita Dvei", "9555591003", roles[rbac.RolePacker], "orig@1234")

	code, lb := e.login(t, "9555591003", "orig@1234")
	if code != http.StatusOK {
		t.Fatalf("login: %d", code)
	}
	token := lb["accessToken"].(string)

	// A spelling fix, with the phone resubmitted unchanged exactly as a form
	// would send it.
	if code, _ := e.patchUser(t, userID, map[string]any{
		"name": "Sunita Devi", "phone": "9555591003",
	}); code != http.StatusOK {
		t.Fatalf("fix the name: %d", code)
	}
	if got := e.userRow(t, userID)["name"]; got != "Sunita Devi" {
		t.Errorf("name = %v, want the corrected spelling", got)
	}
	// THE assertion: she is still signed in. Bumping perm_v on an unchanged
	// phone would sign out every packer whose name was ever tidied up.
	if rec := e.callWithToken(t, token, http.MethodGet, "/me", nil); rec.Code != http.StatusOK {
		t.Errorf("a name-only edit signed the user out: %d", rec.Code)
	}
}

// TestPhoneCollisionIsNamed. The row it collides with is often deactivated and
// so invisible on the employee list — "user not found" would send an admin
// hunting for the wrong problem.
func TestPhoneCollisionIsNamed(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	keeper := e.createUser(t, "Keeper", "9555591004", roles[rbac.RolePacker], "")
	other := e.createUser(t, "Other", "9555591005", roles[rbac.RolePacker], "orig@1234")

	code, body := e.patchUser(t, keeper, map[string]any{"phone": "9555591005"})
	if code != http.StatusConflict {
		t.Fatalf("colliding phone: got %d, want 409", code)
	}
	if msg, _ := body["error"].(string); msg != "a user with this phone already exists" {
		t.Errorf("unhelpful message on collision: %q", msg)
	}
	// The refused edit changed nothing, on either row.
	if got := e.userRow(t, keeper)["phone"]; got != "9555591004" {
		t.Errorf("the refused edit moved the phone anyway: %v", got)
	}
	if got := e.userRow(t, other)["phone"]; got != "9555591005" {
		t.Errorf("the other user's phone moved: %v", got)
	}

	// And it collides with a DEACTIVATED row just the same — the case that
	// makes the message worth having.
	if code, _ := e.patchUser(t, other, map[string]any{"status": "deactivated"}); code != http.StatusOK {
		t.Fatalf("deactivate: %d", code)
	}
	if code, _ := e.patchUser(t, keeper, map[string]any{"phone": "9555591005"}); code != http.StatusConflict {
		t.Errorf("collision with a deactivated row: got %d, want 409", code)
	}
}

// TestPhoneIsTrimmed. A pasted number carries whitespace, and a phone stored
// with a trailing space looks perfect on every screen while matching nothing at
// login — the kind of bug that gets blamed on the phone.
func TestPhoneIsTrimmed(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Spacey", "9555591006", roles[rbac.RolePacker], "orig@1234")

	if code, _ := e.patchUser(t, userID, map[string]any{"phone": "  9555591007  "}); code != http.StatusOK {
		t.Fatalf("padded phone: %d", code)
	}
	if got := e.userRow(t, userID)["phone"]; got != "9555591007" {
		t.Errorf("phone stored as %q, want it trimmed", got)
	}
	if code, _ := e.login(t, "9555591007", "orig@1234"); code != http.StatusOK {
		t.Errorf("cannot log in with the trimmed number: %d", code)
	}

	// Created with padding, trimmed the same way — otherwise you could make an
	// account that no one can sign in to.
	padded := e.createUser(t, "  Padded Name  ", "  9555591008  ", roles[rbac.RolePacker], "orig@1234")
	row := e.userRow(t, padded)
	if row["phone"] != "9555591008" || row["name"] != "Padded Name" {
		t.Errorf("create did not trim: name=%q phone=%q", row["name"], row["phone"])
	}
	if code, _ := e.login(t, "9555591008", "orig@1234"); code != http.StatusOK {
		t.Errorf("cannot log in to the created account: %d", code)
	}
}

// TestEmptyPhoneOrNameRefused. COALESCE means an empty string is a real write,
// not a skip — "" would leave an account nobody can sign in to.
func TestEmptyPhoneOrNameRefused(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Intact", "9555591009", roles[rbac.RolePacker], "orig@1234")

	for _, blank := range []string{"", "   "} {
		if code, _ := e.patchUser(t, userID, map[string]any{"phone": blank}); code != http.StatusBadRequest {
			t.Errorf("phone %q: got %d, want 400", blank, code)
		}
		if code, _ := e.patchUser(t, userID, map[string]any{"name": blank}); code != http.StatusBadRequest {
			t.Errorf("name %q: got %d, want 400", blank, code)
		}
	}
	row := e.userRow(t, userID)
	if row["phone"] != "9555591009" || row["name"] != "Intact" {
		t.Errorf("a refused edit still wrote: name=%q phone=%q", row["name"], row["phone"])
	}
	if code, _ := e.login(t, "9555591009", "orig@1234"); code != http.StatusOK {
		t.Errorf("the account stopped working: %d", code)
	}
}

// TestOnlyAdminEditsPhones — USR is Admin-only; editing a colleague's phone is
// a way to take over their login.
func TestOnlyAdminEditsPhones(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Target", "9555591010", roles[rbac.RolePacker], "orig@1234")

	for _, role := range []string{rbac.RoleSupervisor, rbac.RolePacker, rbac.RoleGatekeeper, rbac.RoleDriver} {
		rec, _ := e.call(t, role, http.MethodPatch, "/users/"+userID,
			map[string]any{"phone": "9555599999"}, "")
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s must not change a phone, got %d", role, rec.Code)
		}
	}
	if got := e.userRow(t, userID)["phone"]; got != "9555591010" {
		t.Errorf("a refused attempt changed the phone: %v", got)
	}
}

// TestPhoneChangeIsAudited. The old number is the point of the record: it
// answers "who was signing in as this account last week?".
func TestPhoneChangeIsAudited(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID := e.createUser(t, "Audited", "9555591011", roles[rbac.RolePacker], "orig@1234")

	if code, _ := e.patchUser(t, userID, map[string]any{"phone": "9555591012"}); code != http.StatusOK {
		t.Fatalf("change phone: %d", code)
	}
	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodGet, "/audit-log", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("audit log: %d", rec.Code)
	}
	raw := rec.Body.String()
	// Both ends, or the entry cannot answer the question it exists for.
	if !strings.Contains(raw, "9555591011") {
		t.Error("the audit entry does not record the OLD number")
	}
	if !strings.Contains(raw, "9555591012") {
		t.Error("the audit entry does not record the new number")
	}
}
