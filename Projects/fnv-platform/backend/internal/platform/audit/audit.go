// Package audit records critical actions with user, timestamp, and
// before/after values (FR-USR-06), plus the per-FR audit points such as
// buffer/wastage changes (FR-ITM-14) and tare edits (FR-CRT-10).
package audit

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// Record writes an audit entry inside the caller's transaction so the audit
// line commits or rolls back with the action it describes.
func Record(ctx context.Context, tx pgx.Tx, userID uuid.UUID, action, entity, entityID string, before, after any) error {
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return err
	}
	beforeJSON, err := marshalNullable(before)
	if err != nil {
		return err
	}
	afterJSON, err := marshalNullable(after)
	if err != nil {
		return err
	}
	var user any
	if userID != uuid.Nil {
		user = userID
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO audit_log (tenant_id, id, user_id, action, entity, entity_id, before, after)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		scope.TenantID, uuid.New(), user, action, entity, entityID, beforeJSON, afterJSON)
	return err
}

func marshalNullable(v any) (any, error) {
	if v == nil {
		return nil, nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	return b, nil
}
