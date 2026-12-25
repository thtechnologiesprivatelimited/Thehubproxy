package ind

// Channel codes stranded on a deactivated item.
//
// A channel code is unique per channel, and the importer only matches an item
// that is ACTIVE. Those two rules are each correct on their own and together
// they used to trap the operator:
//
//   - Deactivate an item. Its codes stay linked to it.
//   - Tomorrow's file arrives. The importer finds the link, sees the item is
//     retired, and refuses to match — the orders fall into quarantine.
//   - The operator opens quarantine and maps the code to a live item. The
//     insert collides with the link the retired item still holds, and they are
//     told the code "is already linked to a different item".
//
// Quarantine says unmapped; resolving says already mapped. There was no way out
// of that on any screen, and the only thing left to do was create a second item
// under a slightly different name — which is how this database ended up with
// "Betel Leaves" and "betel leaves", and two Avocados. The duplicate-item
// problem the mapping feature exists to solve, caused by the mapping feature.
//
// The rule here: a RETIRED item does not get to keep a channel code hostage.
// It is out of every picker and cannot receive demand, so the code is dead
// weight on it; moving the code to the item somebody is actively mapping to is
// what they asked for, and the move is audited so it is not silent. An ACTIVE
// item keeps its code — that is a real collision between two live products, and
// the error now names which item to go and unmap it from.

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
)

// CodeHeldError reports a code held by an item that is still in use. It names
// the holder: "already linked to a different item" with no name left the
// operator nothing to act on, since the item is by definition not the one in
// front of them.
type CodeHeldError struct {
	ChannelCode string
	HolderName  string
	HolderCode  string
}

func (e *CodeHeldError) Error() string {
	return e.ChannelCode + " is already mapped to " + e.HolderName + " (" + e.HolderCode +
		"). Either map this row to that item, or remove the mapping from it first."
}

// Relink describes what had to happen for the code to become available.
type Relink struct {
	// The retired item the code was taken from, empty when nothing moved.
	MovedFrom string
}

// ClaimChannelCode makes (channel, code) point at itemID, and reports what it
// had to do. Call it only after an INSERT ... ON CONFLICT DO NOTHING affected
// no rows, so a code that was free has already taken the cheap path.
//
// purchaseUOM and packQty are applied to a moved link: the operator is
// re-mapping the code now, so their choices win over whatever the retired item
// had recorded.
func ClaimChannelCode(
	ctx context.Context, tx pgx.Tx,
	channelID uuid.UUID, channelCode string, itemID uuid.UUID,
	// packQty is whatever the caller would have passed to ::numeric — the two
	// callers hold it as *float64 and *string respectively, and neither wants
	// to convert through a string just to hand it back to the same column.
	purchaseUOM *string, packQty any, callerID uuid.UUID,
) (Relink, error) {
	var holderID uuid.UUID
	var holderName, holderCode, holderStatus string
	err := tx.QueryRow(ctx, `
		SELECT i.id, i.name_en, i.product_code, i.status
		FROM item_channel_links l
		JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
		WHERE l.tenant_id = current_tenant() AND l.channel_id = $1 AND l.channel_code = $2`,
		channelID, channelCode).Scan(&holderID, &holderName, &holderCode, &holderStatus)
	if errors.Is(err, pgx.ErrNoRows) {
		// The row vanished between the insert and this read. Nothing holds the
		// code, so the caller can simply try again.
		return Relink{}, err
	}
	if err != nil {
		return Relink{}, err
	}

	// Already ours: the code was mapped to this very item a moment ago, by
	// another request or an earlier row of the same file.
	if holderID == itemID {
		return Relink{}, nil
	}

	if holderStatus == "active" {
		return Relink{}, &CodeHeldError{
			ChannelCode: channelCode,
			HolderName:  holderName,
			HolderCode:  holderCode,
		}
	}

	// Retired holder: take the code.
	if _, err := tx.Exec(ctx, `
		UPDATE item_channel_links
		SET item_id = $3, purchase_uom = $4, pack_qty = $5::numeric
		WHERE tenant_id = current_tenant() AND channel_id = $1 AND channel_code = $2`,
		channelID, channelCode, itemID, purchaseUOM, packQty); err != nil {
		return Relink{}, err
	}
	if err := audit.Record(ctx, tx, callerID, "item.channel_link_moved", "item", itemID.String(),
		map[string]any{"itemId": holderID, "nameEn": holderName, "productCode": holderCode,
			"status": holderStatus},
		map[string]any{"channelId": channelID, "channelCode": channelCode,
			"reason": "the code was held by a deactivated item"}); err != nil {
		return Relink{}, err
	}
	return Relink{MovedFrom: holderName}, nil
}
