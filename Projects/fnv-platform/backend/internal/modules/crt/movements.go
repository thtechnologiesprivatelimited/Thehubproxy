package crt

// Crate movement history.
//
// Every crate and insulated box that moves is a ledger entry on a crate
// account (a store side and a vendor side). The returns screen only ever showed
// the current outstanding balance — a single number with no story behind it —
// so nobody could answer "how many crates came back from which store, and
// when". This reads the ledger back as that story: each row is one movement,
// resolved to the store or vendor it belongs to and the person who recorded it.

import (
	"net/http"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

type movement struct {
	TS   string `json:"ts"`
	Side string `json:"side"` // "store" | "vendor"
	// Store code or vendor name — whichever this movement belongs to.
	Party     string `json:"party"`
	AssetType string `json:"assetType"` // crate | insulated_box
	// Absolute count, always positive; Direction says which way it went.
	Count int `json:"count"`
	// "out" = issued to the party (dispatch, opening); "back" = returned to us.
	Direction string `json:"direction"`
	// The ledger ref_type verbatim, so the reason is legible: store_return,
	// crate_return, dispatch, opening_balance, crate_adjustment.
	Reason string `json:"reason"`
	By     string `json:"by"`
}

// listMovements returns the most recent crate/box movements, newest first.
func listMovements(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "crate history failed")
			return
		}
		defer tx.Rollback(r.Context())

		// The account key is "<id>/<assetType>" (store) or "<id>/crate"
		// (vendor); split_part pulls the two halves out. delta > 0 is stock
		// issued to the party, delta < 0 is stock coming back.
		rows, err := tx.Query(r.Context(), `
			SELECT e.ts::text, e.kind, e.ref_type, e.delta::text,
			       split_part(e.key, '/', 2) AS asset_type,
			       CASE e.kind
			           WHEN 'crate_store'  THEN st.store_code
			           WHEN 'crate_vendor' THEN v.name
			       END AS party,
			       COALESCE(u.name, '') AS by_name
			FROM ledger_entries e
			LEFT JOIN stores  st ON e.kind = 'crate_store'
			       AND st.tenant_id = e.tenant_id AND st.id::text = split_part(e.key, '/', 1)
			LEFT JOIN vendors v  ON e.kind = 'crate_vendor'
			       AND v.tenant_id = e.tenant_id AND v.id::text = split_part(e.key, '/', 1)
			LEFT JOIN users   u  ON u.tenant_id = e.tenant_id AND u.id = e.created_by
			WHERE e.tenant_id = current_tenant() AND e.kind IN ('crate_store', 'crate_vendor')
			ORDER BY e.ts DESC
			LIMIT 200`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "crate history failed")
			return
		}
		defer rows.Close()

		out := []movement{}
		for rows.Next() {
			var ts, kind, refType, deltaStr, assetType string
			var party, byName *string
			if err := rows.Scan(&ts, &kind, &refType, &deltaStr, &assetType, &party, &byName); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "crate history failed")
				return
			}
			m := movement{TS: ts, AssetType: assetType, Reason: refType}
			if kind == "crate_vendor" {
				m.Side = "vendor"
				if assetType == "" {
					m.AssetType = "crate"
				}
			} else {
				m.Side = "store"
			}
			if party != nil {
				m.Party = *party
			}
			if byName != nil {
				m.By = *byName
			}
			// deltaStr like "-4" or "10.000"; take the sign then the magnitude.
			if len(deltaStr) > 0 && deltaStr[0] == '-' {
				m.Direction = "back"
				m.Count = intMagnitude(deltaStr[1:])
			} else {
				m.Direction = "out"
				m.Count = intMagnitude(deltaStr)
			}
			out = append(out, m)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"movements": out})
	}
}

// intMagnitude reads the whole-number part of a decimal string ("10.000" → 10).
// Crates and boxes are whole units, so the fraction is always zero.
func intMagnitude(s string) int {
	n := 0
	for _, c := range s {
		if c == '.' {
			break
		}
		if c < '0' || c > '9' {
			return n
		}
		n = n*10 + int(c-'0')
	}
	return n
}
