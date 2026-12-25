#!/usr/bin/env python3
"""The bulk unit-correction path, end to end against the LOCAL API.

Reproduces the client's situation: a piece-ordered SKU mapped with no unit, so
the buy list shows kilos; then corrects it and checks the demand actually moves.
"""
import sys, json, datetime
sys.path.insert(0, '.')
src = open('test_multichannel_create.py').read().split('print("=== A.')[0]
exec(src)

print(f"run={RUN} day={DAY}\n")

# ---------------------------------------------------------------- setup
st, b = call("POST", "/items", body={
    "productCode": f"BETEL-{RUN}", "nameEn": f"Betel Leaves {RUN}", "baseUom": "kg",
    "uomConversions": {"5 pieces": 0.4},
})
item = b.get("id")
record("setup item created", st == 201 and item, f"status={st}")

# Mapped with NO purchase unit — exactly how the quarantine screen used to do it.
st, lb = call("POST", f"/items/{item}/channel-links", body={
    "channelId": CH["BLINKIT"], "channelCode": f"BLK-BETEL-{RUN}",
})
record("mapped with no unit chosen", st == 201, f"status={st}")

st, ib = call("POST", "/imports", files={
    "file": ("b.xlsx", xlsx([HDR, ["JBP-01", f"BLK-BETEL-{RUN}", f"Betel Leaves {RUN}", 4, "5 pieces", 30]]),
             XLSX_MIME),
    "channelId": CH["BLINKIT"], "fulfilmentDate": DAY})
record("indent imported and matched", st == 201, f"status={st}")

# ---------------------------------------------------------------- the symptom
st, pb = call("GET", f"/purchase-plans/{DAY}")
line = next((l for l in pb.get("lines", []) if l.get("itemId") == item), None)
record("THE SYMPTOM: a piece order lands on the buy list in kg",
       line is not None and line.get("baseUom") == "kg",
       f"unit={line and line.get('baseUom')} qty={line and line.get('computedQty')}")

# ---------------------------------------------------------------- the review list
st, mb = call("GET", "/channel-links?unitSet=0")
mine = [m for m in mb.get("mappings", []) if m["channelCode"] == f"BLK-BETEL-{RUN}"]
record("mapping appears in the 'no unit chosen' list", st == 200 and len(mine) == 1,
       f"status={st} matched={len(mine)}")
if mine:
    record("…and it reports the orders waiting under it", mine[0]["upcomingRows"] >= 1,
           f"upcomingRows={mine[0]['upcomingRows']} (this is what makes it urgent)")
    link_id = mine[0]["linkId"]

    # ------------------------------------------------------------ the guard
    st, eb = call("PATCH", f"/items/{item}/channel-links/{link_id}",
                  body={"purchaseUom": "piece"})
    msg = str(eb.get("error") or eb.get("message") or "")
    record("switching to pieces with NO pack size is refused", st == 400, f"status={st}")
    record("…and the refusal says what it needs", "piece" in msg and "pack size" in msg,
           f"msg={msg[:80]}")

    # ------------------------------------------------------------ the fix
    st, rb = call("PATCH", f"/items/{item}/channel-links/{link_id}",
                  body={"purchaseUom": "piece", "packQty": "5"})
    record("switching to pieces WITH the pack size succeeds", st == 200,
           f"status={st} linesMoved={rb.get('linesMoved')} days={rb.get('daysRebuilt')}")
    record("…and it reports the order lines it moved", (rb.get("linesMoved") or 0) >= 1,
           f"linesMoved={rb.get('linesMoved')}")

    # ------------------------------------------------------------ the proof
    st, pb2 = call("GET", f"/purchase-plans/{DAY}")
    line2 = next((l for l in pb2.get("lines", []) if l.get("itemId") == item), None)
    record("THE FIX: the buy list now reads in pieces",
           line2 is not None and line2.get("baseUom") == "piece",
           f"unit={line2 and line2.get('baseUom')}")
    # 4 ordered packs x 5 pieces = 20 pieces (before buffer/wastage).
    qty = (line2 or {}).get("computedQty", "")
    record("…and the quantity was RECOMPUTED, not relabelled",
           str(qty).startswith("20"),
           f"qty={qty} — want 20 (4 packs x 5), not the old kg figure")

    st, lb2 = call("GET", f"/items/{item}/channel-links")
    saved = next((l for l in lb2.get("links", []) if l["channelCode"] == f"BLK-BETEL-{RUN}"), None)
    record("…and the mapping itself remembers the unit",
           saved and saved.get("purchaseUom") == "piece",
           f"purchaseUom={saved and saved.get('purchaseUom')} packQty={saved and saved.get('packQty')}")

    st, mb2 = call("GET", "/channel-links?unitSet=0")
    still = [m for m in mb2.get("mappings", []) if m["channelCode"] == f"BLK-BETEL-{RUN}"]
    record("…and it leaves the 'no unit chosen' backlog", len(still) == 0,
           f"still listed={len(still)}")

print("\n" + "=" * 72)
p = sum(1 for _, s, _ in results if s == "PASS")
f = sum(1 for _, s, _ in results if s == "FAIL")
print(f"PASS {p}   FAIL {f}")
for label, status, detail in results:
    if status != "PASS":
        print(f"  {status}: {label} — {detail}")
sys.exit(1 if f else 0)
