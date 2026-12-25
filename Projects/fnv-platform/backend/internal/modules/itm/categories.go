package itm

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenantcfg"
)

// KnownCategories is the set of categories an item may be filed under, keyed by
// lower-case name so a lookup can normalise spelling.
//
// Two sources, deliberately: the configured list (A-05 — Admin-extensible
// without a code change) plus every category already in use. A tenant that has
// been running with its own categories keeps them, while a typo is still
// caught, because a typo is by definition neither configured nor in use.
//
// Extracted from the bulk importer, which was the only thing that knew this
// rule. That left the item form free to type anything at all: the importer
// would reject "fruits" while the form beside it accepted and created it, and
// the phone's category filter then grew a second entry nobody could remove.
// One rule, one place — the same reason platform/uom exists.
func KnownCategories(ctx context.Context, tx pgx.Tx) (map[string]string, error) {
	out := map[string]string{}
	_, cfg, err := tenantcfg.Load(ctx, tx)
	if err != nil {
		return nil, err
	}
	for _, c := range cfg.ItemCategories {
		out[strings.ToLower(c)] = c
	}
	rows, err := tx.Query(ctx,
		`SELECT DISTINCT category FROM items WHERE tenant_id = current_tenant() AND category <> ''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var c string
		if err := rows.Scan(&c); err != nil {
			return nil, err
		}
		out[strings.ToLower(c)] = c
	}
	return out, rows.Err()
}

// SortedCategories is KnownCategories as a display list.
func SortedCategories(known map[string]string) []string {
	out := make([]string, 0, len(known))
	for _, c := range known {
		out = append(out, c)
	}
	sort.Strings(out)
	return out
}

// listCategories backs the category picker on the item form.
func listCategories(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "categories load failed")
			return
		}
		defer tx.Rollback(r.Context())
		known, err := KnownCategories(r.Context(), tx)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "categories load failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"categories": SortedCategories(known)})
	}
}

// createCategory adds a category to the configured list.
//
// Needed because the only way to bring a category into existence used to be to
// file an item under it. That is fine once, and useless when setting up: you
// cannot pick "Flower" from a list until something is already a flower, and the
// bulk importer rejects a file using a category no item has yet.
//
// An existing name — in any spelling — is returned as-is rather than added
// again. "fruit" must resolve to the stored "Fruit"; two categories differing
// only in case would show up as two entries in every filter and could never be
// merged back together.
func createCategory(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Name string `json:"name"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "name is required")
			return
		}
		name := strings.TrimSpace(req.Name)
		if name == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "a category needs a name")
			return
		}
		if len([]rune(name)) > 40 {
			httpapi.WriteError(w, http.StatusBadRequest, "that category name is too long")
			return
		}

		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "could not add the category")
			return
		}
		defer tx.Rollback(r.Context())

		known, err := KnownCategories(r.Context(), tx)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "could not add the category")
			return
		}
		if existing, ok := known[strings.ToLower(name)]; ok {
			httpapi.WriteJSON(w, http.StatusOK, map[string]any{
				"name": existing, "created": false,
				"categories": SortedCategories(known),
			})
			return
		}

		_, cfg, err := tenantcfg.Load(r.Context(), tx)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "could not add the category")
			return
		}
		cfg.ItemCategories = append(cfg.ItemCategories, name)
		if err := tenantcfg.SaveConfig(r.Context(), tx, cfg); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "could not add the category")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "could not add the category")
			return
		}
		known[strings.ToLower(name)] = name
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{
			"name": name, "created": true,
			"categories": SortedCategories(known),
		})
	}
}
