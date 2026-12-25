package httpapi

import (
	"net/http"
	"strconv"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// daysParam reads ?days=N, clamped to something a dashboard query can serve.
// 90 is the ceiling because events are pruned at 90 days, so a longer window
// silently returns a partial answer rather than an error.
func daysParam(r *http.Request, def int32) int32 {
	v, err := strconv.Atoi(r.URL.Query().Get("days"))
	if err != nil || v <= 0 {
		return def
	}
	if v > 90 {
		return 90
	}
	return int32(v)
}

// rate is a percentage helper that reports null rather than 0 for an empty
// denominator. A cohort with no users has no retention rate; showing 0.0% would
// read as "nobody came back" when the truth is "nobody was measured".
func rate(part, whole int64) *float64 {
	if whole == 0 {
		return nil
	}
	v := float64(part) * 100 / float64(whole)
	v = float64(int(v*10+0.5)) / 10
	return &v
}

// handleAnalyticsCohorts is the retention curve: signup week by day-offset
// buckets. This is the single number that says whether retention work landed.
//
// `age_days` ships with every row on purpose. A cohort that signed up three days
// ago cannot have a D8-14 figure, and without the age a reader sees 0.0% and
// concludes the product collapsed. The client should grey out any bucket the
// cohort has not aged into.
func (d *Deps) handleAnalyticsCohorts(w http.ResponseWriter, r *http.Request) {
	rows, err := d.St.Q.CohortRetention(r.Context(), daysParam(r, 60))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load cohorts")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, c := range rows {
		out = append(out, map[string]any{
			"week": c.Week.Format("2006-01-02"), "cohort": c.Cohort, "age_days": c.AgeDays,
			"d1": rate(c.D1, c.Cohort), "d2_3": rate(c.D23, c.Cohort),
			"d4_7": rate(c.D47, c.Cohort), "d8_14": rate(c.D814, c.Cohort),
			"d15_30": rate(c.D1530, c.Cohort),
			"counts": map[string]any{
				"d1": c.D1, "d2_3": c.D23, "d4_7": c.D47, "d8_14": c.D814, "d15_30": c.D1530,
			},
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"cohorts": out})
}

// handleAnalyticsRetention bundles the three reads that answer "how are users
// doing" without needing three round trips: the new-vs-returning DAU split, the
// lifetime active-day distribution, and the measured retention levers.
//
// The new/returning split matters more than DAU itself. Fast acquisition can
// hold DAU up while every one of those sessions is a first-and-last open.
func (d *Deps) handleAnalyticsRetention(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	days := daysParam(r, 30)

	dau, err := d.St.Q.DauNewVsReturning(ctx, days)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load dau")
		return
	}
	series := make([]map[string]any, 0, len(dau))
	for _, p := range dau {
		series = append(series, map[string]any{
			"day": p.Day.Format("2006-01-02"), "dau": p.Dau,
			"new": p.NewUsers, "returning": p.ReturningUsers,
		})
	}

	dist, err := d.St.Q.ActiveDayDistribution(ctx)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load distribution")
		return
	}
	var totalUsers int64
	for _, b := range dist {
		totalUsers += b.Users
	}
	buckets := make([]map[string]any, 0, len(dist))
	for _, b := range dist {
		buckets = append(buckets, map[string]any{
			"bucket": b.Bucket, "users": b.Users, "pct": rate(b.Users, totalUsers),
		})
	}

	lv, err := d.St.Q.RetentionLevers(ctx)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load levers")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"dau":           series,
		"active_days":   buckets,
		"levers_cohort": lv.Cohort,
		// Each lever is "share of this group that came back at least once".
		// Ordered so the biggest gap reads first.
		"levers": []map[string]any{
			{"key": "channels", "label": "In 2+ channels", "users": lv.MultiChannel,
				"returned_pct": rate(lv.MultiChannelReturned, lv.MultiChannel),
				"vs_label":     "In 1 channel", "vs_users": lv.OneChannel,
				"vs_returned_pct": rate(lv.OneChannelReturned, lv.OneChannel)},
			{"key": "upload", "label": "Uploaded a file", "users": lv.Uploaded,
				"returned_pct": rate(lv.UploadedReturned, lv.Uploaded),
				"vs_label":     "Never uploaded", "vs_users": lv.NotUploaded,
				"vs_returned_pct": rate(lv.NotUploadedReturned, lv.NotUploaded)},
			{"key": "push", "label": "Has push enabled", "users": lv.HasToken,
				"returned_pct": rate(lv.HasTokenReturned, lv.HasToken),
				"vs_label":     "No push", "vs_users": lv.NoToken,
				"vs_returned_pct": rate(lv.NoTokenReturned, lv.NoToken)},
		},
	})
}

// handleAnalyticsPush reports the notification rail: how much of the base can be
// reached at all, how much load they carry, and the open rate per rail.
func (d *Deps) handleAnalyticsPush(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, err := d.St.Q.PushPerformance(ctx)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load push stats")
		return
	}
	rows, err := d.St.Q.PushOpenRate(ctx, daysParam(r, 14))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load open rates")
		return
	}
	series := make([]map[string]any, 0, len(rows))
	for _, o := range rows {
		series = append(series, map[string]any{
			"day": o.Day.Format("2006-01-02"), "rail": o.Rail,
			"sent": o.Sent, "opened": o.Opened, "open_pct": rate(o.Opened, o.Sent),
		})
	}
	// Per RECIPIENT, not per reachable user. Channel fan-out writes an inbox row
	// for every member, while `reachable` counts only the minority who also have
	// a live push token, so the old denominator reported ~5x the real load.
	var perUser *float64
	if p.NotifiedUsers24h > 0 {
		v := float64(p.Notifications24h) / float64(p.NotifiedUsers24h)
		v = float64(int(v*10+0.5)) / 10
		perUser = &v
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"active_users":       p.ActiveUsers,
		"reachable":          p.Reachable,
		"reach_pct":          rate(p.Reachable, p.ActiveUsers),
		"tokens_active_7d":   p.TokensActive7d,
		"tokens_added_24h":   p.TokensAdded24h,
		"notifications_24h":  p.Notifications24h,
		"notified_users_24h": p.NotifiedUsers24h,
		"read_pct_24h":       rate(p.NotificationsRead24h, p.Notifications24h),
		"per_recipient_24h":  perUser,
		"opted_out":          p.OptedOut,
		"muted_memberships":  p.MutedMemberships,
		"open_rate":          series,
	})
}

// handleAnalyticsAds is the per-placement ad economy.
//
// It exists because AdMob cannot answer this. Revenue there is reported per ad
// unit, and all four units are shared across every placement, so the console can
// say what the app earned but never which placement earned it. OnPaidEvent
// carries the value of each individual impression, which is what makes eCPM per
// placement computable at all.
func (d *Deps) handleAnalyticsAds(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	days := daysParam(r, 30)

	rows, err := d.St.Q.AdPerformance(ctx, days)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load ad stats")
		return
	}
	placements := make([]map[string]any, 0, len(rows))
	var totalRevenue, totalImpressions, totalClicks int64
	for _, a := range rows {
		totalRevenue += a.RevenueMicros
		totalImpressions += a.Impressions
		totalClicks += a.Clicks
		placements = append(placements, map[string]any{
			"placement": a.Placement, "format": a.Format,
			"requested": a.Requested, "loaded": a.Loaded,
			"impressions": a.Impressions, "clicks": a.Clicks,
			"rewarded": a.Rewarded, "failed": a.Failed,
			"revenue_usd": microsToUSD(a.RevenueMicros),
			// Fill = did a request come back with an ad. Show = did a loaded ad
			// actually get displayed. They fail for different reasons and a
			// single "match rate" hides which one is broken.
			"fill_pct": rate(a.Loaded, a.Requested),
			"show_pct": rate(a.Impressions, a.Loaded),
			"ctr_pct":  rate(a.Clicks, a.Impressions),
			"ecpm_usd": ecpm(a.RevenueMicros, a.Impressions),
		})
	}

	daily, err := d.St.Q.AdRevenueDaily(ctx, days)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load ad revenue")
		return
	}
	series := make([]map[string]any, 0, len(daily))
	for _, dd := range daily {
		var arpdau *float64
		if dd.Dau > 0 {
			v := microsToUSD(dd.RevenueMicros) / float64(dd.Dau)
			v = float64(int(v*10000+0.5)) / 10000
			arpdau = &v
		}
		var perDau *float64
		if dd.Dau > 0 {
			v := float64(dd.Impressions) / float64(dd.Dau)
			v = float64(int(v*10+0.5)) / 10
			perDau = &v
		}
		series = append(series, map[string]any{
			"day": dd.Day.Format("2006-01-02"), "revenue_usd": microsToUSD(dd.RevenueMicros),
			"impressions": dd.Impressions, "clicks": dd.Clicks,
			"dau": dd.Dau, "users_shown_ads": dd.UsersShownAds,
			"arpdau_usd": arpdau, "impressions_per_dau": perDau,
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"placements": placements,
		"daily":      series,
		"totals": map[string]any{
			"revenue_usd": microsToUSD(totalRevenue),
			"impressions": totalImpressions,
			"clicks":      totalClicks,
			"ctr_pct":     rate(totalClicks, totalImpressions),
			"ecpm_usd":    ecpm(totalRevenue, totalImpressions),
		},
	})
}

// microsToUSD converts AdMob's micros (1e-6 of the currency unit) to a rounded
// currency amount. OnPaidEvent also reports a currency code; ByteBox's AdMob
// account settles in USD, so a single unit is assumed rather than summing mixed
// currencies into a meaningless total.
func microsToUSD(micros int64) float64 {
	return float64(int(float64(micros)/1e6*10000+0.5)) / 10000
}

func ecpm(micros, impressions int64) *float64 {
	if impressions == 0 {
		return nil
	}
	v := microsToUSD(micros) / float64(impressions) * 1000
	v = float64(int(v*100+0.5)) / 100
	return &v
}

// handleAnalyticsEventProps is a generic drill-down: any recorded event name
// broken down by any prop. Saves adding a bespoke endpoint every time a new
// question comes up.
func (d *Deps) handleAnalyticsEventProps(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("name")
	prop := r.URL.Query().Get("prop")
	if name == "" || prop == "" {
		writeErr(w, http.StatusBadRequest, "invalid_request", "name and prop are required")
		return
	}
	from, _ := dateRange(r)
	rows, err := d.St.Q.EventPropCounts(r.Context(), db.EventPropCountsParams{
		Prop: prop, Name: name, Since: from,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load breakdown")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, v := range rows {
		out = append(out, map[string]any{"value": v.Value, "count": v.Count})
	}
	writeJSON(w, http.StatusOK, map[string]any{"name": name, "prop": prop, "values": out})
}
