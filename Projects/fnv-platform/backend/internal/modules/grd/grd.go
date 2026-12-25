// Package grd implements M7: grading at inspection time. The grade buckets
// must sum to the inspected quantity (FR-GRD-01), rejects demand video
// evidence (FR-GRD-03), corrections post compensating reversals — never
// mutations (FR-GRD-08) — and outcomes feed the learned wastage percentage
// (FR-GRD-06/07).
package grd

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/gradings", Module: rbac.GRD, Need: rbac.Write, Handler: createGrading(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/gradings", Module: rbac.GRD, Need: rbac.Read, Handler: listGradings(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/gradings/{gradingID}/correct", Module: rbac.GRD, Need: rbac.Write, Handler: correctGrading(d)})
	// Produce that changes AFTER grading — Grade A that sits two days and
	// becomes Grade B. Not the correction flow, which re-splits the same batch
	// on the same day and cannot change the total. See regrade.go.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/stock/regrade", Module: rbac.GRD, Need: rbac.Write, Handler: regradeStock(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/stock/regrades", Module: rbac.GRD, Need: rbac.Read, Handler: listRegrades(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/items/{itemID}/wastage-learning", Module: rbac.GRD, Need: rbac.Read, Handler: wastageLearning(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/jobs/wastage-learn", Module: rbac.GRD, Need: rbac.Full, Handler: triggerLearn(d)})
}

type gradeInput struct {
	GradeA string     `json:"gradeA"`
	GradeB string     `json:"gradeB"`
	Reject string     `json:"reject"`
	Video  *uuid.UUID `json:"videoMediaId"`
}

func parseGrades(in gradeInput) (a, b, rej dec.D, err error) {
	parse := func(s string) (dec.D, error) {
		if s == "" {
			return dec.Zero, nil
		}
		d, err := dec.New(s)
		if err != nil || d.IsNegative() {
			return dec.Zero, errBadGrade
		}
		return dec.Qty(d), nil
	}
	if a, err = parse(in.GradeA); err != nil {
		return
	}
	if b, err = parse(in.GradeB); err != nil {
		return
	}
	rej, err = parse(in.Reject)
	return
}

var errBadGrade = jsonErr("grade quantities must be non-negative numbers")

type jsonErr string

func (e jsonErr) Error() string { return string(e) }

func createGrading(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			StockInID uuid.UUID `json:"stockInId"`
			gradeInput
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.StockInID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "stockInId is required")
			return
		}
		a, b, rej, err := parseGrades(req.gradeInput)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "grading failed")
			return
		}
		defer tx.Rollback(ctx)

		var itemID uuid.UUID
		var inspected dec.D
		var status string
		if err := tx.QueryRow(ctx, `
			SELECT item_id, qty, status FROM stock_ins
			WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`,
			req.StockInID).Scan(&itemID, &inspected, &status); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "stock-in not found")
			return
		}
		if status != "confirmed" {
			httpapi.WriteError(w, http.StatusConflict, "confirm the stock-in before grading")
			return
		}
		var alreadyGraded bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM grading_records
			WHERE tenant_id = current_tenant() AND stock_in_id = $1 AND status = 'active')`,
			req.StockInID).Scan(&alreadyGraded); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "grading failed")
			return
		}
		if alreadyGraded {
			httpapi.WriteError(w, http.StatusConflict, "this stock-in is already graded; use the correction flow")
			return
		}

		// FR-GRD-01: the buckets must sum to the inspected quantity exactly.
		if !a.Add(b).Add(rej).Equal(inspected) {
			httpapi.WriteError(w, http.StatusBadRequest,
				"grade quantities must sum to the inspected "+inspected.String()+" (got "+a.Add(b).Add(rej).String()+")")
			return
		}
		// FR-GRD-03: rejects need video evidence (threshold default 0 = always).
		if rej.IsPositive() {
			if req.Video == nil || !mediaExists(ctx, tx, *req.Video, "wastage_video") {
				httpapi.WriteError(w, http.StatusBadRequest, "reject quantity requires wastage video evidence (upload via /media first)")
				return
			}
		}

		gradingID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO grading_records (tenant_id, id, stock_in_id, item_id, grade_a_qty, grade_b_qty, reject_qty, video_media_id, grader_id)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
			gradingID, req.StockInID, itemID, a, b, rej, req.Video, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "grading failed")
			return
		}
		if err := postGradeMovements(ctx, tx, caller.UserID, itemID, gradingID, inspected, a, b, false); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "grading failed")
			return
		}
		if rej.IsPositive() {
			if _, err := tx.Exec(ctx, `
				INSERT INTO wastage_records (tenant_id, id, source, ref_id, item_id, qty, media_id)
				VALUES (current_tenant(), $1, 'grading', $2, $3, $4, $5)`,
				uuid.New(), gradingID, itemID, rej, req.Video); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "grading failed")
				return
			}
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "grading failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": gradingID})
	}
}

// postGradeMovements inspects received stock — which now lands in grade A — and
// keeps the good portion in A, moves the b portion down to B, and lets the
// reject remainder leave stock (its record lives in wastage_records). So the
// inspected quantity is debited from A, then a is credited back to A and b to B.
// reverse=true posts the exact opposite (corrections).
func postGradeMovements(ctx context.Context, tx pgx.Tx, userID, itemID, refID uuid.UUID, inspected, a, b dec.D, reverse bool) error {
	sign := dec.FromInt(1)
	refType := "grading"
	if reverse {
		sign = dec.FromInt(-1)
		refType = "grading_reversal"
	}
	postings := []ledger.Posting{{
		Account: ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/A"},
		Delta:   inspected.Neg().Mul(sign), RefType: refType, RefID: refID.String(), CreatedBy: userID,
	}}
	if a.IsPositive() {
		postings = append(postings, ledger.Posting{
			Account: ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/A"},
			Delta:   a.Mul(sign), RefType: refType, RefID: refID.String(), CreatedBy: userID,
		})
	}
	if b.IsPositive() {
		postings = append(postings, ledger.Posting{
			Account: ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/B"},
			Delta:   b.Mul(sign), RefType: refType, RefID: refID.String(), CreatedBy: userID,
		})
	}
	return ledger.Post(ctx, tx, postings...)
}

// listGradings is the web monitoring view (grading is entered on mobile): the
// day's grading records — inspected qty, A/B/reject split, yield %, whether a
// video backs it, who graded it, and the corrected flag — alongside each item's
// current learned wastage % (FR-GRD-06) so a supervisor sees entry and the
// intelligence it feeds in one place. The day is the stock-in's fulfilment date.
func listGradings(d modules.Deps) http.HandlerFunc {
	type row struct {
		ID           uuid.UUID  `json:"id"`
		ItemID       uuid.UUID  `json:"itemId"`
		NameEn       string     `json:"nameEn"`
		NameHi       string     `json:"nameHi"`
		Inspected    string     `json:"inspected"`
		GradeA       string     `json:"gradeA"`
		GradeB       string     `json:"gradeB"`
		Reject       string     `json:"reject"`
		YieldPct     *string    `json:"yieldPct"`
		LearnedPct   *string    `json:"learnedPct"`
		HasVideo     bool       `json:"hasVideo"`
		VideoMediaID *uuid.UUID `json:"videoMediaId"`
		Grader       *string    `json:"grader"`
		Status       string     `json:"status"`
		GradedAt     time.Time  `json:"gradedAt"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		f := modules.ParseDateFilter(r)
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gradings load failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT g.id, g.item_id, i.name_en, i.name_hi,
			       trim_scale(si.qty)::text,
			       trim_scale(g.grade_a_qty)::text, trim_scale(g.grade_b_qty)::text, trim_scale(g.reject_qty)::text,
			       trim_scale(ROUND(100 * (g.grade_a_qty + g.grade_b_qty) / NULLIF(si.qty, 0), 2))::text,
			       trim_scale(i.wastage_pct_learned)::text,
			       g.video_media_id IS NOT NULL, g.video_media_id,
			       u.name, g.status, g.graded_at
			FROM grading_records g
			JOIN stock_ins si ON si.tenant_id = g.tenant_id AND si.id = g.stock_in_id
			JOIN items i ON i.tenant_id = g.tenant_id AND i.id = g.item_id
			LEFT JOIN users u ON u.tenant_id = g.tenant_id AND u.id = g.grader_id
			WHERE g.tenant_id = current_tenant()
			  AND ($1 = '' OR si.fulfilment_date >= $1::date)
			  AND ($2 = '' OR si.fulfilment_date <= $2::date)
			ORDER BY si.fulfilment_date DESC, g.graded_at DESC, i.name_en`, f.From, f.To)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gradings load failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var g row
			if err := rows.Scan(&g.ID, &g.ItemID, &g.NameEn, &g.NameHi, &g.Inspected,
				&g.GradeA, &g.GradeB, &g.Reject, &g.YieldPct, &g.LearnedPct,
				&g.HasVideo, &g.VideoMediaID, &g.Grader, &g.Status, &g.GradedAt); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "gradings load failed")
				return
			}
			out = append(out, g)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"gradings": out})
	}
}

// correctGrading: same-day, by reversal entries referencing the corrected
// record — append-only semantics hold (FR-GRD-08).
func correctGrading(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		gradingID, err := uuid.Parse(chi.URLParam(r, "gradingID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid grading id")
			return
		}
		var req gradeInput
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid correction")
			return
		}
		a, b, rej, err := parseGrades(req)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		defer tx.Rollback(ctx)

		var stockInID, itemID uuid.UUID
		var oldA, oldB, oldRej dec.D
		var oldVideo *uuid.UUID
		var gradedAt time.Time
		var status string
		if err := tx.QueryRow(ctx, `
			SELECT stock_in_id, item_id, grade_a_qty, grade_b_qty, reject_qty, video_media_id, graded_at, status
			FROM grading_records WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`,
			gradingID).Scan(&stockInID, &itemID, &oldA, &oldB, &oldRej, &oldVideo, &gradedAt, &status); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "grading not found")
			return
		}
		if status != "active" {
			httpapi.WriteError(w, http.StatusConflict, "this record was already corrected")
			return
		}
		if time.Since(gradedAt) > 24*time.Hour || gradedAt.Day() != time.Now().Day() {
			httpapi.WriteError(w, http.StatusConflict, "corrections are same-day only")
			return
		}
		inspected := oldA.Add(oldB).Add(oldRej)
		if !a.Add(b).Add(rej).Equal(inspected) {
			httpapi.WriteError(w, http.StatusBadRequest, "corrected quantities must sum to the inspected "+inspected.String())
			return
		}
		video := oldVideo
		if req.Video != nil {
			video = req.Video
		}
		if rej.IsPositive() && (video == nil || !mediaExists(ctx, tx, *video, "wastage_video")) {
			httpapi.WriteError(w, http.StatusBadRequest, "reject quantity requires wastage video evidence")
			return
		}

		// Reverse the original, apply the new — both as fresh entries.
		if err := postGradeMovements(ctx, tx, caller.UserID, itemID, gradingID, inspected, oldA, oldB, true); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		newID := uuid.New()
		if _, err := tx.Exec(ctx, `
			UPDATE grading_records SET status = 'corrected' WHERE tenant_id = current_tenant() AND id = $1`,
			gradingID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO grading_records (tenant_id, id, stock_in_id, item_id, grade_a_qty, grade_b_qty, reject_qty, video_media_id, grader_id, corrected_of_id)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
			newID, stockInID, itemID, a, b, rej, video, caller.UserID, gradingID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if err := postGradeMovements(ctx, tx, caller.UserID, itemID, newID, inspected, a, b, false); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		// Wastage record delta for the reject change.
		if !rej.Equal(oldRej) {
			if _, err := tx.Exec(ctx, `
				INSERT INTO wastage_records (tenant_id, id, source, ref_id, item_id, qty, media_id)
				VALUES (current_tenant(), $1, 'grading', $2, $3, $4, $5)`,
				uuid.New(), newID, itemID, rej.Sub(oldRej), video); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
				return
			}
		}
		if err := audit.Record(ctx, tx, caller.UserID, "grading.corrected", "grading_record", gradingID.String(),
			map[string]any{"a": oldA.String(), "b": oldB.String(), "reject": oldRej.String()},
			map[string]any{"a": a.String(), "b": b.String(), "reject": rej.String(), "newRecord": newID}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"id": newID})
	}
}

func mediaExists(ctx context.Context, tx pgx.Tx, id uuid.UUID, kind string) bool {
	var ok bool
	err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM media_assets
		WHERE tenant_id = current_tenant() AND id = $1 AND kind = $2)`, id, kind).Scan(&ok)
	return err == nil && ok
}

func wastageLearning(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "load failed")
			return
		}
		defer tx.Rollback(r.Context())

		var learned *string
		var learnedAt *time.Time
		var window int
		if err := tx.QueryRow(r.Context(), `
			SELECT trim_scale(i.wastage_pct_learned)::text, i.wastage_learned_at,
			       COALESCE(NULLIF((t.config ->> 'wastage_window_days')::int, 0), 30)
			FROM items i, tenants t
			WHERE i.tenant_id = current_tenant() AND i.id = $1 AND t.id = current_tenant()`,
			itemID).Scan(&learned, &learnedAt, &window); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "item not found")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"learnedPct": learned, "windowDays": window, "computedAt": learnedAt,
		})
	}
}

// triggerLearn runs the learning computation on demand (staging/dev per test
// plan 2.4; the worker cron calls the same function nightly).
func triggerLearn(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		updated, err := Learn(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "learning run failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"itemsUpdated": updated})
	}
}

// Learn implements FR-GRD-06 for the current tenant: per item, the rolling
// average over active days of daily ratio = 100 x (1 - grading_yield x
// packing_yield), each stage's yield over its own input. Days without activity
// in EITHER stage are excluded (Q-13). A stage idle on an otherwise-active day
// contributes yield 1 — the SRS leaves this undefined for split-day
// grading/packing; treating the missing stage as lossless is the conservative
// reading (flagged to the client in the doc review).
func Learn(ctx context.Context, pool *pgxpool.Pool) (int, error) {
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)

	var window int
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(NULLIF((config ->> 'wastage_window_days')::int, 0), 30)
		FROM tenants WHERE id = current_tenant()`).Scan(&window); err != nil {
		return 0, err
	}
	if window < 7 {
		window = 7
	}
	if window > 90 {
		window = 90
	}

	// Grading and packing stages, each aggregated per item per day over its own
	// input, then FULL OUTER JOINed so a day active in either stage contributes;
	// the idle stage's yield defaults to 1 (lossless). Days with no activity in
	// either stage never appear, so they are excluded from the average.
	rows, err := tx.Query(ctx, `
		WITH grading AS (
			SELECT item_id, graded_at::date AS day,
			       SUM(grade_a_qty + grade_b_qty) AS good,
			       SUM(grade_a_qty + grade_b_qty + reject_qty) AS input
			FROM grading_records
			WHERE tenant_id = current_tenant() AND status = 'active'
			  AND graded_at >= now() - make_interval(days => $1)
			GROUP BY item_id, graded_at::date
			HAVING SUM(grade_a_qty + grade_b_qty + reject_qty) > 0
		), packing AS (
			SELECT wol.item_id, pr.ts::date AS day,
			       SUM(pr.good_qty) AS good, SUM(pr.input_qty) AS input
			FROM packing_records pr
			JOIN work_order_lines wol
			  ON wol.tenant_id = pr.tenant_id AND wol.id = pr.work_order_line_id
			WHERE pr.tenant_id = current_tenant()
			  AND pr.ts >= now() - make_interval(days => $1)
			GROUP BY wol.item_id, pr.ts::date
			HAVING SUM(pr.input_qty) > 0
		), daily AS (
			SELECT COALESCE(g.item_id, p.item_id) AS item_id,
			       COALESCE(g.good / NULLIF(g.input, 0), 1) AS grading_yield,
			       COALESCE(p.good / NULLIF(p.input, 0), 1) AS packing_yield
			FROM grading g
			FULL OUTER JOIN packing p ON p.item_id = g.item_id AND p.day = g.day
		)
		SELECT item_id, AVG(100 * (1 - grading_yield * packing_yield))
		FROM daily
		GROUP BY item_id`, window)
	if err != nil {
		return 0, err
	}
	type upd struct {
		itemID  uuid.UUID
		learned dec.D
	}
	var updates []upd
	for rows.Next() {
		var u upd
		if err := rows.Scan(&u.itemID, &u.learned); err != nil {
			rows.Close()
			return 0, err
		}
		updates = append(updates, u)
	}
	rows.Close()

	for _, u := range updates {
		if _, err := tx.Exec(ctx, `
			UPDATE items SET wastage_pct_learned = $2, wastage_learned_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`,
			u.itemID, dec.Qty(u.learned)); err != nil {
			return 0, err
		}
	}
	return len(updates), tx.Commit(ctx)
}
