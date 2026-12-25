# ADR 0007 — The purchase unit is a property of the item, not a new dimension

Date: 2026-07-31 · Status: accepted
Revised: 2026-08-03 · **Decision 2 superseded — see "Revision 2" below.** The
rest of the ADR stands; read decision 2 as the revision states it, not as
originally written.

## Context

The distributor receives an indent from every marketplace it serves. The same
physical produce is named differently in each file, and ordered in a different
unit. Two problems follow, and they are usually reported as one:

1. **Identity.** Blinkit's "Green Chilli" and Flipkart's "Chilli Green" become
   two items, so the buyer sees two lines and buys twice.
2. **Unit.** Blinkit orders bananas as `3 pieces`, Flipkart orders them as
   `3kg`. Even after the identity is resolved, those two demands are not the
   same kind of number.

### What the live data actually shows

Measured on the preview tenant, 2026-07-31, over 2400 `po_lines`:

| | |
|---|---|
| Active items | 121 |
| Active items linked to more than one channel | 9 |
| Open quarantine rows | 46 |
| — of which the code's name already matches an existing item | 9 of 14 distinct codes |
| Duplicate item pairs (same words, different order) | 8, of which 7 are one Blinkit item vs one Flipkart item |

Grouping every PO line by the unit its file stated:

| Unit class | Items |
|---|---|
| kg only | 112 |
| pieces only | 15 |
| both | 4 |

Of the four "both" items, only **two** are genuinely bought two ways:

| Item | Blinkit | Flipkart | Verdict |
|---|---|---|---|
| Kiran Watermelon | `1 unit (2 kg)` | `1 unit` | same pack; Blinkit annotates the weight |
| Dragon Fruit | `1 piece (300-400 g)` | `1 unit` | same pack; same annotation difference |
| Drumstick | `250 gm` | `2Units` | genuinely two buys |
| Apple Red Delicious | — | `2 Units` **and** `kg` | genuinely two buys (two Flipkart SKUs) |

This is the finding that drives the decision: **the unit class cannot be
derived from the file's wording.** `1 unit` and `1 unit (2 kg)` describe the
identical pack. A rule that reads the string would split Kiran Watermelon into
two stock pools purely because one marketplace omitted a parenthesis.

### What already exists

- `item_channel_links` — `UNIQUE (tenant_id, channel_id, channel_code)`, the
  many-SKUs-to-one-item mapping, already carrying `channel_name`,
  `channel_price`, `quality_spec`.
- `matchItem` (`internal/modules/ind/ind.go`) — resolves channel code → link →
  alias, then converts to the item's base UOM.
- `/requirements` — already consolidates by `item_id` with a per-channel
  breakdown, so linking a second channel's code to an existing item merges the
  two rows with no aggregation change.
- `items.base_uom` — a free-text column defaulting to `'kg'`. Nothing in the
  schema requires kilograms.

## Decision

**1. The purchase unit is the item's own `base_uom`. There is no second
quantity axis.**

An item is bought, stocked, graded, packed, segregated and dispatched in
exactly one unit — its `base_uom`, one of `kg`, `piece`, `pack`. The 15
pieces-only items become `base_uom = 'piece'` items. This is a per-item value
change, not a schema change.

**2. ~~A product genuinely bought two ways is two items, joined by a product
group.~~ SUPERSEDED 2026-08-03 — see Revision 2. One item carries several
purchase units.**

~~Drumstick sold loose by weight and Drumstick sold as a 2-piece bundle are
different stock: they are two item rows sharing a `product_group`.~~ In use
this proved to be the wrong shape; `product_group` was never built.

**3. The unit is decided when a channel SKU is mapped, and never re-derived.**

`item_channel_links` gains the pack definition: what one unit of this channel's
SKU is, in the mapped item's base UOM. The operator sets it once, at mapping
time, with the produce and both files in front of them. No later import may
change it, and no spelling variation may fork it.

**4. The purchase list groups by item AND unit.** *(amended by Revision 2 —
originally "by item", when each item had exactly one unit.)*

The day requirement and the buy list group by `(item, purchase_uom)`, so one
item with two units produces two lines under one name.
`purchase_plan_lines` is `UNIQUE (tenant_id, fulfilment_date, item_id,
purchase_uom)`; without the unit the two lines overwrite each other.

**5. Auto-create stops guessing.**

`autoCreateItem` currently hardcodes `base_uom = 'kg'` and fires whenever the
UOM string happens to state a weight. It is the mechanism that manufactures
duplicates. An unmatched code goes to quarantine, where a human maps it —
assisted by ranked suggestions — or creates an item with a deliberate name,
code and unit.


## Revision 2 — one item, several purchase units (2026-08-03)

Decision 2 said a product bought two ways becomes **two item rows** joined by a
display-only `product_group`. Put in front of the client, that was rejected in
one sentence: *"we map them as a single item green chilli but one of them is in
kg one is in pieces, then under the same item we will show two purchase orders,
one in piece and one in kg."*

They are right, and the reason is worth recording: the operator does not think
"these are two chillies." They think "this is Green Chilli — Blinkit orders it
by the piece and Flipkart by the kilo." A model that makes them create two
items to express that is asking them to encode an implementation detail, and it
recreates the exact duplicate-looking item list this ADR set out to remove.

**What decision 2 now says.** The item stays ONE row. The unit hangs off the
mapping:

- `item_channel_links.purchase_uom` — which unit this channel's SKU is bought
  in. NULL means the item's own `base_uom`, which is every single-unit item and
  therefore the default.
- `pack_qty` (decision 3, unchanged) keeps its meaning: how much of
  **that unit** one ordered pack is. So "buy it in kg" and "buy it in pieces"
  are one mechanism with a different answer, not two mechanisms.
- `po_lines.purchase_uom` records the unit the demand landed in, so the buy list
  never has to re-derive it from a link that may since have been re-pointed.
- `purchase_plan_lines` is keyed `(tenant, date, item, purchase_uom)`. Without
  the unit in that key the kg and the piece line for one item overwrite each
  other and whichever generated last silently wins.

The operator chooses the unit from a dropdown when they map the SKU — which is
the only place the choice can be made correctly, for the reason decision 3
already gives: Blinkit sends `1 unit (2 kg)` for the pack Flipkart calls
`1 unit`, so the file's wording cannot be trusted to tell two units apart.

**`product_group` is dead.** It existed only to make two rows look like one
product. One row needs no group.

**What this does NOT change.** Stock is still one balance per item in the
item's own unit, and only the buy line denominated in that unit nets off
against it; the others plan their full demand, which over-buys rather than
under-buys. Splitting stock per unit remains unbuilt and unneeded so far — see
"To revisit".

**Cost of the revision.** Migration 0026, and the grouping keys above. The
alternative-A objection in the original text — that a unit dimension would
reach 22 ledger posting sites — still holds and is still avoided: the ledger is
untouched, because the unit lives on the demand and the buy list, not on the
stock account.

## Why

**It costs nothing in the ledger.** The stock account key is
`<itemId>/<grade>` (`ledger.StockItem`), written at **22 posting sites across 8
modules** — `crt`, `dsp`, `grd`, `pck`, `pur`, `rtv`, `stk`, `vnd`. Because
each item carries exactly one unit, that key already identifies a unit-specific
pool. Two items means two accounts, with no change to the key format, no
migration of an append-only ledger, and no change to the nightly reconciliation.

**It matches what is physically true.** Two pools exist when there really are
two different things in the warehouse, and only then. Kiran Watermelon stays
one pool, because there is one watermelon.

**It puts the decision where the knowledge is.** The person mapping a SKU has
the pack in front of them. The parser only ever has a marketplace's wording,
and the wording is inconsistent between channels for the same pack.

**The identity fix and the unit fix become the same feature.** Mapping a
channel code to an item is the moment both questions are answered.

## Alternatives considered

### A. Add a unit-class dimension alongside `item_id` everywhere

Rejected as written — and note what Revision 2 did instead: it put the unit on
the demand rows and the buy list only, and left the stock ledger alone. The
objection below applies to carrying the dimension into the ledger, which is
still not done. It reaches 22 ledger posting sites across 8 modules, every table with
an `item_id` and a quantity, both clients, and requires rewriting the keys of an
append-only ledger. It would buy a second pool for **two items**, and would
wrongly split Kiran Watermelon and Dragon Fruit unless the unit were set by hand
anyway — at which point Decision 3 is doing the real work and the dimension is
redundant.

### B. Convert everything to kilograms at import

Rejected — this was the pre-existing behaviour and it is why the problem
surfaced. It needs an average weight per piece for every count-ordered SKU. That
number is typed once into a quarantine dialog and then silently scales every
future order: if a banana is 0.15 kg and someone typed 0.12, that line is
under-bought by 20% every day and nothing ever flags it.

### C. Keep the duplicates and merge only in reporting

Rejected. The buyer acts on the purchase list; a report that reconciles after
the fact does not stop him buying twice.

### D. Make `base_uom` per channel link rather than per item

Rejected. Stock, grading, packing and dispatch all need one unit per item to
mean anything. Pushing the unit down to the link puts a conversion between every
pair of modules.

## Consequences

**Easier**

- Linking a second channel's code to an existing item merges the demand
  immediately, with no aggregation change.
- The dangerous piece-to-kilogram estimate disappears from the daily path.
- Spelling drift (`200 g` / `200g` / `200 G`) stops forking anything once the
  UOM key is normalised, because the item's unit no longer depends on it.

**Harder**

- A genuine two-way item needs two rows created deliberately, and someone has to
  notice it is a two-way item. The signal is a channel SKU whose pack cannot be
  expressed in the mapped item's unit.
- ~~Item search, the item list and analytics must group by `product_group`~~ —
  moot under Revision 2, which keeps one row. The buy list does have to show an
  item's second unit as a continuation of the first rather than repeating the
  name, or two lines read as two products.

**To revisit**

- Stock is still one pool per item, in the item's own unit. A buy line in a
  different unit plans its full demand because it cannot net off against that
  pool. That is deliberate and safe while the second unit is a small share of
  the buy; if a piece-bought item starts carrying real piece stock, splitting
  the ledger per unit needs its own ADR — it reaches 22 posting sites.
- `product_group` was never built and is not needed under Revision 2.

## Rollout

Staged, each stage independently useful and independently shippable.

1. **Normalise the UOM key** on write and lookup (case, spaces, punctuation), so
   `200 g` / `200g` / `200 G` are one key. Kills a large share of quarantine
   volume on its own and touches nothing else.
2. **Stop the duplicate factory.** Remove the auto-create path; unmatched codes
   quarantine. Drop the pre-filled channel-code/channel-name defaults from the
   quarantine create form.
3. **Suggest matches in quarantine**, ranked by normalised name and word set
   (which catches all 8 of the known duplicate pairs), suggestion always
   confirmed by a human, never auto-applied.
4. **Pack definition on the link.** `item_channel_links` learns what one unit of
   the SKU is in the item's base UOM; set at mapping time, immutable to imports.
5. **Free the base unit.** Allow `piece` and `pack` as `base_uom`; convert the
   15 pieces-only items. Remove the `base_uom = 'kg'` guard on the learn-UOM
   branch.
6. **Merge tool.** Merge the 8 known duplicate pairs using the existing
   `moveCodesTo` primitive (which already moves links and aliases to a survivor
   and records `replaced_by_item_id`). Done 2026-07-31; all 8 merged, 76 PO
   lines moved. The product-group half was dropped by Revision 2.
7. **One item, several units** (Revision 2). Migration 0026; the mapping grid
   and the item screen both collect the unit when a SKU is mapped.

Stages 1–3 stop the bleeding and need no schema change. Stages 4–6 deliver the
separated purchase list.
