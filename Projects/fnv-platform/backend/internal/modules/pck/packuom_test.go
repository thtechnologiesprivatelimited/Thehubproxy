package pck

import (
	"math"
	"testing"
)

func TestPackInfo(t *testing.T) {
	cases := []struct {
		name      string
		conv      map[string]float64
		wantOK    bool
		wantKg    float64
		wantUnits int
		wantLabel string
	}{
		{"pure count 2 units", map[string]float64{"2 units": 0.36}, true, 0.36, 2, "2 units"},
		{"count no space", map[string]float64{"2unit": 0.30}, true, 0.30, 2, "2unit"},
		{"count with weight", map[string]float64{"3Units(350-380g)": 0.365}, true, 0.365, 3, "3Units(350-380g)"},
		{"leading decimal count", map[string]float64{"1.0Units(140-170g)": 0.155}, true, 0.155, 1, "1.0Units(140-170g)"},
		{"count after weight text", map[string]float64{"300-400g (2 unit)": 0.35}, true, 0.35, 2, "300-400g (2 unit)"},
		{"weight only grams", map[string]float64{"500 gm": 0.5}, false, 0, 0, ""},
		{"weight only range", map[string]float64{"280-320 g": 0.3}, false, 0, 0, ""},
		{"empty", map[string]float64{}, false, 0, 0, ""},
		{"count with zero weight (unset) still count", map[string]float64{"5 unit": 0}, true, 0, 5, "5 unit"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			kg, units, label, ok := packInfo(tc.conv)
			if ok != tc.wantOK {
				t.Fatalf("ok=%v want %v", ok, tc.wantOK)
			}
			if ok && (math.Abs(kg-tc.wantKg) > 1e-9 || units != tc.wantUnits || label != tc.wantLabel) {
				t.Fatalf("got kg=%v units=%d label=%q, want kg=%v units=%d label=%q",
					kg, units, label, tc.wantKg, tc.wantUnits, tc.wantLabel)
			}
		})
	}
}
