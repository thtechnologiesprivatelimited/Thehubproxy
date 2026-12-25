// Package entitlement turns a plan's features JSON into the caps the server
// enforces.
//
// It exists so plan gating is written ONCE. Before this, the only gating in the
// product was a bool copied onto the ads singleton, and every new gated feature
// would have re-derived "is this user premium?" at its own call site — each one
// a separate place for the server-side half to be forgotten while the client
// half quietly shipped. Add a field here and gate against it; do not read
// users.plan directly in a handler.
package entitlement

import "encoding/json"

// Limits are the plan-derived caps. Zero values are never used as "unlimited" —
// see Defaults, which is what an unparseable or absent feature set falls back
// to, and which must always be the LEAST generous tier.
type Limits struct {
	// MaxPinnedChats caps pinned conversations. Enforced when pinning; existing
	// pins above the cap are left alone, so a downgraded user keeps their
	// arrangement read-only and chooses what to drop rather than losing pins
	// silently.
	MaxPinnedChats int
}

// Defaults are the free-tier caps, used when a plan row has no features, has
// malformed JSON, or omits a key. Failing closed matters: a parse error must
// not hand someone the premium ceiling.
var Defaults = Limits{MaxPinnedChats: 5}

// featuresJSON mirrors only the keys this package gates on. Pointers so an
// absent key is distinguishable from an explicit 0 — an explicit 0 is a real
// setting ("pinning disabled"), while absent means "use the default".
type featuresJSON struct {
	MaxPinnedChats *int `json:"max_pinned_chats"`
}

// FromFeatures reads a plans.features blob. Any failure yields Defaults.
func FromFeatures(raw []byte) Limits {
	out := Defaults
	if len(raw) == 0 {
		return out
	}
	var f featuresJSON
	if err := json.Unmarshal(raw, &f); err != nil {
		return out
	}
	if f.MaxPinnedChats != nil && *f.MaxPinnedChats >= 0 {
		out.MaxPinnedChats = *f.MaxPinnedChats
	}
	return out
}
