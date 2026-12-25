package usr

// Assigning more than one role to a person (developer request #11).
//
// The team is small enough that one person packs in the morning and drives in
// the afternoon. Before this, users.role_id forced a choice and the workaround
// was a second login, which splits one person's audit trail across two
// identities and breaks own-scoping: a packer only sees the work orders they
// were assigned, and "they" is a user id.
//
// The set is edited as a whole — the admin sends every role the person should
// hold — because that is what the screen shows (a checkbox list) and it makes
// the request idempotent. Sending a partial add/remove pair would make the
// result depend on the order two admins happened to save in.
//
// Two invariants hold everywhere:
//
//   - The PRIMARY role (users.role_id) is always a member. It is what the
//     token's role claim carries and what every screen shows as "their" role;
//     a primary role that granted nothing would be a lie on the user list.
//   - Any change bumps perm_v, which invalidates every access token that user
//     already holds. Adding a role without that would leave them unable to use
//     it until their token expired; removing one without it would leave the
//     revoked permission live for the same window.

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// setUserRoles replaces the user's role set with primary + extras, deduplicated.
// It does NOT bump perm_v — the caller does that in the same transaction as its
// own update, so one statement covers a name change, a role change and a set
// change together.
func setUserRoles(ctx context.Context, tx pgx.Tx, userID, primary uuid.UUID, extras []uuid.UUID) error {
	want := map[uuid.UUID]bool{primary: true}
	for _, r := range extras {
		if r != uuid.Nil {
			want[r] = true
		}
	}
	ids := make([]uuid.UUID, 0, len(want))
	for id := range want {
		ids = append(ids, id)
	}

	// Delete-then-insert rather than a diff: the set is small, and this way a
	// role removed in the same call as one added cannot survive by ordering.
	// The FK on role_id still rejects an id that is not a role of this tenant,
	// so a bad payload fails the whole transaction rather than half-applying.
	if _, err := tx.Exec(ctx, `
		DELETE FROM user_roles
		WHERE tenant_id = current_tenant() AND user_id = $1 AND role_id <> ALL($2)`,
		userID, ids); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO user_roles (tenant_id, user_id, role_id)
		SELECT current_tenant(), $1, unnest($2::uuid[])
		ON CONFLICT DO NOTHING`, userID, ids)
	return err
}

// userRoleNames reads the roles a set of users hold, for the user list. Read in
// one query rather than per user so the list stays a single round trip.
func userRoleNames(ctx context.Context, tx pgx.Tx) (map[uuid.UUID][]roleRef, error) {
	rows, err := tx.Query(ctx, `
		SELECT ur.user_id, r.id, r.name
		FROM user_roles ur
		JOIN roles r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
		WHERE ur.tenant_id = current_tenant()
		ORDER BY r.name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[uuid.UUID][]roleRef{}
	for rows.Next() {
		var uid uuid.UUID
		var ref roleRef
		if err := rows.Scan(&uid, &ref.ID, &ref.Name); err != nil {
			return nil, err
		}
		out[uid] = append(out[uid], ref)
	}
	return out, rows.Err()
}

type roleRef struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}
