# ADR 0005 — Segregation reserves against packed stock

Date: 2026-07-27 · Status: accepted (implemented — migration 0014, `seg.confirmLine` guard, `ledger.LockBalance`, `GET /segregation/over-reserved`)

## Context

Packed stock is a single per-item ledger account, key `<itemId>/P` (grade is
carried in the posting `Meta`, not the key). Packing posts `+good_qty` to it;
dispatch send-off debits it.

Segregation splits that packed output into per-`(store, item, grade,
work_order_line_id)` lines. `confirmLine` (`PATCH /segregation/lines/{id}`) sets
`confirmed_qty` and flips `status` to `confirmed` — **and today it checks
nothing against `<itemId>/P`.** Confirmation is treated as a free split of an
infinite resource, but the resource (packed stock) is finite and shared across
every store that wants that item.

So this invariant is currently unenforced:

> For each item, Σ(`confirmed_qty` of confirmed, not-yet-dispatched segregation
> lines) ≤ current `<itemId>/P` balance.

When it is violated, nothing notices until send-off. In production this
produced trip **241**: three stores' apple lines summed to 0.6 kg confirmed,
but only 0.5 kg was packed-and-present (the rest had shipped on earlier trips).
The whole van was blocked with a vague "packed stock does not cover this
dispatch".

**A symptom fix already shipped** (this session): send-off now *ships-and-shorts*
— it caps each item's debit at the available `P` balance, splits the shortfall
proportionally across stores, and reports it, so a van is never grounded by a
small gap. That is the correct **last line of defence**, and it stays. It does
not address the **cause**: the over-claim is allowed to form in the first place,
so a supervisor can mark a store "ready" for stock that does not exist, and only
discovers it at the gate.

This ADR specs the root fix: make segregation confirmation reserve against
packed stock, exactly as work-order allotment already reserves against graded
stock (FR-PCK-03).

### The pattern to mirror (FR-PCK-03, already in the codebase)

Work-order creation refuses to allot more of a grade than is unreserved:

```
unreservedStock(item, grade) = usableGradedStock(item, grade) − ReservedFor(item, grade)
ReservedFor(item, grade)     = Σ GREATEST(target_qty − consumed, 0)
                               over work_order_lines in ('assigned','in_progress')
```

We want the packed-level analogue.

### Facts that shape the design

- `dispatch_lines.segregation_line_id` exists, so "not-yet-dispatched" is
  derivable: a confirmed line with no `dispatch_line` referencing it.
- `P` is **item-level**, not per-grade. A store's grade-A and grade-B apple
  both draw from the same `<itemId>/P` pool, so the reservation must sum across
  grades at the **item** level.
- The ledger already row-locks a `ledger_accounts` row when it *posts*. Reserve-
  at-confirm *reads* the balance without posting, so it needs its own
  serialization (below) or two concurrent confirms of the same item both pass a
  stale check.
- No index today on `dispatch_lines(segregation_line_id)` or
  `segregation_lines(tenant_id, item_id, status)` — the reservation query wants
  both.
- `confirmLine` does not currently gate on day-close.

## Decision

Enforce the invariant **at confirm time** (Option A). Define, per item:

```
reservedPacked(item) = Σ confirmed_qty
                       over segregation_lines sl
                       where sl.item_id = item
                         and sl.status  = 'confirmed'
                         and not exists (dispatch_line dl
                                         where dl.segregation_line_id = sl.id)

unreservedP(item)    = balance(<item>/P) − reservedPacked(item)
```

Confirming a line for quantity `Q` requires:

```
Q ≤ unreservedP(item) + priorReservationOfThisLine
```

`priorReservationOfThisLine` is the line's existing `confirmed_qty` if it is
already confirmed (re-confirm / adjust); 0 otherwise. This lets a supervisor
*lower* a confirmation or re-confirm the same quantity without tripping on stock
its own earlier confirmation already reserved.

Adjusting **down** is always allowed. Adjusting **up** or confirming a new line
is allowed only up to `unreservedP`. Over the limit → **409** naming the number:
*"only 0.5 kg of Apple Red Delicious is packed and unclaimed; this line asks for
0.6"*.

Reservation is derived from existing rows — **no new columns**. Two supporting
indexes are added.

## Options Considered

### Option A — Reserve at confirm (recommended)

Check-and-reserve in `confirmLine`, mirroring FR-PCK-03 at the packed level.

| Dimension | Assessment |
|-----------|------------|
| Complexity | Low–Med — one query + one lock in an existing handler |
| Data model | None (derive from rows) + 2 indexes |
| Correctness | Enforces the invariant at the moment it can be violated |
| Team familiarity | High — same shape as existing `ReservedFor`/`unreservedStock` |
| Blast radius | `confirmLine` only; send-off unchanged |

**Pros:** the over-claim can never form; the error appears where the human is
making the decision (confirming a store), not at the gate; symmetric with
packing's existing guard, so it reads as "the same idea, one stage later".
**Cons:** needs explicit serialization on the item's `P` account row to be
race-free; a legitimately re-packed line must reopen (handled — see
Consequences); pre-existing over-confirmed lines need a one-time story.

### Option B — Reserve at completion

Leave line confirms free; enforce Σ ≤ P only when the store is marked complete.

| Dimension | Assessment |
|-----------|------------|
| Complexity | Low |
| Correctness | Coarser — a store passes/fails as a block |
| UX | Worse — the failure names a store, not the offending item/line |

**Pros:** fewer checks; completion is already the "commit" gesture.
**Cons:** the gap still forms and lingers on individual lines; the error is
late-ish and blames the whole store; a completed store can still be undermined
by a *later* store confirming the same item first. Weaker than A for the same
work.

### Option C — Event-sourced packed allocation per store

Give packed stock a store dimension: reserve by posting to a
`<itemId>/<storeId>/P` allocation account at confirm, releasing at dispatch.

| Dimension | Assessment |
|-----------|------------|
| Complexity | High — new account kind, posting/reversal lifecycle |
| Data model | New ledger semantics, reversal on un-confirm/split |
| Correctness | Strongest; fully auditable reservations |
| Cost | Touches ledger, dispatch, completion-revoke, day-close, verify |

**Pros:** reservations become first-class, auditable ledger facts; concurrency
falls out of the existing per-account row lock.
**Cons:** large surface for a problem Option A solves by derivation; every
un-confirm, split, re-pack and revoke needs a compensating posting; raises the
bar on `ledger.Verify`. Over-engineered for current scale.

### Option D — Keep only the symptom fix

Do nothing further; rely on send-off ship-and-short.

| Dimension | Assessment |
|-----------|------------|
| Complexity | Zero |
| Correctness | Symptom handled, cause remains |

**Pros:** already shipped; vans always move.
**Cons:** a supervisor can still mark a store ready for stock that isn't there
and only learn at the gate; fill-rate silently absorbs avoidable shortfalls; the
"why did this happen" recurs. Acceptable only if reserve-at-confirm is deferred.

## Trade-off analysis

The decision is really A vs C: **derive the reservation** or **materialize it**.
C is strictly more powerful and strictly more expensive, and its extra power
(auditable per-store reservations, free concurrency) is not something the
product needs today — nobody is asking "show me the reservation history". A
gets the invariant for a fraction of the surface by computing
`reservedPacked` from rows that already exist, and it matches a pattern the team
has already built and tested once. B is a strictly weaker A. D leaves a real
cause in place.

Choose **A**, with C noted as the escalation path if reservations ever need to
be inspectable or if confirm-time contention becomes hot enough that a derived
`SUM` per confirm is measurably costly.

## Consequences

**Easier**
- A store cannot be confirmed/completed for stock that isn't packed. The "ready"
  signal becomes trustworthy.
- The failure is legible and early: it names the item and the available packed
  quantity, at the confirm tap.
- Ship-and-short becomes a true backstop for genuine races (e.g. concurrent
  send-offs), not the routine catch-all.

**Harder / to watch**
- **Concurrency.** Check-then-reserve must be atomic per item. `confirmLine`
  will `SELECT … FOR UPDATE` the `ledger_accounts` row for `<item>/P` (creating a
  zero-balance row first if absent, as the ledger poster already does) before
  computing `reservedPacked`, so two confirms of the same item serialize on the
  same row the eventual dispatch debit uses. This is the one subtle bit and gets
  a dedicated concurrency test.
- **Re-packing reopens.** ADR-adjacent behaviour already shipped: new packing
  for a completed store *revokes* the completion (materializeSegregation deletes
  the `segregation_completions` row). Under this ADR the newly materialized line
  is `pending`, and confirming it is subject to the new check against the *now
  larger* `P` (the re-pack posted more). Consistent — no special case.
- **Split.** `POST /segregation/lines/{id}/split` divides one confirmed line
  into two. Total `confirmed_qty` across the split parts must be **conserved**,
  so `reservedPacked` is unchanged and the split needs no re-check. The spec:
  split validates `Σ parts == original confirmed_qty` and preserves status;
  covered by test.
- **Day-close.** Add the same `DayClosed` guard `confirmDispatch` uses, so a
  closed day rejects new confirms (currently ungated). Small, correct, and it
  keeps the reservation set stable after close.
- **Adjust-down / un-confirm frees stock** immediately for other stores, because
  `reservedPacked` drops the moment `confirmed_qty` drops or status leaves
  `confirmed`. No reversal bookkeeping — that's the payoff of deriving.

**Pre-existing over-confirmed lines (migration)**
- There are already confirmed lines whose Σ exceeds `P` (that is what produced
  241). We do **not** auto-un-confirm them — silently retracting a supervisor's
  confirmation is worse than the gap, and the send-off ship-and-short already
  drains them safely and visibly.
- Instead ship a **read-only reconciliation report** (admin): per item/date where
  `reservedPacked > balance(P)`, list the offending confirmed-undispatched lines
  and the overage, so the gap is visible and can be corrected by hand (adjust a
  line down, or dispatch/short it). The new invariant binds all confirms *after*
  deploy; history drains through the backstop.
- No destructive migration. One data migration only: the two indexes.

## Data-model changes

No new columns. Two indexes:

```sql
CREATE INDEX segregation_item_status
    ON segregation_lines (tenant_id, item_id, status);
CREATE INDEX dispatch_lines_segregation
    ON dispatch_lines (tenant_id, segregation_line_id)
    WHERE segregation_line_id IS NOT NULL;
```

The first serves `reservedPacked`'s grouping; the second serves the
`NOT EXISTS (dispatch_line …)` anti-join it depends on.

## API / behaviour changes

- `PATCH /segregation/lines/{id}` (`confirmLine`):
  - Lock `<item>/P` (`SELECT … FOR UPDATE`, insert-if-absent).
  - Compute `unreservedP(item)` excluding this line's prior reservation.
  - If requested `confirmed_qty` (default = `packed_qty`) exceeds it →
    **409** with a message naming the packed-and-unclaimed quantity and the ask.
  - Otherwise proceed as today.
  - Add the `DayClosed` guard.
- `POST /segregation/lines/{id}/split`: assert `Σ parts == original
  confirmed_qty`; status preserved; no P re-check.
- `confirmDispatch`: **unchanged** — ship-and-short stays as the backstop.
- New `GET /segregation/over-reserved?date=` (admin, `SEG:read`): the
  reconciliation report for the migration window. Can be retired once history is
  clean.

The mobile app needs **no change** — it already renders the server's 409 message
verbatim on the segregation screen. A follow-up could pretty-print it, but the
verbatim number ("only 0.5 kg packed and unclaimed") is already actionable.

## Test plan

**Unit** (no DB) — factor the reservation arithmetic into a pure helper
`unreserved(pBalance, reserved, ownPrior)` and table-test: exact fit, over by a
hair, adjust-down, re-confirm same qty, own-prior credit, zero P.

**Integration** (mirror `b4_midday` / `e2e_day`):
1. Pack 10 kg to store A; confirm 10 → **ok**.
2. Second store B wants 5 of the same item, nothing more packed → confirm
   **409**, message names "0 of … unclaimed".
3. Pack 5 more (P now 15, A reserves 10) → B confirm 5 → **ok**.
4. Adjust A down to 6 → B may now confirm up to 9 → **ok**.
5. Grade split: confirm grade-A and grade-B lines for one item against the shared
   item-level P; the sum, not either grade alone, is what's checked.
6. Dispatch A, send off; A's reservation releases; the freed P is confirmable by
   a late store.
7. Split a confirmed line; total confirmed conserved; no new reservation; still
   dispatchable.
8. Concurrency: two goroutines confirm the same item against a P that fits only
   one; exactly one succeeds, the other 409s (proves the `FOR UPDATE`).
9. Regression: the full-coverage `e2e` day still confirms and sends off with zero
   shortfalls (the guard is invisible when stock is ample).

## Rollout

1. Indexes migration (0014) — online, non-blocking.
2. `confirmLine` guard + `DayClosed` + split conservation, behind normal deploy;
   ship-and-short remains.
3. `GET /segregation/over-reserved` report; run it against the live preview,
   hand-correct the existing 241-class overages.
4. Watch the send-off shortfall report: once it trends to empty on normal days,
   the backstop is only catching genuine races and the reconciliation report can
   be retired.

No app release required for correctness.

## Action items

1. [ ] Migration 0014: the two indexes.
2. [ ] Pure helper `unreserved(...)` + unit tests.
3. [ ] `reservedPacked(ctx, tx, item)` in `seg` (derive; `FOR UPDATE` the P row).
4. [ ] `confirmLine`: reservation check (own-prior credit) → 409; `DayClosed` guard.
5. [ ] `splitLine`: assert confirmed-qty conservation.
6. [ ] `GET /segregation/over-reserved` admin report.
7. [ ] Integration tests 1–9 above; keep `e2e` green.
8. [ ] Run the report on live preview; hand-correct existing overages.
9. [ ] Supersede the "why did 241 happen" note once shortfalls trend empty.
