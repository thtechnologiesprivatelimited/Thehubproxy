package itm

// Retiring an item and carrying its marketplace codes across.
//
// A retired item keeps its history — past PO lines, stock-ins and ledger
// entries all still point at it — but it must stop owning the codes the
// marketplaces send, because matchItem only matches active items. Left behind,
// those codes fail three ways at once: the order quarantines, resolving it
// returns "already linked to a different item", and auto-onboarding creates a
// duplicate item rather than finding the survivor.
//
// So deactivation takes an optional successor and moves the links and aliases
// to it in the same transaction.

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// moveCodesTo repoints one item's channel links and aliases at its successor
// and records the succession. Returns how many of each moved.
//
// A code the successor already owns is dropped rather than moved: the
// successor's own link is the more current mapping, and two rows for the same
// (channel, code) would make matchItem's result depend on row order.
func moveCodesTo(ctx context.Context, tx pgx.Tx, from, to uuid.UUID) (links int64, aliases int64, err error) {
	// Drop the ones that would collide, then move the rest.
	if _, err = tx.Exec(ctx, `
		DELETE FROM item_channel_links old
		WHERE old.tenant_id = current_tenant() AND old.item_id = $1
		  AND EXISTS (
		      SELECT 1 FROM item_channel_links keep
		      WHERE keep.tenant_id = old.tenant_id AND keep.item_id = $2
		        AND keep.channel_id = old.channel_id AND keep.channel_code = old.channel_code)`,
		from, to); err != nil {
		return 0, 0, err
	}
	tag, err := tx.Exec(ctx, `
		UPDATE item_channel_links SET item_id = $2
		WHERE tenant_id = current_tenant() AND item_id = $1`, from, to)
	if err != nil {
		return 0, 0, err
	}
	links = tag.RowsAffected()

	if _, err = tx.Exec(ctx, `
		DELETE FROM item_aliases old
		WHERE old.tenant_id = current_tenant() AND old.item_id = $1
		  AND EXISTS (
		      SELECT 1 FROM item_aliases keep
		      WHERE keep.tenant_id = old.tenant_id AND keep.item_id = $2
		        AND lower(keep.alias) = lower(old.alias))`,
		from, to); err != nil {
		return 0, 0, err
	}
	tag, err = tx.Exec(ctx, `
		UPDATE item_aliases SET item_id = $2
		WHERE tenant_id = current_tenant() AND item_id = $1`, from, to)
	if err != nil {
		return 0, 0, err
	}
	aliases = tag.RowsAffected()

	if _, err = tx.Exec(ctx, `
		UPDATE items SET replaced_by_item_id = $2, updated_at = now()
		WHERE tenant_id = current_tenant() AND id = $1`, from, to); err != nil {
		return 0, 0, err
	}
	return links, aliases, nil
}

// successorOK reports why a proposed replacement cannot be used, or "".
//
// The successor must be a different, active item of this tenant, and must not
// already lead back to the item being retired — otherwise a later retirement
// could close the loop and leave a chain that never reaches a live product.
func successorOK(ctx context.Context, tx pgx.Tx, from, to uuid.UUID) (string, error) {
	if from == to {
		return "an item cannot replace itself", nil
	}
	var status string
	if err := tx.QueryRow(ctx, `
		SELECT status FROM items
		WHERE tenant_id = current_tenant() AND id = $1`, to).Scan(&status); err != nil {
		return "the replacement item was not found", nil
	}
	if status != "active" {
		return "the replacement item is not active", nil
	}
	// Walk the successor chain; a bounded loop, since the chain is at most as
	// long as the catalogue and a cycle would otherwise hang the request.
	seen := map[uuid.UUID]bool{from: true, to: true}
	cur := to
	for i := 0; i < 64; i++ {
		var next *uuid.UUID
		if err := tx.QueryRow(ctx, `
			SELECT replaced_by_item_id FROM items
			WHERE tenant_id = current_tenant() AND id = $1`, cur).Scan(&next); err != nil {
			return "", err
		}
		if next == nil {
			return "", nil
		}
		if *next == from || seen[*next] {
			return "that replacement would create a loop", nil
		}
		seen[*next] = true
		cur = *next
	}
	return "the replacement chain is too long", nil
}
