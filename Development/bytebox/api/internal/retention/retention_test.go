package retention

import (
	"testing"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// clampConfig is the last line of defence between an operator typo and a
// runaway sweep: an inverted min/max makes the SQL roll next_push_at into the
// past, which turns the ticker into a hot loop re-pushing the same users every
// two minutes. These cases lock that behaviour down.
func TestClampConfig(t *testing.T) {
	base := db.AppConfig{
		RetentionMinMinutes: 60,
		RetentionMaxMinutes: 180,
		RetentionDailyCap:   8,
		RetentionQuietStart: 23,
		RetentionQuietEnd:   8,
		RetentionTimezone:   "Asia/Kolkata",
	}

	t.Run("valid config passes through untouched", func(t *testing.T) {
		p := clampConfig(base)
		if p.minMinutes != 60 || p.maxMinutes != 180 || p.dailyCap != 8 {
			t.Fatalf("cadence altered: %+v", p)
		}
		if p.quietStart != 23 || p.quietEnd != 8 || p.timezone != "Asia/Kolkata" {
			t.Fatalf("quiet window altered: %+v", p)
		}
	})

	t.Run("inverted range is flattened, never negative", func(t *testing.T) {
		c := base
		c.RetentionMinMinutes, c.RetentionMaxMinutes = 180, 60
		p := clampConfig(c)
		if p.maxMinutes < p.minMinutes {
			t.Fatalf("max still below min: %+v", p)
		}
	})

	t.Run("zero and negative gaps floor at one minute", func(t *testing.T) {
		for _, v := range []int32{0, -1, -9999} {
			c := base
			c.RetentionMinMinutes, c.RetentionMaxMinutes = v, v
			p := clampConfig(c)
			if p.minMinutes < 1 || p.maxMinutes < p.minMinutes {
				t.Fatalf("min=%d produced %+v", v, p)
			}
		}
	})

	t.Run("daily cap floors at one", func(t *testing.T) {
		c := base
		c.RetentionDailyCap = 0
		if p := clampConfig(c); p.dailyCap != 1 {
			t.Fatalf("cap = %d, want 1", p.dailyCap)
		}
	})

	t.Run("out-of-range quiet hours disable the window", func(t *testing.T) {
		for _, hours := range [][2]int32{{-1, 8}, {23, 24}, {99, 99}} {
			c := base
			c.RetentionQuietStart, c.RetentionQuietEnd = hours[0], hours[1]
			p := clampConfig(c)
			// start == end is the SQL helper's "no quiet window" signal.
			if p.quietStart != p.quietEnd {
				t.Fatalf("quiet %v left enabled as %d..%d", hours, p.quietStart, p.quietEnd)
			}
		}
	})

	t.Run("unknown or empty timezone falls back to UTC", func(t *testing.T) {
		for _, tz := range []string{"", "Mars/Olympus", "not a zone"} {
			c := base
			c.RetentionTimezone = tz
			if p := clampConfig(c); p.timezone != "UTC" {
				t.Fatalf("tz %q -> %q, want UTC", tz, p.timezone)
			}
		}
	})
}

// The claim query indexes into this pool modulo its length, so an empty pool
// would panic on send and a shrinking pool must stay safe.
func TestVariantPool(t *testing.T) {
	if len(variants) == 0 {
		t.Fatal("copy pool is empty")
	}
	seen := map[string]bool{}
	for i, v := range variants {
		if v.Title == "" || v.Body == "" {
			t.Fatalf("variant %d has an empty field: %+v", i, v)
		}
		if seen[v.Title] {
			t.Fatalf("duplicate title at %d: %q", i, v.Title)
		}
		seen[v.Title] = true
	}
}
