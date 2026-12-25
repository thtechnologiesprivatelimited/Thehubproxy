package usr

// Setting a staff member's password.
//
// A password could only ever be given at the moment a user was created. There
// was no reset, no change, nothing — so a packer who forgot theirs could not be
// helped by anybody, and the only remedy was a second account under a different
// phone number, leaving their work split across two identities. It also meant a
// user created without a password could never log in at all, which is a way to
// make an account that exists and cannot be used.
//
// Two things happen besides writing the hash, and both matter more than they
// look:
//
//   - EVERY EXISTING SESSION DIES. A reset is often prompted by somebody else
//     knowing the old password; leaving their phone logged in would defeat the
//     whole act. Refresh tokens are deleted and perm_v is bumped, which the
//     auth middleware checks on every request — so access tokens already issued
//     stop working immediately rather than at the end of their life.
//
//   - THE PASSWORD IS NEVER RECORDED ANYWHERE BUT THE HASH. Not in the audit
//     entry, not in the response, not in a log line. The audit says a password
//     was set, by whom, for whom, and when — which is the fact worth keeping.

import (
	"encoding/json"
	"net/http"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/auth"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// minPasswordLen is deliberately modest. These are warehouse staff typing on a
// phone at five in the morning, and a rule strict enough to be written on the
// wall next to the terminal protects nobody.
const minPasswordLen = 6

// setPassword gives a user a new password.
//
// A route of its own rather than a field on the user PATCH: a password is not
// another editable attribute, and separating it keeps it out of the generic
// column loop where it could be set by accident alongside a name change.
func setPassword(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		userID, err := uuid.Parse(chi.URLParam(r, "userID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid user id")
			return
		}
		var req struct {
			Password string `json:"password"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "a password is required")
			return
		}
		if utf8.RuneCountInString(req.Password) < minPasswordLen {
			httpapi.WriteError(w, http.StatusBadRequest,
				"the password must be at least 6 characters")
			return
		}

		hash, err := auth.HashPassword(req.Password)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "could not set the password")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "could not set the password")
			return
		}
		defer tx.Rollback(ctx)

		var name, phone string
		// perm_v bumped in the same statement: the middleware compares it on
		// every request, so tokens already in somebody's pocket stop working
		// the moment this commits.
		if err := tx.QueryRow(ctx, `
			UPDATE users SET password_hash = $2, perm_v = perm_v + 1, updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1
			RETURNING name, phone`, userID, hash).Scan(&name, &phone); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "user not found")
			return
		}

		// And the long-lived half of the session goes too, or the old password
		// keeps working for as long as a refresh token lives.
		if _, err := tx.Exec(ctx, `
			DELETE FROM refresh_tokens WHERE tenant_id = current_tenant() AND user_id = $1`,
			userID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "could not set the password")
			return
		}

		// The password itself appears nowhere. What is worth keeping is that it
		// was changed, for whom, and by whom.
		if err := audit.Record(ctx, tx, caller.UserID, "user.password_set", "user", userID.String(),
			nil, map[string]any{"name": name, "phone": phone}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "could not set the password")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "could not set the password")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true, "name": name,
			"sessionsEnded": true,
		})
	}
}
