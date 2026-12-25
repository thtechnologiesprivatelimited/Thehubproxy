package httpapi

import (
	"encoding/csv"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// Admin analytics read surface (/v1/admin/analytics/*), gated by the existing
// internal token. Trend endpoints read the daily_metrics rollup (fast); "right
// now" endpoints run live aggregate queries. Every list/series endpoint accepts
// ?format=csv for export.

// dateRange parses ?from=&to= (YYYY-MM-DD), defaulting to the last 30 days.
func dateRange(r *http.Request) (from, to time.Time) {
	to = dayUTC(time.Now())
	from = to.AddDate(0, 0, -29)
	q := r.URL.Query()
	if v := q.Get("from"); v != "" {
		if t, err := time.Parse("2006-01-02", v); err == nil {
			from = t
		}
	}
	if v := q.Get("to"); v != "" {
		if t, err := time.Parse("2006-01-02", v); err == nil {
			to = t
		}
	}
	return from, to
}

func wantsCSV(r *http.Request) bool { return r.URL.Query().Get("format") == "csv" }

func writeCSV(w http.ResponseWriter, filename string, header []string, rows [][]string) {
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", "attachment; filename=\""+filename+"\"")
	cw := csv.NewWriter(w)
	_ = cw.Write(header)
	for _, row := range rows {
		_ = cw.Write(row)
	}
	cw.Flush()
}

func i64(v int64) string { return strconv.FormatInt(v, 10) }

func pct(part, whole int64) float64 {
	if whole == 0 {
		return 0
	}
	return float64(part) / float64(whole) * 100
}

// handleAnalyticsOverview powers the "every morning" headline cards: a live
// snapshot blending activity, plan mix, storage margin, the share loop, and the
// activation funnel.
func (d *Deps) handleAnalyticsOverview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	today := dayUTC(time.Now())

	dau, _ := d.St.Q.CountActiveSince(ctx, today)
	wau, _ := d.St.Q.CountActiveSince(ctx, today.AddDate(0, 0, -6))
	mau, _ := d.St.Q.CountActiveSince(ctx, today.AddDate(0, 0, -29))

	var premium, free, totalActive int64
	if dist, err := d.St.Q.PlanDistribution(ctx); err == nil {
		for _, p := range dist {
			totalActive += p.Users
			switch p.Plan {
			case "premium":
				premium += p.Users
			default:
				free += p.Users
			}
		}
	}

	st, _ := d.St.Q.StorageTotals(ctx)
	share, _ := d.St.Q.ShareLoopTotals(ctx)
	funnel, _ := d.St.Q.ActivationFunnelTotals(ctx)
	ref, _ := d.St.Q.ReferralTotals(ctx)

	dedupPct := 0.0
	if st.LogicalBytes > 0 {
		dedupPct = (1 - float64(st.PhysicalBytes)/float64(st.LogicalBytes)) * 100
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"users": map[string]any{
			"dau": dau, "wau": wau, "mau": mau,
			"stickiness_pct": pct(dau, mau),
			"total_active":   totalActive,
			"premium":        premium, "free": free,
			"premium_pct": pct(premium, totalActive),
		},
		"storage": map[string]any{
			"physical_bytes":    st.PhysicalBytes,
			"logical_bytes":     st.LogicalBytes,
			"dedup_savings_pct": dedupPct,
		},
		"share_loop": map[string]any{
			"views": share.Views, "downloads": share.Downloads, "saves": share.Saves,
			"save_rate_pct": pct(share.Saves, share.Views),
		},
		"activation": map[string]any{
			"signups":        funnel.Signups,
			"ever_uploaded":  funnel.EverUploaded,
			"activated_24h":  funnel.Activated24h,
			"ever_shared":    funnel.EverShared,
			"ever_messaged":  funnel.EverMessaged,
			"activation_pct": pct(funnel.Activated24h, funnel.Signups),
		},
		"referrals": map[string]any{"count": ref.Referrals, "reward_bytes": ref.RewardBytes},
	})
}

// tsFields is the flat scalar set exposed per day (charts + CSV). Nested
// by-kind/by-method breakdowns ride along in the JSON response untouched.
var tsFields = []string{
	"dau", "signups", "activated", "uploads_count", "uploads_bytes",
	"downloads_count", "downloads_bytes", "shares_created", "messages_sent",
	"cumulative_physical_bytes", "cumulative_logical_bytes",
}

// handleAnalyticsTimeseries returns the per-day rollup rows in [from,to].
func (d *Deps) handleAnalyticsTimeseries(w http.ResponseWriter, r *http.Request) {
	from, to := dateRange(r)
	rows, err := d.St.Q.GetDailyMetricsRange(r.Context(), db.GetDailyMetricsRangeParams{Day: from, Day_2: to})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load metrics")
		return
	}
	type dayRow struct {
		Day  string         `json:"day"`
		Data map[string]any `json:"data"`
	}
	out := make([]dayRow, 0, len(rows))
	for _, row := range rows {
		m := map[string]any{}
		_ = json.Unmarshal(row.Data, &m)
		out = append(out, dayRow{Day: row.Day.Format("2006-01-02"), Data: m})
	}

	if wantsCSV(r) {
		header := append([]string{"day"}, tsFields...)
		csvRows := make([][]string, 0, len(out))
		for _, row := range out {
			rec := []string{row.Day}
			for _, f := range tsFields {
				rec = append(rec, numToStr(row.Data[f]))
			}
			csvRows = append(csvRows, rec)
		}
		writeCSV(w, "bytebox-timeseries.csv", header, csvRows)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"series": out})
}

// numToStr renders a JSON number (which unmarshals to float64) without a
// trailing ".0" for whole values, for tidy CSV cells.
func numToStr(v any) string {
	switch n := v.(type) {
	case float64:
		if n == float64(int64(n)) {
			return strconv.FormatInt(int64(n), 10)
		}
		return strconv.FormatFloat(n, 'f', -1, 64)
	case nil:
		return "0"
	default:
		b, _ := json.Marshal(n)
		return string(b)
	}
}

// handleAnalyticsStorage is the live storage + dedup + cost-input breakdown.
func (d *Deps) handleAnalyticsStorage(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	st, _ := d.St.Q.StorageTotals(ctx)
	recycle, _ := d.St.Q.RecycleOverhang(ctx)

	byPlan := []map[string]any{}
	if rows, err := d.St.Q.StorageByPlan(ctx); err == nil {
		for _, p := range rows {
			byPlan = append(byPlan, map[string]any{"plan": p.Plan, "users": p.Users, "bytes": p.Bytes})
		}
	}
	kinds := []map[string]any{}
	if rows, err := d.St.Q.FileKindTotals(ctx); err == nil {
		for _, k := range rows {
			kinds = append(kinds, map[string]any{"kind": k.Kind, "files": k.Files, "bytes": k.Bytes})
		}
	}
	dedupPct := 0.0
	if st.LogicalBytes > 0 {
		dedupPct = (1 - float64(st.PhysicalBytes)/float64(st.LogicalBytes)) * 100
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"physical_bytes":    st.PhysicalBytes,
		"logical_bytes":     st.LogicalBytes,
		"dedup_savings_pct": dedupPct,
		"recycle":           map[string]any{"bytes": recycle.Bytes, "files": recycle.Files},
		"by_plan":           byPlan,
		"by_kind":           kinds,
	})
}

// handleAnalyticsFiles: upload mix by kind (live) + most-downloaded files (window).
func (d *Deps) handleAnalyticsFiles(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	from, _ := dateRange(r)
	limit := int32(queryInt(r, "limit", 20))

	kinds := []map[string]any{}
	if rows, err := d.St.Q.FileKindTotals(ctx); err == nil {
		for _, k := range rows {
			kinds = append(kinds, map[string]any{"kind": k.Kind, "files": k.Files, "bytes": k.Bytes})
		}
	}
	top := []map[string]any{}
	if rows, err := d.St.Q.TopFilesByDownloads(ctx, db.TopFilesByDownloadsParams{CreatedAt: from, Limit: limit}); err == nil {
		for _, f := range rows {
			top = append(top, map[string]any{"file_id": f.FileID, "name": f.Name, "kind": f.Kind, "downloads": f.Downloads})
		}
	}
	if wantsCSV(r) {
		csvRows := make([][]string, 0, len(kinds))
		for _, k := range kinds {
			csvRows = append(csvRows, []string{k["kind"].(string), i64(k["files"].(int64)), i64(k["bytes"].(int64))})
		}
		writeCSV(w, "bytebox-files-by-kind.csv", []string{"kind", "files", "bytes"}, csvRows)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"by_kind": kinds, "top_downloaded": top})
}

// handleAnalyticsTopUsers: resource-consumer leaderboards with drill-down rows.
// ?metric=storage (live, default) | downloads (event window).
func (d *Deps) handleAnalyticsTopUsers(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	limit := int32(queryInt(r, "limit", 20))
	metric := r.URL.Query().Get("metric")

	if metric == "downloads" {
		from, _ := dateRange(r)
		rows, err := d.St.Q.TopUsersByDownloadBytes(ctx, db.TopUsersByDownloadBytesParams{CreatedAt: from, Limit: limit})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not load top users")
			return
		}
		out := make([]map[string]any, 0, len(rows))
		for _, u := range rows {
			out = append(out, map[string]any{
				"id": u.ID, "display_name": u.DisplayName, "email": u.Email,
				"plan": u.Plan, "bytes": u.Bytes, "downloads": u.Downloads,
			})
		}
		if wantsCSV(r) {
			csvRows := make([][]string, 0, len(rows))
			for _, u := range rows {
				csvRows = append(csvRows, []string{u.ID.String(), u.DisplayName, derefStr(u.Email), u.Plan, i64(u.Bytes), i64(u.Downloads)})
			}
			writeCSV(w, "bytebox-top-users-downloads.csv", []string{"id", "name", "email", "plan", "bytes", "downloads"}, csvRows)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"metric": "downloads", "users": out})
		return
	}

	rows, err := d.St.Q.TopUsersByStorage(ctx, limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load top users")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, u := range rows {
		out = append(out, map[string]any{
			"id": u.ID, "display_name": u.DisplayName, "email": u.Email, "plan": u.Plan,
			"used_bytes": u.UsedBytes, "created_at": u.CreatedAt, "last_active_at": u.LastActiveAt,
		})
	}
	if wantsCSV(r) {
		csvRows := make([][]string, 0, len(rows))
		for _, u := range rows {
			csvRows = append(csvRows, []string{u.ID.String(), u.DisplayName, derefStr(u.Email), u.Plan, i64(u.UsedBytes)})
		}
		writeCSV(w, "bytebox-top-users-storage.csv", []string{"id", "name", "email", "plan", "used_bytes"}, csvRows)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"metric": "storage", "users": out})
}

// handleAnalyticsFunnel returns the derived activation funnel totals.
func (d *Deps) handleAnalyticsFunnel(w http.ResponseWriter, r *http.Request) {
	f, err := d.St.Q.ActivationFunnelTotals(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load funnel")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"stages": []map[string]any{
			{"key": "signup", "label": "Signed up", "count": f.Signups},
			{"key": "uploaded", "label": "Uploaded a file", "count": f.EverUploaded},
			{"key": "activated", "label": "Activated (≤24h)", "count": f.Activated24h},
			{"key": "shared", "label": "Created a share", "count": f.EverShared},
			{"key": "messaged", "label": "Sent a message", "count": f.EverMessaged},
		},
	})
}

// handleAnalyticsUpgradeFunnel: the revenue-intent funnel from client events —
// distinct users who viewed pricing → selected a plan → tapped Start Premium.
func (d *Deps) handleAnalyticsUpgradeFunnel(w http.ResponseWriter, r *http.Request) {
	from, _ := dateRange(r)
	f, err := d.St.Q.UpgradeFunnel(r.Context(), from)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load funnel")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"stages": []map[string]any{
			{"key": "viewed", "label": "Viewed pricing", "count": f.Viewed},
			{"key": "selected", "label": "Selected a plan", "count": f.Selected},
			{"key": "started", "label": "Tapped Start Premium", "count": f.Started},
		},
	})
}

// handleAnalyticsFeatureAdoption: share of active users who reached each feature
// in the window — what's loved vs ignored (drives improve/cut decisions).
func (d *Deps) handleAnalyticsFeatureAdoption(w http.ResponseWriter, r *http.Request) {
	from, _ := dateRange(r)
	a, err := d.St.Q.FeatureAdoption(r.Context(), db.FeatureAdoptionParams{Day: from, Since: from})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load adoption")
		return
	}
	feat := func(label string, used int64) map[string]any {
		return map[string]any{"feature": label, "users": used, "pct": pct(used, a.ActiveUsers)}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"active_users": a.ActiveUsers,
		"features": []map[string]any{
			feat("Upload", a.Uploaded),
			feat("Backup", a.Backup),
			feat("Chat", a.Chat),
			feat("Search", a.Search),
			feat("Share", a.Shared),
			feat("Byte AI", a.Byteai),
		},
	})
}

// handleAnalyticsEvents is the generic client-event view. Without ?name it
// returns counts per event name (what users are doing); with ?name=&prop= it
// returns the distribution of that prop's values (e.g. pricing.viewed by source,
// upload.started by source). Window via ?from.
func (d *Deps) handleAnalyticsEvents(w http.ResponseWriter, r *http.Request) {
	from, _ := dateRange(r)
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	prop := strings.TrimSpace(r.URL.Query().Get("prop"))

	if name != "" && prop != "" {
		rows, err := d.St.Q.EventPropCounts(r.Context(), db.EventPropCountsParams{Prop: prop, Name: name, Since: from})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not load event breakdown")
			return
		}
		out := make([]map[string]any, 0, len(rows))
		for _, b := range rows {
			out = append(out, map[string]any{"value": b.Value, "count": b.Count})
		}
		writeJSON(w, http.StatusOK, map[string]any{"name": name, "prop": prop, "breakdown": out})
		return
	}

	rows, err := d.St.Q.EventCounts(r.Context(), from)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load events")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, e := range rows {
		out = append(out, map[string]any{"name": e.Name, "count": e.Count})
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": out})
}

// handleAnalyticsSystem: cheap operational health — pending transcodes/uploads
// and the storage waiting on GC. The CPU-bound transcode worker is the bottleneck.
func (d *Deps) handleAnalyticsSystem(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var processing, uploading int64
	_ = d.Pool.QueryRow(ctx, `SELECT count(*) FROM files WHERE status = 'processing'`).Scan(&processing)
	_ = d.Pool.QueryRow(ctx, `SELECT count(*) FROM files WHERE status = 'uploading'`).Scan(&uploading)
	recycle, _ := d.St.Q.RecycleOverhang(ctx)
	writeJSON(w, http.StatusOK, map[string]any{
		"transcode_processing": processing,
		"uploads_in_flight":    uploading,
		"recycle_pending_gc":   map[string]any{"bytes": recycle.Bytes, "files": recycle.Files},
	})
}

func derefStr(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
