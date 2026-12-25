package pur

import (
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
)

// The three buffer sources must be distinguishable in the working shown to the
// buyer, and an item that deliberately carries no buffer must not silently
// inherit the tenant's.
func TestBufferSourceIsRecordedInTheWorking(t *testing.T) {
	base := planInput{POQty: dec.FromInt(100), Wastage: dec.Zero, WastageSrc: "none"}

	cases := []struct {
		name      string
		buffer    dec.D
		src       string
		wantGross string
	}{
		{"item's own buffer", dec.MustNew("10"), "item", "110"},
		{"tenant default", dec.MustNew("5"), "tenant-default", "105"},
		{"deliberately none", dec.Zero, "none", "100"},
	}
	for _, c := range cases {
		in := base
		in.BufferPct, in.BufferSrc = c.buffer, c.src
		_, inputs := computeLine(in, dec.Zero, "additive")
		if inputs.BufferSrc != c.src {
			t.Errorf("%s: bufferSrc = %q, want %q", c.name, inputs.BufferSrc, c.src)
		}
		if inputs.Gross != c.wantGross {
			t.Errorf("%s: gross = %q, want %q", c.name, inputs.Gross, c.wantGross)
		}
	}
}
