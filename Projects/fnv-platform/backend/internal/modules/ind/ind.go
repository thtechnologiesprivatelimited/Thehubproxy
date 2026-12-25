// Package ind implements M4: marketplace indent and PO import on D-1 —
// channel-adapter parsing, code matching including aliases, store
// auto-creation, quarantine, duplicate handling, and the consolidated day
// requirement (FR-IND-01..14, FR-CHN-04).
//
// Parsing runs synchronously inside the request: a 5000-line workbook parses
// in well under the FR-NFR-01 budget, and a synchronous response composes
// cleanly with the idempotency middleware (the stored response IS the import
// outcome). If real-world files outgrow this, the same parse function moves
// behind the jobs kernel without API changes.
package ind

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pur"
	"github.com/netsphere/fnv-platform/backend/internal/platform/adapters"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

type Summary struct {
	RowsRead    int `json:"rowsRead"`
	Matched     int `json:"matched"`
	Quarantined int `json:"quarantined"`
	// Items the importer onboarded itself, from a code nobody had mapped. They
	// are flagged auto_created so the owner can review what arrived.
	Rejected []adapters.RowError `json:"rejected"`
}

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/imports", Module: rbac.IND, Need: rbac.Write, Handler: importFile(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/indents/manual", Module: rbac.IND, Need: rbac.Write, Handler: manualIndent(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/indents", Module: rbac.IND, Need: rbac.Read, Handler: listIndents(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/pos", Module: rbac.IND, Need: rbac.Read, Handler: listPOs(d)})
	// Full, not Write: removing an order deletes its POs and lines outright and
	// there is no undo. Only the Admin holds Full.
	reg.Handle(httpapi.Route{Method: http.MethodDelete, Pattern: "/indents/{indentID}", Module: rbac.IND, Need: rbac.Full, Handler: deleteIndent(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/indents/{indentID}/file", Module: rbac.IND, Need: rbac.Read, Handler: downloadFile(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/indents/{indentID}/quarantine", Module: rbac.IND, Need: rbac.Read, Handler: listQuarantine(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/quarantine/{rowID}/resolve", Module: rbac.IND, Need: rbac.Write, Handler: resolveQuarantine(d)})
	// One row per product, one column per channel — the view that makes two
	// channels' wordings comparable (see grid.go).
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/orders/mapping-grid", Module: rbac.IND, Need: rbac.Read, Handler: mappingGrid(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/requirements", Module: rbac.IND, Need: rbac.Read, Handler: dayRequirement(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/requirements/lines", Module: rbac.IND, Need: rbac.Read, Handler: requirementLines(d)})
	// Correcting an imported order line. Write, not Full: fixing a marketplace's
	// 8510-for-85 is routine order handling, not an administrative override —
	// and every change is audited and rebuilds the day's buy list.
	reg.Handle(httpapi.Route{Method: http.MethodPatch, Pattern: "/order-lines/{lineID}", Module: rbac.IND, Need: rbac.Write, Handler: patchOrderLine(d)})
	reg.Handle(httpapi.Route{Method: http.MethodDelete, Pattern: "/order-lines/{lineID}", Module: rbac.IND, Need: rbac.Write, Handler: deleteOrderLine(d)})
}

// DefaultFormatConfig is the provisional column layout used until a channel
// gets an explicit format version (Q-05 lock is a config change).
func DefaultFormatConfig() adapters.FormatConfig {
	return adapters.FormatConfig{
		HeaderRow: 1,
		Columns: map[string]string{
			adapters.FieldStoreCode:   "Store Code",
			adapters.FieldChannelCode: "Item Code",
			adapters.FieldItemName:    "Item Name",
			adapters.FieldQty:         "Qty",
			adapters.FieldUOM:         "UOM",
			adapters.FieldRate:        "Rate",
		},
		MandatoryFields: []string{adapters.FieldStoreCode, adapters.FieldChannelCode, adapters.FieldQty},
	}
}

type channelInfo struct {
	ID         uuid.UUID
	Code       string
	AdapterKey string
	Config     adapters.FormatConfig
}

func loadChannel(ctx context.Context, tx pgx.Tx, channelID uuid.UUID) (channelInfo, error) {
	var ch channelInfo
	var activeVersion *int
	err := tx.QueryRow(ctx, `
		SELECT id, code, adapter_key, active_import_format_version
		FROM channels WHERE tenant_id = current_tenant() AND id = $1 AND status = 'active'`,
		channelID).Scan(&ch.ID, &ch.Code, &ch.AdapterKey, &activeVersion)
	if err != nil {
		return ch, err
	}
	ch.Config = DefaultFormatConfig()
	if activeVersion != nil {
		var raw []byte
		err = tx.QueryRow(ctx, `
			SELECT config FROM channel_format_versions
			WHERE tenant_id = current_tenant() AND channel_id = $1 AND version = $2`,
			channelID, *activeVersion).Scan(&raw)
		if err == nil {
			if cfg, ok := ParseFormatConfig(raw); ok {
				ch.Config = cfg
			}
		}
	}
	return ch, nil
}

// ParseFormatConfig decodes a stored channel format config.
//
// It decodes into a zero value and replaces the defaults wholesale rather than
// unmarshalling on top of them: encoding/json MERGES into a non-nil map, so
// decoding onto DefaultFormatConfig() let a default column mapping survive a
// config that meant to drop it. That silently gave every row of a matrix
// import the file's pack-size text as its UOM ("3 pieces"), which then failed
// UOM conversion the moment the item was mapped.
func ParseFormatConfig(raw []byte) (adapters.FormatConfig, bool) {
	var cfg adapters.FormatConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return adapters.FormatConfig{}, false
	}
	return cfg, true
}

func importFile(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(16 << 20); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "expected a multipart upload")
			return
		}
		channelID, err := uuid.Parse(r.FormValue("channelId"))
		if err != nil {
			// Manual channel selection is mandatory; the system never guesses
			// (FR-IND-01).
			httpapi.WriteError(w, http.StatusBadRequest, "channelId is required; select the source channel")
			return
		}
		fulfilmentDate, err := time.Parse("2006-01-02", r.FormValue("fulfilmentDate"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "fulfilmentDate must be yyyy-mm-dd (D or D+1 per FR-IND-03)")
			return
		}
		mode := r.FormValue("mode") // "", "replace", "merge", "cancel"
		file, header, err := r.FormFile("file")
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "file field is missing")
			return
		}
		defer file.Close()

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
			return
		}
		defer tx.Rollback(ctx)

		ch, err := loadChannel(ctx, tx, channelID)
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "channel not found")
			return
		}

		// Duplicate import flow (FR-IND-08): exactly one explicit choice.
		var existingID uuid.UUID
		dupErr := tx.QueryRow(ctx, `
			SELECT id FROM indents
			WHERE tenant_id = current_tenant() AND channel_id = $1
			  AND fulfilment_date = $2 AND status = 'active' AND source = 'file'
			LIMIT 1`, channelID, fulfilmentDate).Scan(&existingID)
		hasDuplicate := dupErr == nil
		if hasDuplicate {
			switch mode {
			case "cancel":
				httpapi.WriteJSON(w, http.StatusOK, map[string]any{"cancelled": true})
				return
			case "merge":
				// proceed; the new indent adds POs alongside the old one
			case "replace":
				var purchasing bool
				if err := tx.QueryRow(ctx, `
					SELECT EXISTS (SELECT 1 FROM purchases
					WHERE tenant_id = current_tenant() AND fulfilment_date = $1 AND status = 'active')`,
					fulfilmentDate).Scan(&purchasing); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
					return
				}
				if purchasing && r.FormValue("override") != "1" {
					httpapi.WriteError(w, http.StatusConflict,
						"purchasing against this indent has started; replacement needs an Admin override")
					return
				}
				if purchasing {
					if err := audit.Record(ctx, tx, caller.UserID, "indent.replace_override",
						"indent", existingID.String(), nil,
						map[string]any{"date": fulfilmentDate.Format("2006-01-02")}); err != nil {
						httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
						return
					}
				}
				// Replace voids EVERY active file indent for the channel and
				// date — after a merge there may be several, and together
				// they are "the earlier import" (FR-IND-08).
				if _, err := tx.Exec(ctx, `
					UPDATE pos SET status = 'voided'
					WHERE tenant_id = current_tenant() AND indent_id IN (
						SELECT id FROM indents
						WHERE tenant_id = current_tenant() AND channel_id = $1
						  AND fulfilment_date = $2 AND status = 'active' AND source = 'file')`,
					channelID, fulfilmentDate); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
					return
				}
				if _, err := tx.Exec(ctx, `
					UPDATE indents SET status = 'replaced', updated_at = now()
					WHERE tenant_id = current_tenant() AND channel_id = $1
					  AND fulfilment_date = $2 AND status = 'active' AND source = 'file'`,
					channelID, fulfilmentDate); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
					return
				}
			default:
				httpapi.WriteJSON(w, http.StatusConflict, map[string]any{
					"error":     "an indent for this channel and date already exists",
					"duplicate": true,
					"choices":   []string{"replace", "merge", "cancel"},
				})
				return
			}
		}

		adapter, err := adapters.Import(ch.AdapterKey)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "no import adapter for channel")
			return
		}
		rows, report, err := adapter.Parse(file, ch.Config)
		if err != nil {
			var se adapters.StructuralError
			if errors.As(err, &se) {
				httpapi.WriteError(w, http.StatusBadRequest, se.Reason)
				return
			}
			httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
			return
		}

		fileID := uuid.New()
		// Read the whole upload back for retention (FR-IND-12 requires the stored
		// copy to be byte-identical). A single Read is NOT enough: io.Reader may
		// return a short read, and multipart spills large uploads to a temp file
		// where that is routine — which silently stored a truncated file that the
		// download endpoint later served as "the original".
		var fileBytes []byte
		if _, err := file.Seek(0, 0); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
			return
		}
		fileBytes, err = io.ReadAll(file)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
			return
		}
		if int64(len(fileBytes)) != header.Size {
			httpapi.WriteError(w, http.StatusInternalServerError, "import failed: incomplete upload")
			return
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO import_files (tenant_id, id, filename, bytes)
			VALUES (current_tenant(), $1, $2, $3)`,
			fileID, header.Filename, fileBytes); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
			return
		}

		indentID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO indents (tenant_id, id, channel_id, fulfilment_date, source, source_file_id, created_by)
			VALUES (current_tenant(), $1, $2, $3, 'file', $4, $5)`,
			indentID, channelID, fulfilmentDate, fileID, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
			return
		}

		summary, err := persistRows(ctx, tx, ch, indentID, rows, report)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
			return
		}
		summaryJSON, _ := json.Marshal(summary)
		if _, err := tx.Exec(ctx, `
			UPDATE indents SET import_summary = $2 WHERE tenant_id = current_tenant() AND id = $1`,
			indentID, summaryJSON); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "indent.imported", "indent", indentID.String(),
			nil, summary); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
			return
		}
		// Build the buying list straight away, in the same transaction, so the
		// team can start purchasing on the phone without anyone opening the
		// admin panel to press "generate" (FR-PUR-01). Same tx = an import that
		// cannot produce a plan rolls back rather than leaving a half-done day.
		if _, _, err := pur.GeneratePlanTx(ctx, tx, fulfilmentDate.Format("2006-01-02")); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "import succeeded but building the buying list failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "import failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"indentId": indentID, "summary": summary})
	}
}

// persistRows matches each parsed row to an item via the channel code —
// channel links first, then alias codes (FR-IND-04) — auto-creates unknown
// stores flagged for review (FR-CHN-04), converts quantities to the item's
// base UOM, and quarantines unmatched codes (FR-IND-05).
func persistRows(ctx context.Context, tx pgx.Tx, ch channelInfo, indentID uuid.UUID, rows []adapters.ParsedRow, report adapters.ImportReport) (Summary, error) {
	summary := Summary{RowsRead: report.RowsRead, Rejected: report.RejectedRows}
	if summary.Rejected == nil {
		summary.Rejected = []adapters.RowError{}
	}

	storeIDs := map[string]uuid.UUID{}
	poIDs := map[uuid.UUID]uuid.UUID{} // store -> po

	ensureStore := func(code string) (uuid.UUID, error) {
		if id, ok := storeIDs[code]; ok {
			return id, nil
		}
		var id uuid.UUID
		var status string
		err := tx.QueryRow(ctx, `
			SELECT id, status FROM stores
			WHERE tenant_id = current_tenant() AND channel_id = $1 AND store_code = $2`,
			ch.ID, code).Scan(&id, &status)
		if errors.Is(err, pgx.ErrNoRows) {
			// Unknown store: auto-create it (active) flagged for review
			// (FR-CHN-04).
			id = uuid.New()
			if _, err := tx.Exec(ctx, `
				INSERT INTO stores (tenant_id, id, channel_id, store_code, name, auto_created)
				VALUES (current_tenant(), $1, $2, $3, $3, TRUE)`, id, ch.ID, code); err != nil {
				return uuid.Nil, err
			}
			storeIDs[code] = id
			return id, nil
		}
		if err != nil {
			return uuid.Nil, err
		}
		// A deactivated store is excluded from import mapping (FR-CHN-03): its
		// record and history stay intact; the operator reactivates it and
		// re-imports.
		if status != "active" {
			return uuid.Nil, errStoreInactive
		}
		storeIDs[code] = id
		return id, nil
	}
	ensurePO := func(storeID uuid.UUID) (uuid.UUID, error) {
		if id, ok := poIDs[storeID]; ok {
			return id, nil
		}
		id := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO pos (tenant_id, id, indent_id, store_id)
			VALUES (current_tenant(), $1, $2, $3)`, id, indentID, storeID); err != nil {
			return uuid.Nil, err
		}
		poIDs[storeID] = id
		return id, nil
	}

	for _, row := range rows {
		qty, err := dec.New(row.Qty)
		if err != nil || !qty.IsPositive() {
			summary.Rejected = append(summary.Rejected, adapters.RowError{RowNumber: row.RowNumber, Reason: "qty is not a positive number"})
			continue
		}
		var rate *string
		if row.Rate != "" {
			if _, err := dec.New(row.Rate); err != nil {
				summary.Rejected = append(summary.Rejected, adapters.RowError{RowNumber: row.RowNumber, Reason: "rate is not a number"})
				continue
			}
			rate = &row.Rate
		}
		storeID, err := ensureStore(row.StoreCode)
		if errors.Is(err, errStoreInactive) {
			summary.Rejected = append(summary.Rejected, adapters.RowError{RowNumber: row.RowNumber, Reason: "store " + row.StoreCode + " is deactivated"})
			continue
		}
		if err != nil {
			return summary, err
		}
		poID, err := ensurePO(storeID)
		if err != nil {
			return summary, err
		}

		m, matchErr := matchItem(ctx, tx, ch.ID, row.ChannelCode, qty, row.UOM, row.ItemName)

		// An unmapped code is NOT onboarded automatically (ADR 0007, FR-IND-05).
		// Auto-create used to fire whenever the UOM happened to state a weight,
		// naming the new item after the marketplace's own wording and giving it
		// the marketplace's own code as its product code. Because it deduped
		// only on that product code, two channels could never collide: Blinkit's
		// "Green Chilli" and Flipkart's "Chilli Green" became two items, two
		// requirement rows and two trips to the mandi for one chilli. Every
		// unmatched row now waits for a human, who is shown the likely matches.

		// The item is known but has never seen this pack size — a marketplace
		// reworded it, or the code was carried over from a retired SKU whose
		// conversions the successor does not have. Learn it once.
		if errors.Is(matchErr, errBadUOM) && m.ItemID != uuid.Nil {
			var itemBaseUOM string
			_ = tx.QueryRow(ctx, `SELECT base_uom FROM items
				WHERE tenant_id = current_tenant() AND id = $1`, m.ItemID).Scan(&itemBaseUOM)
			if packQty, derived := packFor(itemBaseUOM, row.UOM); derived {
				if _, err := tx.Exec(ctx, `
					UPDATE items
					SET uom_conversions = uom_conversions || jsonb_build_object($2::text, $3::numeric)
					WHERE tenant_id = current_tenant() AND id = $1`,
					m.ItemID, NormalizeUOM(row.UOM), packQty); err != nil {
					return summary, err
				}
				m, matchErr = matchItem(ctx, tx, ch.ID, row.ChannelCode, qty, row.UOM, row.ItemName)
			}
		}

		if matchErr != nil {
			// Both remaining cases go to quarantine. A rejected row lives only
			// in the import summary and is gone once the page is closed, so an
			// unbuyable order would leave no trace anyone checks; quarantine is
			// the queue people actually work.
			if errors.Is(matchErr, errNoMatch) || errors.Is(matchErr, errBadUOM) {
				raw, _ := json.Marshal(row)
				if _, err := tx.Exec(ctx, `
					INSERT INTO quarantine_rows (tenant_id, id, indent_id, store_id, channel_code, item_name, qty, uom, rate, raw)
					VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8::numeric, $9)`,
					uuid.New(), indentID, storeID, row.ChannelCode, row.ItemName, qty, row.UOM, rate, raw); err != nil {
					return summary, err
				}
				summary.Quarantined++
				continue
			}
			return summary, matchErr
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO po_lines (tenant_id, id, po_id, item_id, channel_code, ordered_qty, uom, base_qty, rate, purchase_uom)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8::numeric, $9)`,
			uuid.New(), poID, m.ItemID, row.ChannelCode, qty, row.UOM, m.BaseQty, rate, m.PurchaseUOM); err != nil {
			return summary, err
		}
		summary.Matched++
	}
	return summary, nil
}

var (
	errNoMatch       = errors.New("ind: no item match")
	errBadUOM        = errors.New("ind: unknown uom")
	errStoreInactive = errors.New("ind: store inactive")
)

// matched carries where an imported row landed: the item, the quantity, and
// WHICH unit that quantity is in — one item can be bought in more than one
// (ADR 0007 rev 2: Green Chilli arrives from Blinkit by the piece and from
// Flipkart by the kilo, and both are the same item).
type matched struct {
	ItemID      uuid.UUID
	BaseQty     dec.D
	PurchaseUOM string
}

// matchItem resolves a channel code to an item (channel link, then alias) and
// converts the quantity into the unit that link buys in (FR-ITM-03).
func matchItem(ctx context.Context, tx pgx.Tx, channelID uuid.UUID, code string, qty dec.D, uom string, itemName string) (matched, error) {
	var itemID uuid.UUID
	var baseUOM string
	var conversions []byte
	var crateKg *dec.D

	// Both lookups require the ITEM to be active, not just the link. A retired
	// item keeps its aliases — that is how you retire one without destroying
	// history — so without this an order for a retired pack-level SKU silently
	// matches it again through the alias fallback, and the demand reappears
	// under a product nobody buys any more.
	//
	// The link also carries its own pack definition and its own purchase unit
	// (stage 4 + rev 2). Both are per (channel, code) rather than per wording,
	// so a marketplace rewording the same pack cannot change either.
	var packQty *dec.D
	var linkUOM *string
	err := tx.QueryRow(ctx, `
		SELECT i.id, i.base_uom, i.uom_conversions, i.crate_kg, l.pack_qty, l.purchase_uom
		FROM item_channel_links l
		JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
		WHERE l.tenant_id = current_tenant() AND l.channel_id = $1 AND l.channel_code = $2
		  AND l.status = 'active' AND i.status = 'active'`,
		channelID, code).Scan(&itemID, &baseUOM, &conversions, &crateKg, &packQty, &linkUOM)
	if errors.Is(err, pgx.ErrNoRows) {
		err = tx.QueryRow(ctx, `
			SELECT i.id, i.base_uom, i.uom_conversions, i.crate_kg
			FROM item_aliases a
			JOIN items i ON i.tenant_id = a.tenant_id AND i.id = a.item_id
			WHERE a.tenant_id = current_tenant() AND lower(a.alias) = lower($1)
			  AND i.status = 'active'`,
			code).Scan(&itemID, &baseUOM, &conversions, &crateKg)
	}
	// Last: the wording the file used. Mapping a code records the name it came
	// in under (see learnAliasFromResolvedRows), so once somebody has said
	// "Chilli Green Long is Green Chilli", another channel sending that same
	// wording under its OWN code matches without a second identical decision.
	//
	// Ordered last on purpose: an explicit per-channel link and a code alias are
	// both stronger evidence than a name, so neither can be overridden by one.
	if errors.Is(err, pgx.ErrNoRows) && strings.TrimSpace(itemName) != "" {
		err = tx.QueryRow(ctx, `
			SELECT i.id, i.base_uom, i.uom_conversions, i.crate_kg
			FROM item_aliases a
			JOIN items i ON i.tenant_id = a.tenant_id AND i.id = a.item_id
			WHERE a.tenant_id = current_tenant() AND lower(a.alias) = lower($1)
			  AND i.status = 'active'`,
			strings.TrimSpace(itemName)).Scan(&itemID, &baseUOM, &conversions, &crateKg)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return matched{}, errNoMatch
	}
	if err != nil {
		return matched{}, err
	}

	// An unset purchase unit means this SKU feeds the item's own base unit,
	// which is what every link created before rev 2 does.
	buyUOM := baseUOM
	if linkUOM != nil && *linkUOM != "" {
		buyUOM = *linkUOM
	}

	if packQty != nil && packQty.IsPositive() {
		return matched{ItemID: itemID, BaseQty: dec.Qty(qty.Mul(*packQty)), PurchaseUOM: buyUOM}, nil
	}

	baseQty, ok := toBase(qty, uom, baseUOM, conversions, crateKg)
	if !ok {
		// The item IS known — only the pack size is unfamiliar. Returning its id
		// alongside the error lets the caller teach it the conversion instead of
		// throwing the row away; callers test the error first, so this is
		// strictly more information rather than a changed contract.
		return matched{ItemID: itemID, PurchaseUOM: buyUOM}, errBadUOM
	}
	return matched{ItemID: itemID, BaseQty: baseQty, PurchaseUOM: buyUOM}, nil
}

// NormalizeUOM folds a marketplace UOM string to the canonical key that
// conversions are stored and looked up under (ADR 0007 stage 1).
//
// Case and whitespace only. Marketplaces spell one pack a dozen ways — "200 g",
// "200g", "200 G" — and a lookup that respects the difference makes every new
// spelling quarantine a row for an item that is already fully mapped. Dots and
// hyphens are deliberately kept: they carry meaning in "1.0Units(140-170g)" and
// "400-450g", and folding them would collide "1.0 units" with "10 units".
func NormalizeUOM(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1
		}
		return unicode.ToLower(r)
	}, s)
}

func toBase(qty dec.D, uom, baseUOM string, conversionsJSON []byte, crateKg *dec.D) (dec.D, bool) {
	want := NormalizeUOM(uom)
	if want == "" || want == NormalizeUOM(baseUOM) {
		return dec.Qty(qty), true
	}
	var conversions map[string]json.Number
	_ = json.Unmarshal(conversionsJSON, &conversions)
	// Scanned rather than indexed: migration 0022 folded the stored keys, but a
	// map written before it must still resolve, and these maps hold a handful
	// of entries.
	for key, factor := range conversions {
		if NormalizeUOM(key) != want {
			continue
		}
		f, err := dec.New(factor.String())
		if err == nil && f.IsPositive() {
			return dec.Qty(qty.Mul(f)), true
		}
	}
	if want == "crate" && crateKg != nil && crateKg.IsPositive() {
		return dec.Qty(qty.Mul(*crateKg)), true
	}
	return dec.Zero, false
}

// deleteIndent removes an imported order and everything derived from it.
//
// Wanted because a file gets uploaded twice, or for the wrong day, and until
// now the only remedy was to live with it: the demand stayed in the day's
// requirement and the buy list kept asking someone to purchase against an order
// that should not exist.
//
// The POs, their lines and any quarantine rows go with it — the database
// cascades those. Two things are then NOT automatic and are done here:
//
//   - The purchase plan is rebuilt. It is derived from po_lines but is not
//     linked to the indent, so deleting the order alone would leave the buying
//     list still asking for produce nobody ordered.
//   - An invoiced order is refused. The invoices table references pos without
//     ON DELETE, so the database already blocks it — but as a foreign-key
//     violation, which tells an admin nothing about what to do. The check is
//     here so the answer names the invoice.
func deleteIndent(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		indentID, err := uuid.Parse(chi.URLParam(r, "indentID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid indent id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "delete failed")
			return
		}
		defer tx.Rollback(ctx)

		var date, source, filename string
		if err := tx.QueryRow(ctx, `
			SELECT fulfilment_date::text, source, COALESCE(file_name, '')
			FROM indents WHERE tenant_id = current_tenant() AND id = $1`,
			indentID).Scan(&date, &source, &filename); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "no such order")
			return
		}

		var invoiced int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM invoices inv
			JOIN pos p ON p.tenant_id = inv.tenant_id AND p.id = inv.po_id
			WHERE inv.tenant_id = current_tenant() AND p.indent_id = $1`,
			indentID).Scan(&invoiced); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "delete failed")
			return
		}
		if invoiced > 0 {
			httpapi.WriteError(w, http.StatusConflict,
				"this order has already been invoiced, so it cannot be deleted — cancel the invoice first")
			return
		}

		// Counted before the delete, so the response can say what went.
		var pos, lines int
		_ = tx.QueryRow(ctx, `
			SELECT (SELECT count(*) FROM pos WHERE tenant_id = current_tenant() AND indent_id = $1),
			       (SELECT count(*) FROM po_lines l JOIN pos p
			          ON p.tenant_id = l.tenant_id AND p.id = l.po_id
			        WHERE l.tenant_id = current_tenant() AND p.indent_id = $1)`,
			indentID).Scan(&pos, &lines)

		if _, err := tx.Exec(ctx, `
			DELETE FROM indents WHERE tenant_id = current_tenant() AND id = $1`, indentID); err != nil {
			httpapi.WriteError(w, http.StatusConflict,
				"this order has work recorded against it and cannot be deleted")
			return
		}

		// The day's requirement and buy list are derived from what is left.
		if _, _, err := pur.GeneratePlanTx(ctx, tx, date); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError,
				"the order was removed but the buying plan could not be rebuilt")
			return
		}

		// `before` records what was removed: after the delete there is nothing
		// left to describe it, so this row is the only account of what existed.
		if err := audit.Record(ctx, tx, caller.UserID, "indent.deleted", "indent", indentID.String(),
			map[string]any{
				"date": date, "source": source, "fileName": filename,
				"pos": pos, "poLines": lines,
			}, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "delete failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "delete failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"deleted": true, "date": date, "pos": pos, "poLines": lines,
		})
	}
}
