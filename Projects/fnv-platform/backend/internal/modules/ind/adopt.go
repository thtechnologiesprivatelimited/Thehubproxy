package ind

// Adopting the demand a newly-mapped code has been holding.
//
// A mapping decision is about a CODE, not a row. One unknown SKU arrives once
// per store — on the reference estate 28 codes had produced 86 quarantine rows,
// one apple alone accounting for 9 — so a per-row resolution makes the operator
// repeat the same judgement nine times. Worse, stopping early leaves the other
// stores' demand out of the buy list even though the item is by then correctly
// mapped, and nothing on screen says so.
//
// The same is true whichever screen created the mapping. Quarantine resolve and
// the item's channel-link form are two doors to one decision, so they share this
// function rather than each growing their own version that drifts.

import (
	"context"
	"errors"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/modules/pur"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
)

// adoption is what a newly-mapped code brings with it.
type adoption struct {
	Rows int
	// Fulfilment dates touched, so the caller can rebuild exactly those buy
	// lists. Rebuilding only the date in front of you leaves the others short.
	Days map[string]bool
}

// adoptQuarantinedDemand materializes every open quarantine row for this
// (channel, code) as a PO line against itemID and marks the rows resolved.
//
// perPack is how much of buyUOM one ordered unit is. When it is positive it is
// authoritative for every row regardless of how that row worded its pack —
// which is exactly what matchItem will do with the link's pack_qty on the next
// import, so resolving and re-importing agree. When it is zero the caller has
// no cross-wording answer, so only rows whose UOM matches refUOM are adopted
// and the rest stay quarantined rather than being converted on a guess.
func adoptQuarantinedDemand(
	ctx context.Context, tx pgx.Tx,
	channelID uuid.UUID, channelCode string, itemID uuid.UUID,
	buyUOM string, perPack dec.D, refUOM string,
	skipRow *uuid.UUID, resolvedBy uuid.UUID,
) (adoption, error) {
	out := adoption{Days: map[string]bool{}}

	type row struct {
		id      uuid.UUID
		indent  uuid.UUID
		store   uuid.UUID
		qty     dec.D
		uom     string
		rate    *string
		planDay string
	}
	rows, err := tx.Query(ctx, `
		SELECT q.id, q.indent_id, q.store_id, trim_scale(q.qty)::text, q.uom,
		       trim_scale(q.rate)::text, i.fulfilment_date::text
		FROM quarantine_rows q
		JOIN indents i ON i.tenant_id = q.tenant_id AND i.id = q.indent_id
		WHERE q.tenant_id = current_tenant() AND q.status = 'open'
		  AND q.channel_code = $1 AND i.channel_id = $2 AND i.status = 'active'`,
		channelCode, channelID)
	if err != nil {
		return out, err
	}
	pending := []row{}
	for rows.Next() {
		var r row
		var q string
		if err := rows.Scan(&r.id, &r.indent, &r.store, &q, &r.uom, &r.rate, &r.planDay); err != nil {
			rows.Close()
			return out, err
		}
		r.qty = mustDec(&q)
		pending = append(pending, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return out, err
	}

	for _, r := range pending {
		if skipRow != nil && r.id == *skipRow {
			continue
		}
		qty := dec.Zero
		switch {
		case perPack.IsPositive():
			qty = dec.Qty(r.qty.Mul(perPack))
		case NormalizeUOM(r.uom) == NormalizeUOM(refUOM):
			qty = dec.Qty(r.qty)
		default:
			continue // no answer that covers this wording; leave it waiting
		}

		var poID uuid.UUID
		if err := tx.QueryRow(ctx, `
			SELECT id FROM pos WHERE tenant_id = current_tenant() AND indent_id = $1 AND store_id = $2`,
			r.indent, r.store).Scan(&poID); err != nil {
			return out, err
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO po_lines (tenant_id, id, po_id, item_id, channel_code, ordered_qty, uom, base_qty, rate, purchase_uom)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8::numeric, $9)`,
			uuid.New(), poID, itemID, channelCode, r.qty, r.uom, qty, r.rate, buyUOM); err != nil {
			return out, err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE quarantine_rows SET status = 'resolved', resolved_item_id = $2,
			       resolved_by = $3, resolved_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`, r.id, itemID, resolvedBy); err != nil {
			return out, err
		}
		out.Days[r.planDay] = true
		out.Rows++
	}

	// Remember the NAME the file used, not just the code.
	//
	// The code alone only helps when the same channel sends the same code
	// again. Marketplaces re-issue codes and other channels list the same
	// produce under the same wording, so the name is the part that generalises:
	// once somebody says "Chilli Green is Green Chilli", a different channel
	// sending that wording under a new code matches without a second decision.
	//
	// This is not a guess — it records an identification a person just made.
	// ON CONFLICT DO NOTHING because the alias is globally unique per tenant:
	// if the wording is already claimed by another item, the human decision
	// that claimed it first stands, and this one silently adds nothing rather
	// than re-pointing an existing alias behind anybody's back.
	if err := learnAliasFromResolvedRows(ctx, tx, channelID, channelCode, itemID); err != nil {
		return out, err
	}
	return out, nil
}

// AdoptQuarantinedDemand is the exported door for callers outside this package
// — the item screen's channel-link form maps a code just as quarantine resolve
// does, and both must have the same effect or one of them silently leaves
// demand stranded.
//
// buyUOM empty means the item's own base unit. packQty is the decimal string
// the form collected, or nil when the operator gave no pack size; without one
// there is no cross-wording answer, so only rows already denominated in buyUOM
// are adopted.
//
// The affected days' buy lists are rebuilt here, so no caller can forget.
func AdoptQuarantinedDemand(
	ctx context.Context, tx pgx.Tx,
	channelID uuid.UUID, channelCode string, itemID uuid.UUID,
	buyUOM string, packQty *string, actor uuid.UUID,
) (adoption, error) {
	if buyUOM == "" {
		if err := tx.QueryRow(ctx, `SELECT base_uom FROM items
			WHERE tenant_id = current_tenant() AND id = $1`, itemID).Scan(&buyUOM); err != nil {
			return adoption{Days: map[string]bool{}}, err
		}
	}
	perPack := dec.Zero
	if packQty != nil && *packQty != "" {
		if f, err := dec.New(*packQty); err == nil && f.IsPositive() {
			perPack = f
		}
	}
	out, err := adoptQuarantinedDemand(ctx, tx, channelID, channelCode, itemID,
		buyUOM, perPack, buyUOM, nil, actor)
	if err != nil {
		return out, err
	}
	for day := range out.Days {
		if _, _, err := pur.GeneratePlanTx(ctx, tx, day); err != nil {
			return out, err
		}
	}
	return out, nil
}

// learnAliasFromResolvedRows records the imported wording as an alias of the
// item it was just mapped to, so the same wording matches next time even from a
// channel that uses a different code.
func learnAliasFromResolvedRows(
	ctx context.Context, tx pgx.Tx,
	channelID uuid.UUID, channelCode string, itemID uuid.UUID,
) error {
	// Any row for this code carries the wording — the name belongs to the code,
	// not to the resolution. Deliberately NOT filtered on resolved_item_id: the
	// row the operator clicked is marked resolved by the caller AFTER this runs,
	// so filtering on it found nothing and silently learned nothing.
	var name string
	if err := tx.QueryRow(ctx, `
		SELECT q.item_name
		FROM quarantine_rows q
		JOIN indents i ON i.tenant_id = q.tenant_id AND i.id = q.indent_id
		WHERE q.tenant_id = current_tenant() AND q.channel_code = $1
		  AND i.channel_id = $2
		  AND COALESCE(q.item_name, '') <> ''
		ORDER BY q.resolved_at DESC NULLS LAST
		LIMIT 1`, channelCode, channelID).Scan(&name); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil // nothing was adopted, so there is nothing to learn
		}
		return err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return nil
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO item_aliases (tenant_id, id, item_id, alias)
		VALUES (current_tenant(), $1, $2, $3)
		ON CONFLICT (tenant_id, alias) DO NOTHING`, uuid.New(), itemID, name)
	return err
}
