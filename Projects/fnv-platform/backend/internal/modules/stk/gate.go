package stk

// The goods-in gate (developer request #6).
//
// Between "the buyer says he bought this" and "this is in stock" there was
// nothing. The recorded figure became the stock figure, the vendor's khata and
// the day's availability, all agreeing with each other and none of them checked
// against the warehouse floor. A buyer who records the full list and buys less
// leaves no trace anywhere in that chain — which is precisely the skimming the
// client described.
//
// The gate is one act: somebody at goods-in counts what actually arrived,
// optionally photographs it or the vendor's invoice, and only then may the
// receipt be confirmed into stock.
//
// Three rules make it a control rather than a formality:
//
//   - The GATED quantity is what enters stock. Flagging a discrepancy while
//     still posting the buyer's number would leave the ledger describing goods
//     that are not there, which is worse than having no gate.
//   - It is recorded ONCE. A re-enterable gate lets somebody verify 90, see the
//     flag, and re-verify 100 to clear it — the hole this exists to close. A
//     genuine mis-count goes through the Admin's audited stock adjustment.
//   - The gate-keeper may not be the person who recorded the purchase. Letting
//     the buyer verify their own delivery is the skim with an extra button.
//
// The proof is Admin-only to read (STK:Full), served through this module rather
// than the general /media route — that route is GRD-scoped, which a Supervisor
// also holds, and the acceptance criteria say the proof is denied to other
// roles.

import (
	"io"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/storage"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func timeNow() time.Time { return time.Now() }

// gateStockIn records the physical check. Multipart, because the photo rides
// along with the count: a two-step "verify, then attach" leaves receipts gated
// with no proof whenever the second call is forgotten or fails.
func gateStockIn(d modules.Deps, store storage.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		stockInID, err := uuid.Parse(chi.URLParam(r, "stockInID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid stock-in id")
			return
		}
		if err := r.ParseMultipartForm(64 << 20); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "expected a multipart form")
			return
		}
		verified, err := dec.New(r.FormValue("verifiedQty"))
		if err != nil || verified.IsNegative() {
			httpapi.WriteError(w, http.StatusBadRequest, "verifiedQty must be a quantity of zero or more")
			return
		}
		note := r.FormValue("note")

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate failed")
			return
		}
		defer tx.Rollback(ctx)

		// FOR UPDATE: two gate-keepers on the same receipt must not both pass.
		var recorded dec.D
		var status string
		var gated *string
		var purchaseLineID *uuid.UUID
		var recordedBy *uuid.UUID
		if err := tx.QueryRow(ctx, `
			SELECT qty, status, gate_at::text, purchase_line_id, created_by
			FROM stock_ins WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`,
			stockInID).Scan(&recorded, &status, &gated, &purchaseLineID, &recordedBy); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "stock-in not found")
			return
		}
		if status != "draft" {
			httpapi.WriteError(w, http.StatusConflict,
				"this receipt has already been confirmed into stock; an Admin stock adjustment is the way to correct it")
			return
		}
		if gated != nil {
			httpapi.WriteError(w, http.StatusConflict,
				"this receipt has already been through the gate — the check is recorded once so it cannot be re-entered to clear a discrepancy. An Admin can correct the quantity with a stock adjustment.")
			return
		}

		// Whoever entered the receipt cannot also be the one who verifies it.
		// This is the separation the whole feature exists for: the gate is a
		// SECOND person confirming that what was recorded actually turned up.
		// Without it, one person creates the receipt and waves it through on the
		// same screen, which is the skim with an extra tap.
		if recordedBy != nil && *recordedBy == caller.UserID {
			httpapi.WriteError(w, http.StatusForbidden,
				"you recorded this receipt, so you cannot also verify it at the gate — someone else has to check the goods in")
			return
		}

		// Same rule one step earlier in the chain: the buyer who recorded the
		// purchase cannot verify its delivery either, even if a third party
		// keyed the receipt.
		if purchaseLineID != nil {
			var buyer *uuid.UUID
			if err := tx.QueryRow(ctx, `
				SELECT p.created_by
				FROM purchase_lines pl
				JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id
				WHERE pl.tenant_id = current_tenant() AND pl.id = $1`, *purchaseLineID).Scan(&buyer); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "gate failed")
				return
			}
			if buyer != nil && *buyer == caller.UserID {
				httpapi.WriteError(w, http.StatusForbidden,
					"you recorded this purchase, so you cannot also verify it at the gate — ask someone else to check it in")
				return
			}
		}

		// The photo is optional: a receipt with a count and no picture is still
		// a check, and refusing one at a busy gate would push people to skip
		// the whole step. Where it IS supplied it is stored under its own kind,
		// never reachable through the general media route.
		var mediaID *uuid.UUID
		if file, header, err := r.FormFile("file"); err == nil {
			defer file.Close()
			scope, err := tenancy.FromContext(ctx)
			if err != nil {
				httpapi.WriteError(w, http.StatusUnauthorized, "unauthenticated")
				return
			}
			id := uuid.New()
			key := storage.Key(scope.TenantID, "gate_proof", id, timeNow())
			if err := store.Put(ctx, key, file); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "could not store the proof")
				return
			}
			mime := header.Header.Get("Content-Type")
			if mime == "" {
				mime = "application/octet-stream"
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO media_assets (tenant_id, id, kind, filename, mime, size_bytes, storage_key, created_by)
				VALUES (current_tenant(), $1, 'gate_proof', $2, $3, $4, $5, $6)`,
				id, header.Filename, mime, header.Size, key, caller.UserID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "could not store the proof")
				return
			}
			mediaID = &id
		}

		// qty becomes what actually arrived; gate_recorded_qty keeps the claim,
		// so the discrepancy survives the correction.
		if _, err := tx.Exec(ctx, `
			UPDATE stock_ins SET
				gate_recorded_qty = qty,
				gate_verified_qty = $2,
				qty = $2,
				gate_proof_media_id = $3,
				gate_by = $4,
				gate_at = now(),
				gate_note = $5
			WHERE tenant_id = current_tenant() AND id = $1`,
			stockInID, verified, mediaID, caller.UserID, note); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate failed")
			return
		}

		diff := dec.Qty(verified.Sub(recorded))
		if err := audit.Record(ctx, tx, caller.UserID, "stock_in.gated", "stock_in", stockInID.String(),
			map[string]any{"recordedQty": recorded.String()},
			map[string]any{
				"verifiedQty": verified.String(), "difference": diff.String(),
				"hasProof": mediaID != nil, "note": note,
			}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"recordedQty": recorded.String(),
			"verifiedQty": verified.String(),
			"difference":  diff.String(),
			// Said plainly so the gate-keeper sees the consequence of their own
			// count before the Admin does.
			"mismatch": !diff.IsZero(),
			"hasProof": mediaID != nil,
		})
	}
}

// gateProof streams the photo. STK:Full, so Admin only — the acceptance
// criteria require the proof to be denied to other roles, and the general
// /media route is GRD-scoped, which a Supervisor also holds.
func gateProof(d modules.Deps, store storage.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		stockInID, err := uuid.Parse(chi.URLParam(r, "stockInID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid stock-in id")
			return
		}
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "proof failed")
			return
		}
		defer tx.Rollback(ctx)

		var key, mime string
		if err := tx.QueryRow(ctx, `
			SELECT m.storage_key, m.mime
			FROM stock_ins s
			JOIN media_assets m ON m.tenant_id = s.tenant_id AND m.id = s.gate_proof_media_id
			WHERE s.tenant_id = current_tenant() AND s.id = $1`, stockInID).Scan(&key, &mime); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "no gate proof on this receipt")
			return
		}
		rc, err := store.Get(ctx, key)
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "the proof file is missing from storage")
			return
		}
		defer rc.Close()
		w.Header().Set("Content-Type", mime)
		// Never cached by a shared proxy: this is evidence in a theft control.
		w.Header().Set("Cache-Control", "private, no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = io.Copy(w, rc)
	}
}

// gateMismatches is the Admin's list of receipts where the count disagreed with
// what was recorded — the acceptance criterion "a mismatch between recorded
// purchase and gate-verified quantity is flagged to Admin".
//
// It reports the buyer and the gate-keeper by name, because the number on its
// own is not actionable: a pattern of shortfalls against one buyer is the
// signal this feature exists to surface, and that only reads as a pattern when
// the name is on the row.
func gateMismatches(d modules.Deps) http.HandlerFunc {
	type row struct {
		StockInID   uuid.UUID `json:"stockInId"`
		Date        string    `json:"fulfilmentDate"`
		ItemName    string    `json:"nameEn"`
		VendorName  string    `json:"vendorName"`
		RecordedQty string    `json:"recordedQty"`
		VerifiedQty string    `json:"verifiedQty"`
		Difference  string    `json:"difference"`
		BuyerName   *string   `json:"buyerName"`
		GateName    *string   `json:"gatedByName"`
		GatedAt     string    `json:"gatedAt"`
		Note        string    `json:"note"`
		HasProof    bool      `json:"hasProof"`
		Status      string    `json:"status"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "mismatch report failed")
			return
		}
		defer tx.Rollback(ctx)

		// Date filter is optional: at day-close you want today, but chasing a
		// pattern means looking across weeks.
		from, to := r.URL.Query().Get("from"), r.URL.Query().Get("to")
		rows, err := tx.Query(ctx, `
			SELECT s.id, s.fulfilment_date::text, i.name_en, v.name,
			       trim_scale(s.gate_recorded_qty)::text,
			       trim_scale(s.gate_verified_qty)::text,
			       trim_scale(s.gate_verified_qty - s.gate_recorded_qty)::text,
			       buyer.name, gk.name, s.gate_at::text, s.gate_note,
			       s.gate_proof_media_id IS NOT NULL, s.status
			FROM stock_ins s
			JOIN items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id
			JOIN vendors v ON v.tenant_id = s.tenant_id AND v.id = s.vendor_id
			LEFT JOIN users gk ON gk.tenant_id = s.tenant_id AND gk.id = s.gate_by
			LEFT JOIN purchase_lines pl ON pl.tenant_id = s.tenant_id AND pl.id = s.purchase_line_id
			LEFT JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id
			LEFT JOIN users buyer ON buyer.tenant_id = s.tenant_id AND buyer.id = p.created_by
			WHERE s.tenant_id = current_tenant()
			  AND s.gate_at IS NOT NULL
			  AND s.gate_verified_qty IS DISTINCT FROM s.gate_recorded_qty
			  AND ($1 = '' OR s.fulfilment_date >= $1::date)
			  AND ($2 = '' OR s.fulfilment_date <= $2::date)
			-- Biggest shortfall first: the point of the list is what went missing.
			ORDER BY (s.gate_verified_qty - s.gate_recorded_qty), s.gate_at DESC`, from, to)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "mismatch report failed")
			return
		}
		defer rows.Close()

		out := []row{}
		short, over := 0, 0
		for rows.Next() {
			var x row
			// 13 cols / 13 scans.
			if err := rows.Scan(&x.StockInID, &x.Date, &x.ItemName, &x.VendorName,
				&x.RecordedQty, &x.VerifiedQty, &x.Difference, &x.BuyerName, &x.GateName,
				&x.GatedAt, &x.Note, &x.HasProof, &x.Status); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "mismatch report failed")
				return
			}
			if diff, err := dec.New(x.Difference); err == nil {
				if diff.IsNegative() {
					short++
				} else {
					over++
				}
			}
			out = append(out, x)
		}
		if err := rows.Err(); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "mismatch report failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"rows": out, "shortRows": short, "overRows": over,
		})
	}
}
