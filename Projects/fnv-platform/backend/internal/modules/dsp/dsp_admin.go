package dsp

// The last of M12: gate scans on the trip (FR-DSP-06) and the Admin correction
// of a confirmed dispatch (FR-DSP-09). Gate scans append to the line's scans
// array with the barcode, gate, driver and timestamp. The correction reverses,
// as new compensating entries, everything the dispatch posted to the ledger —
// the packed-bucket consumption and the channel-side crate counts — then marks
// the trip corrected. It is refused once returns have been booked against it.

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// gateScan records one barcode scan at the gate against a dispatch line, with
// the gate identifier and driver taken from the dispatch (FR-DSP-06).
func gateScan(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		var req struct {
			Barcode string `json:"barcode"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.Barcode) == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "barcode is required")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "scan failed")
			return
		}
		defer tx.Rollback(ctx)

		var gate string
		var driverID uuid.UUID
		var status string
		if err := tx.QueryRow(ctx, `
			SELECT dsp.gate, dsp.driver_user_id, dsp.status
			FROM dispatch_lines dl
			JOIN dispatches dsp ON dsp.tenant_id = dl.tenant_id AND dsp.id = dl.dispatch_id
			WHERE dl.tenant_id = current_tenant() AND dl.id = $1`, lineID).Scan(&gate, &driverID, &status); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "dispatch line not found")
			return
		}
		if status == "corrected" {
			httpapi.WriteError(w, http.StatusConflict, "dispatch was corrected; scanning is closed")
			return
		}
		// FR-DSP-06 requires a gate identifier on every stored scan, and the
		// scan inherits the trip's. createDispatch now demands one, so this
		// only catches a trip recorded before that — better to refuse than to
		// write a scan nobody can attribute to a gate.
		if strings.TrimSpace(gate) == "" {
			httpapi.WriteError(w, http.StatusConflict, "this trip has no gate recorded; set the gate on the trip before scanning")
			return
		}

		// What SHOULD be on the box: the same item_channel_links.channel_code the
		// label was printed from, reached through the line's store's channel.
		// Deliberately the identical source to bar.labelPayload — comparing
		// against anything else would warn about correctly-labelled goods.
		//
		// A scan that does not match is stored and flagged, not refused: at the
		// gate a torn or reprinted label is common, and blocking the van would
		// cost more than it saves. The flag is what makes a wrong box findable
		// afterwards, which is what the free-text scan could never do.
		var expected *string
		if err := tx.QueryRow(ctx, `
			SELECT icl.channel_code
			FROM dispatch_lines dl
			JOIN stores st ON st.tenant_id = dl.tenant_id AND st.id = dl.store_id
			JOIN item_channel_links icl ON icl.tenant_id = dl.tenant_id
			     AND icl.item_id = dl.item_id AND icl.channel_id = st.channel_id
			     AND icl.status = 'active'
			WHERE dl.tenant_id = current_tenant() AND dl.id = $1`, lineID).Scan(&expected); err != nil {
			// No link means nothing to compare against — unknown, not mismatched.
			expected = nil
		}
		scanned := strings.TrimSpace(req.Barcode)
		// nil = we could not check; the app must not cry wolf on an item with no
		// code for this channel.
		var matched *bool
		if expected != nil && strings.TrimSpace(*expected) != "" {
			m := strings.EqualFold(strings.TrimSpace(*expected), scanned)
			matched = &m
		}

		var count int
		if err := tx.QueryRow(ctx, `
			UPDATE dispatch_lines
			SET scans = scans || jsonb_build_array(jsonb_build_object(
				'barcode', $2::text, 'gate', $3::text, 'driverId', $4::text,
				'scannedBy', $5::text, 'ts', now(), 'matched', $6::boolean))
			WHERE tenant_id = current_tenant() AND id = $1
			RETURNING jsonb_array_length(scans)`,
			lineID, scanned, gate, driverID.String(), caller.UserID.String(), matched).Scan(&count); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "scan failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "scan failed")
			return
		}
		out := map[string]any{"ok": true, "scanCount": count, "matched": matched}
		if matched != nil && !*matched {
			out["expected"] = *expected
		}
		httpapi.WriteJSON(w, http.StatusCreated, out)
	}
}

// adminCorrectDispatch reverses a confirmed dispatch's ledger movements as new
// compensating entries and marks the trip corrected (FR-DSP-09). Admin only
// (route Need = Full). Refused if the ledger reversal would drive a store's
// crate balance negative (some were already returned) or if returns exist.
func adminCorrectDispatch(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		dispatchID, err := uuid.Parse(chi.URLParam(r, "dispatchID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid dispatch id")
			return
		}
		var req struct {
			Reason string `json:"reason"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		defer tx.Rollback(ctx)

		var status string
		if err := tx.QueryRow(ctx, `
			SELECT status FROM dispatches
			WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`, dispatchID).Scan(&status); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "dispatch not found")
			return
		}
		if status != "confirmed" {
			httpapi.WriteError(w, http.StatusConflict, "only a confirmed dispatch can be corrected")
			return
		}
		var hasReturns bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM rtv_notes WHERE tenant_id = current_tenant() AND dispatch_id = $1)`,
			dispatchID).Scan(&hasReturns); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if hasReturns {
			httpapi.WriteError(w, http.StatusConflict, "returns are recorded against this dispatch; reverse those first")
			return
		}

		// Every ledger fact the dispatch produced, netted per account.
		rows, err := tx.Query(ctx, `
			SELECT kind, key, SUM(delta) FROM ledger_entries
			WHERE tenant_id = current_tenant() AND ref_type = 'dispatch' AND ref_id = $1
			GROUP BY kind, key HAVING SUM(delta) <> 0`, dispatchID.String())
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		type entry struct {
			kind, key string
			delta     dec.D
		}
		var entries []entry
		for rows.Next() {
			var e entry
			if err := rows.Scan(&e.kind, &e.key, &e.delta); err != nil {
				rows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
				return
			}
			entries = append(entries, e)
		}
		rows.Close()
		if len(entries) == 0 {
			httpapi.WriteError(w, http.StatusConflict, "dispatch has no ledger movements to reverse")
			return
		}

		postings := make([]ledger.Posting, 0, len(entries))
		for _, e := range entries {
			postings = append(postings, ledger.Posting{
				Account: ledger.Account{Kind: ledger.Kind(e.kind), Key: e.key},
				Delta:   e.delta.Neg(),
				RefType: "dispatch_correction", RefID: dispatchID.String(),
				Meta:      map[string]any{"reason": req.Reason},
				CreatedBy: caller.UserID,
			})
		}
		if err := ledger.Post(ctx, tx, postings...); err != nil {
			var neg ledger.ErrNegativeBalance
			if errors.As(err, &neg) {
				httpapi.WriteError(w, http.StatusConflict,
					"cannot correct: "+neg.Account.Key+" balance would go negative (crates already returned?)")
				return
			}
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed; ledger reversal rejected")
			return
		}

		if _, err := tx.Exec(ctx, `
			UPDATE dispatches SET status = 'corrected' WHERE tenant_id = current_tenant() AND id = $1`,
			dispatchID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "dispatch.corrected", "dispatch", dispatchID.String(),
			map[string]any{"status": "confirmed"},
			map[string]any{"status": "corrected", "reversedAccounts": len(entries), "reason": req.Reason}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "reversedAccounts": len(entries)})
	}
}
