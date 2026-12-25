package modules

import (
	"net/http/httptest"
	"testing"
)

func TestParseDateFilter(t *testing.T) {
	cases := []struct {
		name     string
		query    string
		wantFrom string
		wantTo   string
		wantAll  bool
	}{
		{"empty is all-time", "", "", "", true},
		{"single date is that day", "date=2026-07-27", "2026-07-27", "2026-07-27", false},
		{"explicit range", "from=2026-07-01&to=2026-07-27", "2026-07-01", "2026-07-27", false},
		{"from only leaves end open", "from=2026-07-01", "2026-07-01", "", false},
		{"to only leaves start open", "to=2026-07-27", "", "2026-07-27", false},
		{"range wins over legacy date", "date=2026-07-27&from=2026-07-01&to=2026-07-10", "2026-07-01", "2026-07-10", false},
		{"malformed date widens to all-time", "date=notadate", "", "", true},
		{"malformed from is dropped but valid to kept", "from=xx&to=2026-07-27", "", "2026-07-27", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/x?"+tc.query, nil)
			f := ParseDateFilter(r)
			if f.From != tc.wantFrom || f.To != tc.wantTo {
				t.Fatalf("ParseDateFilter(%q) = {From:%q To:%q}, want {From:%q To:%q}",
					tc.query, f.From, f.To, tc.wantFrom, tc.wantTo)
			}
			if f.IsAllTime() != tc.wantAll {
				t.Fatalf("ParseDateFilter(%q).IsAllTime() = %v, want %v", tc.query, f.IsAllTime(), tc.wantAll)
			}
		})
	}
}
