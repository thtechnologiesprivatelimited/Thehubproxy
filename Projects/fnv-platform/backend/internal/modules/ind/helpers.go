package ind

import "github.com/netsphere/fnv-platform/backend/internal/platform/dec"

type decD = dec.D

func mustDec(s *string) dec.D {
	if s == nil {
		return dec.Zero
	}
	d, err := dec.New(*s)
	if err != nil {
		return dec.Zero
	}
	return d
}
