package bar

import "testing"

func ptr(n int) *int { return &n }

// FR-BAR-01: the label states what one pack holds. Regression guard for the
// bug where the whole work-order-line target was printed on every label.
func TestPackSize(t *testing.T) {
	cases := []struct {
		name   string
		target string
		count  *int
		want   string
	}{
		{"the reported bug: 40 kg in 12 packs", "40", ptr(12), "3.3333333333333335"},
		{"clean division", "60", ptr(12), "5"},
		{"single pack is the whole target", "10", ptr(1), "10"},
		{"no pack count falls back to the target", "40", nil, "40"},
		{"zero pack count falls back rather than dividing by zero", "40", ptr(0), "40"},
		{"non-numeric target is passed through untouched", "n/a", ptr(4), "n/a"},
		{"fractional target", "2.5", ptr(5), "0.5"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := PackSize(c.target, c.count); got != c.want {
				t.Fatalf("PackSize(%q, %v) = %q, want %q", c.target, c.count, got, c.want)
			}
		})
	}
}
