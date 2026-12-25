package modules

import (
	"net/http"
	"time"
)

// DateFilter is a resolved date scoping for a list or report endpoint.
//
// From/To are inclusive yyyy-mm-dd bounds. An empty string means "open" on that
// side, so a fully-empty filter means all-time. This lets one endpoint serve the
// admin's global date control (a single day, an explicit range, or all-time)
// while still honouring the legacy single `date` param the mobile app sends.
//
// SQL usage keeps the empty-string sentinel legible and index-friendly:
//
//	WHERE ($1 = '' OR col >= $1::date)
//	  AND ($2 = '' OR col <= $2::date)
//
// bound with (f.From, f.To).
type DateFilter struct {
	From string
	To   string
}

// ParseDateFilter resolves date scoping from the request, in priority order:
//
//   - ?from=&to=  — an explicit inclusive range; either side may be omitted for
//     an open bound.
//   - ?date=      — a single day (From==To==date); the shape older callers and
//     the mobile app still send.
//   - neither     — all-time (both bounds open).
//
// Malformed dates are treated as absent (they widen the window rather than
// error), so a caller that genuinely requires a day should check f.IsAllTime.
func ParseDateFilter(r *http.Request) DateFilter {
	q := r.URL.Query()
	from := validISODate(q.Get("from"))
	to := validISODate(q.Get("to"))
	if from != "" || to != "" {
		return DateFilter{From: from, To: to}
	}
	if d := validISODate(q.Get("date")); d != "" {
		return DateFilter{From: d, To: d}
	}
	return DateFilter{}
}

// IsAllTime reports whether no date bound is applied.
func (f DateFilter) IsAllTime() bool { return f.From == "" && f.To == "" }

func validISODate(s string) string {
	if s == "" {
		return ""
	}
	if _, err := time.Parse("2006-01-02", s); err != nil {
		return ""
	}
	return s
}
