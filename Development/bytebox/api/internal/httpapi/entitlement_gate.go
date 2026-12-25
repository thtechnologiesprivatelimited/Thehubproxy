package httpapi

import (
	"context"

	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/entitlement"
)

// limitsFor resolves a user's plan caps. THE single server-side entitlement
// lookup — a handler that needs to gate a feature calls this rather than
// reading users.plan and deciding for itself, so the rule lives in one place
// and a second gated feature cannot drift from the first.
//
// Fails closed: an unknown user, a missing plan row or malformed features all
// yield entitlement.Defaults (the free tier). A lookup failure must never hand
// out the premium ceiling.
func (d *Deps) limitsFor(ctx context.Context, uid uuid.UUID) entitlement.Limits {
	u, err := d.St.Q.GetUserByID(ctx, uid)
	if err != nil {
		return entitlement.Defaults
	}
	p, err := d.St.Q.GetPlan(ctx, u.Plan)
	if err != nil {
		return entitlement.Defaults
	}
	return entitlement.FromFeatures(p.Features)
}
