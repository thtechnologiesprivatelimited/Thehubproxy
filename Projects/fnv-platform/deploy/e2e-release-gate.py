#!/usr/bin/env python3
"""The purchase-list release gate, against the LOCAL API.

The phone must show nothing until somebody releases the day — and must be able
to tell "not released yet" apart from "nothing to buy".
"""
import sys
src = open('test_multichannel_create.py').read().split('print("=== A.')[0]
exec(src)

print(f"run={RUN} day={DAY}\n")

# An item and a mapping, so the import produces a real buy list.
st, b = call("POST", "/items", body={
    "productCode": f"REL-{RUN}", "nameEn": f"Release Test {RUN}", "baseUom": "kg",
    "channelLinks": [{"channelId": CH["BLINKIT"], "channelCode": f"BLK-REL-{RUN}"}]})
item = b.get("id")
record("setup: item mapped", st == 201, f"status={st}")

st, ib = call("POST", "/imports", files={
    "file": ("b.xlsx", xlsx([HDR, ["JBP-01", f"BLK-REL-{RUN}", f"Release Test {RUN}", 10, "kg", 25]]),
             XLSX_MIME),
    "channelId": CH["BLINKIT"], "fulfilmentDate": DAY})
record("setup: indent imported", st == 201, f"status={st}")

# ---------------------------------------------------------------- the gate
st, pb = call("GET", f"/purchase-plans/{DAY}")
record("admin CAN see the plan straight after import",
       st == 200 and len(pb.get("lines", [])) >= 1,
       f"lines={len(pb.get('lines', []))} — the plan is still built automatically")
record("…and it is marked NOT released", pb.get("released") is False,
       f"released={pb.get('released')}")

st, prog = call("GET", f"/purchases/progress?date={DAY}")
record("THE FIX: the phone sees NOTHING before release",
       st == 200 and len(prog.get("progress", [])) == 0,
       f"rows={len(prog.get('progress', []))}")
record("…and is told WHY, not just handed an empty list",
       prog.get("released") is False,
       "released=false lets the app say 'not ready yet' instead of 'nothing to buy'")

# ---------------------------------------------------------------- releasing
st, rb = call("POST", f"/purchase-plans/{DAY}/release", body={})
record("releasing a complete day succeeds", st == 200, f"status={st}")

st, prog2 = call("GET", f"/purchases/progress?date={DAY}")
mine = [r for r in prog2.get("progress", []) if r.get("itemId") == item]
record("the phone now sees the list", len(mine) == 1 and prog2.get("released") is True,
       f"rows={len(prog2.get('progress', []))} released={prog2.get('released')}")

st, pb2 = call("GET", f"/purchase-plans/{DAY}")
record("…and the admin sees who released it and when",
       pb2.get("released") is True and pb2.get("releasedBy"),
       f"releasedBy={pb2.get('releasedBy')} at={str(pb2.get('releasedAt'))[:16]}")

# ---------------------------------------------------------------- withdraw
st, wb = call("POST", f"/purchase-plans/{DAY}/withdraw", body={})
record("withdrawing takes it back off the phones", st == 200, f"status={st}")
st, prog3 = call("GET", f"/purchases/progress?date={DAY}")
record("…and the phone is empty again", len(prog3.get("progress", [])) == 0,
       f"rows={len(prog3.get('progress', []))}")

# ---------------------------------------------------------------- incomplete
DAY2 = None
import datetime
for offset in range(1, 400):
    d = (datetime.date.today() + datetime.timedelta(days=offset)).isoformat()
    st, ind = call("GET", f"/indents?date={d}")
    if not ind.get("indents"):
        DAY2 = d
        break

st, ib2 = call("POST", "/imports", files={
    "file": ("b2.xlsx", xlsx([
        HDR,
        ["JBP-01", f"BLK-REL-{RUN}", f"Release Test {RUN}", 5, "kg", 25],
        # A code nobody has mapped — this day is incomplete.
        ["JBP-01", f"BLK-UNMAPPED-{RUN}", f"Mystery Produce {RUN}", 3, "kg", 40],
    ]), XLSX_MIME),
    "channelId": CH["BLINKIT"], "fulfilmentDate": DAY2})
record("setup: a day with an unmapped code", st == 201, f"status={st} day={DAY2}")

st, eb = call("POST", f"/purchase-plans/{DAY2}/release", body={})
msg = str(eb.get("error") or eb.get("message") or "")
record("releasing an INCOMPLETE day is refused by default", st == 409, f"status={st}")
record("…and the refusal explains what is missing",
       "incomplete" in msg.lower() and "map" in msg.lower(), f"msg={msg[:100]}")

st, fb = call("POST", f"/purchase-plans/{DAY2}/release", body={"evenThoughIncomplete": True})
record("…but can be released deliberately", st == 200,
       f"status={st} — some days the unmapped codes are for a channel nobody buys today")

st, prog4 = call("GET", f"/purchases/progress?date={DAY2}")
record("…and then the phone sees it", len(prog4.get("progress", [])) >= 1,
       f"rows={len(prog4.get('progress', []))}")

# ---------------------------------------------------------------- empty day
DAY3 = None
for offset in range(1, 400):
    d = (datetime.date.today() + datetime.timedelta(days=offset)).isoformat()
    st, ind = call("GET", f"/indents?date={d}")
    if not ind.get("indents"):
        DAY3 = d
        break
st, nb = call("POST", f"/purchase-plans/{DAY3}/release", body={})
record("releasing a day with nothing on it is refused", st == 409,
       f"status={st} — an empty released list sends buyers out with no list at all")

print("\n" + "=" * 72)
p = sum(1 for _, s, _ in results if s == "PASS")
f = sum(1 for _, s, _ in results if s == "FAIL")
print(f"PASS {p}   FAIL {f}")
for label, status, detail in results:
    if status != "PASS":
        print(f"  {status}: {label} — {detail}")
sys.exit(1 if f else 0)
