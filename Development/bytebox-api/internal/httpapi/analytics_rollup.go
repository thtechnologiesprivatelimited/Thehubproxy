package httpapi

import (
	"context"
	"encoding/json"
	"time"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// Nightly analytics rollup. Computes one daily_metrics row per UTC day from the
// base tables + event log, so the admin dashboard reads fast pre-aggregated
// trends instead of scanning raw data on every request. Mirrors the janitor's
// in-process daily-ticker shape (no extra infra). Idempotent: re-running a day
// overwrites its row.

const eventRetention = 90 * 24 * time.Hour

// StartRollup runs the rollup once at boot, then every 6 hours. The frequent tick
// keeps "today" fresh; finalized past days are cheap to recompute and converge.
func (d *Deps) StartRollup(ctx context.Context) {
	go func() {
		d.runRollup(ctx)
		t := time.NewTicker(6 * time.Hour)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				d.runRollup(ctx)
			}
		}
	}()
}

func (d *Deps) runRollup(ctx context.Context) {
	today := dayUTC(time.Now())

	// First run on an empty table backfills the full history from the earliest
	// signup so trend charts aren't blank; subsequent runs only refresh the last
	// few days (cheap, catches late events + keeps today current).
	start := today.AddDate(0, 0, -2)
	var rows int64
	if err := d.Pool.QueryRow(ctx, `SELECT count(*) FROM daily_metrics`).Scan(&rows); err == nil && rows == 0 {
		var earliest *time.Time
		if err := d.Pool.QueryRow(ctx, `SELECT min(created_at) FROM users`).Scan(&earliest); err == nil && earliest != nil {
			start = dayUTC(*earliest)
		}
	}

	for day := start; !day.After(today); day = day.AddDate(0, 0, 1) {
		data, err := d.computeDay(ctx, day)
		if err != nil {
			d.Log.Warn("analytics: rollup day failed", "day", day.Format("2006-01-02"), "err", err)
			continue
		}
		raw, _ := json.Marshal(data)
		if err := d.St.Q.UpsertDailyMetric(ctx, db.UpsertDailyMetricParams{Day: day, Data: raw}); err != nil {
			d.Log.Warn("analytics: upsert daily_metrics failed", "day", day.Format("2006-01-02"), "err", err)
		}
	}

	// Keep the raw event log lean — aggregates are already persisted above.
	if err := d.St.Q.PruneEvents(ctx, time.Now().Add(-eventRetention)); err != nil {
		d.Log.Debug("analytics: prune events failed", "err", err)
	}
	d.Log.Info("analytics: rollup complete", "through", today.Format("2006-01-02"))
}

func dayUTC(t time.Time) time.Time {
	u := t.UTC()
	return time.Date(u.Year(), u.Month(), u.Day(), 0, 0, 0, 0, time.UTC)
}

// computeDay aggregates one UTC day into the metric map stored as JSONB. Cheap,
// index-backed queries over created_at / event ranges.
func (d *Deps) computeDay(ctx context.Context, day time.Time) (map[string]any, error) {
	lo := day
	hi := day.AddDate(0, 0, 1)
	m := map[string]any{}

	// DAU.
	var dau int64
	_ = d.Pool.QueryRow(ctx, `SELECT count(DISTINCT user_id) FROM user_activity_daily WHERE day = $1::date`, day).Scan(&dau)
	m["dau"] = dau

	// New signups + breakdown by primary (earliest) auth method.
	var signups int64
	_ = d.Pool.QueryRow(ctx, `SELECT count(*) FROM users WHERE created_at >= $1 AND created_at < $2`, lo, hi).Scan(&signups)
	m["signups"] = signups
	byMethod := map[string]int64{}
	if r, err := d.Pool.Query(ctx, `
		SELECT prov, count(*) FROM (
			SELECT u.id, (SELECT ai.provider FROM auth_identities ai WHERE ai.user_id = u.id ORDER BY ai.created_at LIMIT 1) AS prov
			FROM users u WHERE u.created_at >= $1 AND u.created_at < $2
		) s WHERE prov IS NOT NULL GROUP BY prov`, lo, hi); err == nil {
		defer r.Close()
		for r.Next() {
			var prov string
			var n int64
			if r.Scan(&prov, &n) == nil {
				byMethod[prov] = n
			}
		}
	}
	m["signups_by_method"] = byMethod

	// Activation: signed up this day and uploaded within 24h.
	var activated int64
	_ = d.Pool.QueryRow(ctx, `
		SELECT count(*) FROM users u
		WHERE u.created_at >= $1 AND u.created_at < $2
		  AND EXISTS (SELECT 1 FROM files f WHERE f.owner_id = u.id AND f.created_at <= u.created_at + INTERVAL '24 hours')`,
		lo, hi).Scan(&activated)
	m["activated"] = activated

	// Uploads by kind (count + bytes).
	uploads := map[string]map[string]int64{}
	var upCount, upBytes int64
	if r, err := d.Pool.Query(ctx, `
		SELECT kind, count(*), COALESCE(sum(size_bytes),0) FROM files
		WHERE created_at >= $1 AND created_at < $2 GROUP BY kind`, lo, hi); err == nil {
		defer r.Close()
		for r.Next() {
			var kind string
			var c, b int64
			if r.Scan(&kind, &c, &b) == nil {
				uploads[kind] = map[string]int64{"count": c, "bytes": b}
				upCount += c
				upBytes += b
			}
		}
	}
	m["uploads_by_kind"] = uploads
	m["uploads_count"] = upCount
	m["uploads_bytes"] = upBytes

	// Downloads by kind from the event log.
	downloads := map[string]map[string]int64{}
	var dlCount, dlBytes int64
	if r, err := d.Pool.Query(ctx, `
		SELECT props->>'kind', count(*), COALESCE(sum((props->>'bytes')::bigint),0) FROM events
		WHERE name = 'file.downloaded' AND created_at >= $1 AND created_at < $2 GROUP BY props->>'kind'`, lo, hi); err == nil {
		defer r.Close()
		for r.Next() {
			var kind *string
			var c, b int64
			if r.Scan(&kind, &c, &b) == nil {
				k := "other"
				if kind != nil {
					k = *kind
				}
				downloads[k] = map[string]int64{"count": c, "bytes": b}
				dlCount += c
				dlBytes += b
			}
		}
	}
	m["downloads_by_kind"] = downloads
	m["downloads_count"] = dlCount
	m["downloads_bytes"] = dlBytes

	// Shares created + messages sent.
	var shares, messages int64
	_ = d.Pool.QueryRow(ctx, `SELECT count(*) FROM shares WHERE created_at >= $1 AND created_at < $2`, lo, hi).Scan(&shares)
	_ = d.Pool.QueryRow(ctx, `SELECT count(*) FROM messages WHERE created_at >= $1 AND created_at < $2`, lo, hi).Scan(&messages)
	m["shares_created"] = shares
	m["messages_sent"] = messages

	// Cumulative storage as of end-of-day (growth curve). Ignores later deletes,
	// so it reads as bytes-ever-added — a fair, clearly-labeled growth proxy.
	var physical, logical int64
	_ = d.Pool.QueryRow(ctx, `SELECT COALESCE(sum(size_bytes),0) FROM blobs WHERE created_at < $1`, hi).Scan(&physical)
	_ = d.Pool.QueryRow(ctx, `SELECT COALESCE(sum(size_bytes),0) FROM files WHERE created_at < $1`, hi).Scan(&logical)
	m["cumulative_physical_bytes"] = physical
	m["cumulative_logical_bytes"] = logical

	return m, nil
}
