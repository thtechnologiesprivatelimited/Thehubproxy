// Package httpapi assembles the REST surface. Every route is declared through
// the Registrar with its module code and required permission level; that
// manifest drives the RBAC middleware (FR-USR-04), the automated permission
// sweep (test plan automation priority 3), and OpenAPI emission later.
package httpapi

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

type Route struct {
	Method  string
	Pattern string // chi pattern under /api/v1, e.g. /vendors/{id}/payments
	Module  string // rbac module code
	Need    rbac.Level
	Owner   rbac.OwnershipFn // required when a WriteOwn role may hit a Write route
	Handler http.HandlerFunc
	// Public marks unauthenticated routes (login, refresh, health).
	Public bool
}

type Registrar struct {
	mux    *chi.Mux
	routes []Route
	auth   func(http.Handler) http.Handler
	idem   func(http.Handler) http.Handler
}

func NewRegistrar(authMW, idemMW func(http.Handler) http.Handler) *Registrar {
	return &Registrar{mux: chi.NewMux(), auth: authMW, idem: idemMW}
}

func (r *Registrar) Handle(rt Route) {
	r.routes = append(r.routes, rt)

	var h http.Handler = rt.Handler
	if !rt.Public {
		h = permissionMiddleware(rt)(h)
		if isMutating(rt.Method) && r.idem != nil {
			h = r.idem(h)
		}
		h = r.auth(h)
	}
	r.mux.Method(rt.Method, "/api/v1"+rt.Pattern, h)
}

// Manifest returns every declared route; the permission sweep suite and the
// OpenAPI generator consume this.
func (r *Registrar) Manifest() []Route { return r.routes }

func (r *Registrar) Handler() http.Handler { return r.mux }

func isMutating(method string) bool {
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	}
	return false
}

func permissionMiddleware(rt Route) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			id, ok := IdentityFromContext(req.Context())
			if !ok {
				WriteError(w, http.StatusUnauthorized, "unauthenticated")
				return
			}
			have := id.Permissions.Level(rt.Module)

			isOwner := false
			if have == rbac.WriteOwn && rt.Owner != nil && isMutating(rt.Method) {
				owns, err := rt.Owner(req.Context())
				if err != nil {
					WriteError(w, http.StatusInternalServerError, "ownership check failed")
					return
				}
				isOwner = owns
			}

			need := rt.Need
			decision := rbac.Check(have, need, isOwner)
			if !decision.Allowed {
				WriteError(w, http.StatusForbidden, "forbidden")
				return
			}
			ctx := req.Context()
			if decision.OwnOnly {
				ctx = withOwnOnly(ctx)
			}
			next.ServeHTTP(w, req.WithContext(ctx))
		})
	}
}

type ownOnlyKey struct{}

func withOwnOnly(ctx context.Context) context.Context {
	return context.WithValue(ctx, ownOnlyKey{}, true)
}

// OwnOnly tells list/read handlers to restrict results to the caller's own
// records (Packer sees only their work orders, Driver only their trips).
func OwnOnly(ctx context.Context) bool {
	v, _ := ctx.Value(ownOnlyKey{}).(bool)
	return v
}

func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func WriteError(w http.ResponseWriter, status int, msg string) {
	WriteJSON(w, status, map[string]string{"error": msg})
}
