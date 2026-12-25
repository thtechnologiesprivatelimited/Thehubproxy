#!/usr/bin/env python3
"""End-to-end walkthrough of all 13 developer requests against the LOCAL API.

Drives the real HTTP API as real roles. Every check states what it expected and
what it got, so a pass is evidence rather than an assertion. Anything that
cannot be exercised is reported as SKIP with the reason — never as a pass.
"""
import json, os, subprocess, sys, urllib.request, urllib.error, uuid

SCR = os.path.dirname(os.path.abspath(__file__))
BASE = "http://localhost:8080/api/v1"
TOK = {r: open(f"{SCR}/tok.{r}").read().strip()
       for r in ("admin", "supervisor", "packer", "driver")}

results = []          # (request-no, label, status, detail)
def record(no, label, ok, detail=""):
    # `x and y` yields y, so callers can hand us a string. Only None means SKIP.
    if ok is not None:
        ok = bool(ok)
    results.append((no, label, "PASS" if ok is True else ("SKIP" if ok is None else "FAIL"), detail))
    mark = {True: "  ok  ", None: " skip ", False: " FAIL "}[ok]
    print(f"[{mark}] #{no:<2} {label}" + (f"  — {detail}" if detail else ""))

def call(method, path, role="admin", body=None, files=None, raw=False):
    url = BASE + path
    headers = {"Authorization": "Bearer " + TOK[role], "Idempotency-Key": str(uuid.uuid4())}
    data = None
    if files is not None:
        boundary = "----e2e" + uuid.uuid4().hex
        parts = []
        for k, v in files.items():
            if isinstance(v, tuple):
                fn, content, ctype = v
                parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"; filename=\"{fn}\"\r\n"
                             f"Content-Type: {ctype}\r\n\r\n".encode() + content + b"\r\n")
            else:
                parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode())
        parts.append(f"--{boundary}--\r\n".encode())
        data = b"".join(parts)
        headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    elif body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req) as r:
            payload = r.read()
            if raw:
                return r.status, payload, r.headers.get("Content-Type", "")
            return r.status, (json.loads(payload) if payload else {})
    except urllib.error.HTTPError as e:
        payload = e.read()
        if raw:
            return e.code, payload, e.headers.get("Content-Type", "")
        try:
            return e.code, json.loads(payload)
        except Exception:
            return e.code, {"raw": payload[:200].decode(errors="replace")}

# Every run uses fresh codes AND its own fulfilment date. Re-running must
# exercise the real create paths, not trip over its own leftovers and report the
# product as broken — the API correctly refuses a second indent for a
# channel+date it already has, which is a feature, not a failure.
RUN = uuid.uuid4().hex[:6].upper()
import datetime
DAY = (datetime.date(2026, 9, 1) + datetime.timedelta(days=int(RUN, 16) % 700)).isoformat()
HDR = ["Store Code", "Item Code", "Item Name", "Qty", "UOM", "Rate"]


def xlsx(rows):
    """Minimal .xlsx the importer can read, built with openpyxl if present."""
    import zipfile, io
    # Build a bare-bones xlsx by hand: one sheet, inline strings.
    def cell(ref, v):
        if isinstance(v, (int, float)):
            return f'<c r="{ref}"><v>{v}</v></c>'
        esc = str(v).replace("&", "&amp;").replace("<", "&lt;")
        return f'<c r="{ref}" t="inlineStr"><is><t>{esc}</t></is></c>'
    cols = "ABCDEFGHIJ"
    xml_rows = []
    for ri, row in enumerate(rows, start=1):
        cs = "".join(cell(f"{cols[ci]}{ri}", v) for ci, v in enumerate(row))
        xml_rows.append(f'<row r="{ri}">{cs}</row>')
    sheet = ('<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
             f'<sheetData>{"".join(xml_rows)}</sheetData></worksheet>')
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml",
                   '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                   '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                   '<Default Extension="xml" ContentType="application/xml"/>'
                   '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                   '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                   '</Types>')
        z.writestr("_rels/.rels",
                   '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
                   '</Relationships>')
        z.writestr("xl/workbook.xml",
                   '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                   'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                   '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels",
                   '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
                   '</Relationships>')
        z.writestr("xl/worksheets/sheet1.xml", sheet)
    return buf.getvalue()


print("=" * 78)
print(f"NILGIRI FnV — end-to-end feature test against the LOCAL database  [run {RUN}]")
print("=" * 78)

# ---------------------------------------------------------------- setup
st, chans = call("GET", "/channels")
CH = {c["code"]: c["id"] for c in chans.get("channels", [])}
print(f"\nchannels: {', '.join(sorted(CH))}\nfulfilment date for this run: {DAY}\n")

# Stores for both channels (import auto-creates them, but be explicit).
def ensure_store(chan_id, code):
    """Stores hang off their channel: POST /channels/{id}/stores."""
    st, b = call("POST", f"/channels/{chan_id}/stores",
                 body={"storeCode": code, "name": code, "city": "Jabalpur"})
    if st not in (200, 201, 409):
        print(f"    ! store {code}: HTTP {st} {json.dumps(b)[:120]}")
    return st in (200, 201, 409)

ensure_store(CH["BLINKIT"], "JBP-01")
ensure_store(CH["FLIPKART"], "JBP-01")

# ---------------------------------------------------------------- #1 + #2 + #5
# Two channels order the same produce under different names and units.
blk = [HDR, ["JBP-01", f"BLK-CHILLI-{RUN}", f"Green Chilli {RUN}", 5, "kg", 40]]
flp = [HDR, ["JBP-01", f"FLP-CHILLI-{RUN}", f"Chilli Green {RUN}", 3, "1 unit", 12]]
XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
st1, b1 = call("POST", "/imports", files={
    "file": ("blinkit.xlsx", xlsx(blk), XLSX_MIME),
    "channelId": CH["BLINKIT"], "fulfilmentDate": DAY})
st2, b2 = call("POST", "/imports", files={
    "file": ("flipkart.xlsx", xlsx(flp), XLSX_MIME),
    "channelId": CH["FLIPKART"], "fulfilmentDate": DAY})
imported = st1 in (200, 201) and st2 in (200, 201)
record(1, "import two channels", imported, f"blinkit={st1} flipkart={st2}")

if not imported:
    print(f"\n  blinkit body: {json.dumps(b1)[:300]}")
    print(f"  flipkart body: {json.dumps(b2)[:300]}\n")

# Unmatched codes must quarantine, NOT auto-create items.
st, plan = call("GET", f"/purchase-plans/{DAY}")
unmapped = plan.get("unmappedRows", 0)
record(1, "unmatched codes quarantine (no auto-create)", unmapped >= 2,
       f"{unmapped} rows waiting, buy list complete={plan.get('complete')}")

# The mapping grid pairs them across channels.
st, grid = call("GET", f"/orders/mapping-grid?date={DAY}")
record(1, "mapping grid lists the unmapped codes", st == 200 and len(grid.get("rows", [])) > 0,
       f"HTTP {st}, {len(grid.get('rows', []))} rows, channels={grid.get('channels')}")

# Map BOTH codes to ONE item, each with its own purchase unit.
st, item = call("POST", "/items", body={"productCode": f"E2E-CHILLI-{RUN}",
                                        "nameEn": f"Green Chilli {RUN}", "baseUom": "kg"})
ITEM = item.get("id")
record(2, "create one item for both channel SKUs", st in (200, 201), f"HTTP {st}")

adopted = []
for chan, code, name, uom in [(CH["BLINKIT"], f"BLK-CHILLI-{RUN}", "Green Chilli", "kg"),
                              (CH["FLIPKART"], f"FLP-CHILLI-{RUN}", "Chilli Green", "piece")]:
    st, lb = call("POST", f"/items/{ITEM}/channel-links",
                  body={"channelId": chan, "channelCode": code, "channelName": name,
                        "purchaseUom": uom, "packQty": "1"})
    adopted.append((st, lb.get("rowsAdopted")))
record(2, "map each SKU with its own unit (kg / piece)",
       all(s in (200, 201) for s, _ in adopted), f"adopted rows: {[a for _, a in adopted]}")

st, plan = call("GET", f"/purchase-plans/{DAY}")
mine = [l for l in plan.get("lines", []) if l.get("itemId") == ITEM]
units = sorted(l.get("baseUom") for l in mine)
record(5, "ONE item -> TWO buy lines, one per unit", len(mine) == 2 and units == ["kg", "piece"],
       f"{len(mine)} lines, units={units}, qty={[l['inputs']['poQty'] for l in mine]}")
record(5, "buy list reports itself complete once mapped", plan.get("complete") is True,
       f"complete={plan.get('complete')}, unmapped={plan.get('unmappedRows')}")

# ---------------------------------------------------------------- #4 vendors by item
st, vb = call("POST", "/vendors", body={"name": f"E2E Mandi {RUN}", "type": "mandi",
                                        "phone": "9" + uuid.uuid4().hex[:9], "openingBalance": "0"})
VENDOR = vb.get("id")
st_all, allv = call("GET", "/vendors")
st, before = call("GET", f"/items/{ITEM}/vendors")
call("POST", f"/items/{ITEM}/vendors", body={"vendorId": VENDOR})
st, after = call("GET", f"/items/{ITEM}/vendors")
st, filtered = call("GET", f"/vendors?itemId={ITEM}")
record(4, "item starts with no suppliers -> full book offered",
       before.get("allVendorsOffered") is True, f"allVendorsOffered={before.get('allVendorsOffered')}")
record(4, "after linking, buy screen offers only that supplier",
       len(filtered.get("vendors", [])) == 1 and after.get("allVendorsOffered") is False,
       f"{len(allv.get('vendors', []))} vendors total -> {len(filtered.get('vendors', []))} offered")
st_bad, _ = call("GET", "/vendors?itemId=not-a-uuid")
record(4, "malformed itemId is refused, not silently unfiltered", st_bad == 400, f"HTTP {st_bad}")

# ---------------------------------------------------------------- #3 crate purchase
st, ci = call("POST", "/items", body={"productCode": f"E2E-CRATE-{RUN}", "nameEn": f"Crate Tomato {RUN}",
                                      "baseUom": "kg", "crateKg": "25"})
CRATE_ITEM = ci.get("id")
st, pu = call("POST", "/purchases", role="supervisor",
              body={"vendorId": VENDOR, "fulfilmentDate": DAY,
                    "lines": [{"itemId": CRATE_ITEM, "qty": "3", "uom": "crate", "rate": "20",
                               "cratesTaken": 3}]})
crate_ok = st in (200, 201)
qty_booked = None
if crate_ok:
    import subprocess as sp
    qty_booked = sp.run(["psql", "postgres://fnv:fnv@127.0.0.1:5432/fnv_local?sslmode=disable", "-tAc",
                         f"SELECT trim_scale(qty)::text FROM purchase_lines WHERE item_id='{CRATE_ITEM}'"],
                        capture_output=True, text=True).stdout.strip()
record(3, "3 crates x 25 kg is booked as 75 kg", crate_ok and qty_booked == "75",
       f"HTTP {st}, qty booked = {qty_booked}")

# ---------------------------------------------------------------- #6 goods-in gate
st, si = call("POST", "/stock-ins", role="supervisor",
              body={"fulfilmentDate": DAY, "vendorId": VENDOR, "itemId": ITEM,
                    "netQty": "100", "rate": "40"})
SI = si.get("id")
st_pre, body_pre = call("POST", f"/stock-ins/{SI}/confirm", role="supervisor")
record(6, "stock-in refused before the gate", st_pre == 409, f"HTTP {st_pre}")

png = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108020000009077"
                    "53de0000000c4944415408d763f8ffff3f0005fe02fea735c8a20000000049454e44ae426082")
st_g, gate = call("POST", f"/stock-ins/{SI}/gate", role="admin",
                  files={"verifiedQty": "90", "note": "e2e: two crates light",
                         "file": ("gate.png", png, "image/png")})
record(6, "gate records 90 against 100 and flags the gap",
       st_g == 200 and gate.get("difference") == "-10" and gate.get("mismatch") is True,
       f"HTTP {st_g}, {gate.get('recordedQty')}->{gate.get('verifiedQty')}, proof={gate.get('hasProof')}")

st_re, _ = call("POST", f"/stock-ins/{SI}/gate", role="admin", files={"verifiedQty": "100"})
record(6, "gate cannot be re-entered to erase the gap", st_re == 409, f"HTTP {st_re}")

st_post, _ = call("POST", f"/stock-ins/{SI}/confirm", role="supervisor")
record(6, "stock-in confirms once gated", st_post == 200, f"HTTP {st_post}")

bal = subprocess.run(["psql", "postgres://fnv:fnv@127.0.0.1:5432/fnv_local?sslmode=disable", "-tAc",
                      f"SELECT trim_scale(cached_balance)::text FROM ledger_accounts WHERE kind='stock_item' AND key='{ITEM}/U'"],
                     capture_output=True, text=True).stdout.strip()
record(6, "what was COUNTED enters stock, not what was claimed", bal == "90",
       f"ledger balance = {bal} (recorded 100, counted 90)")

st_m, mism = call("GET", "/stock-ins/gate-mismatches")
row = next((r for r in mism.get("rows", []) if r["stockInId"] == SI), None)
record(6, "mismatch reaches the Admin report with names", row is not None and row.get("hasProof") is True,
       f"{len(mism.get('rows', []))} rows; checked in by {row.get('gatedByName') if row else '—'}")

st_pr, payload, ctype = call("GET", f"/stock-ins/{SI}/proof", raw=True)
st_sup, _, _ = call("GET", f"/stock-ins/{SI}/proof", role="supervisor", raw=True)
st_pk, _, _ = call("GET", f"/stock-ins/{SI}/proof", role="packer", raw=True)
record(6, "gate proof is Admin-only",
       st_pr == 200 and st_sup == 403 and st_pk == 403,
       f"admin={st_pr} ({ctype}), supervisor={st_sup}, packer={st_pk}")
st_sm, _ = call("GET", "/stock-ins/gate-mismatches", role="supervisor")
record(6, "mismatch report is Admin-only", st_sm == 403, f"supervisor HTTP {st_sm}")

# ---------------------------------------------------------------- #7 stock adjustment
st_adj_sup, _ = call("POST", "/stock/adjustments", role="supervisor",
                     body={"itemId": ITEM, "grade": "U", "delta": "-1", "reason": "e2e"})
st_noreason, _ = call("POST", "/stock/adjustments",
                      body={"itemId": ITEM, "grade": "U", "delta": "-1", "reason": ""})
st_adj, adj = call("POST", "/stock/adjustments",
                   body={"itemId": ITEM, "grade": "U", "delta": "-5",
                         "reason": "e2e walkthrough: correcting a mis-count"})
record(7, "stock edit is Admin-only, needs a reason, and posts",
       st_adj_sup == 403 and st_noreason == 400 and st_adj in (200, 201),
       f"supervisor={st_adj_sup}, no-reason={st_noreason}, admin={st_adj} -> newQty={adj.get('newQty')}")

# ---------------------------------------------------------------- #11 multi-role
st, roles = call("GET", "/roles")
RID = {r["name"]: r["id"] for r in roles.get("roles", [])}
st, mu = call("POST", "/users", body={"name": f"E2E Packer-Driver {RUN}", "phone": "9" + uuid.uuid4().hex[:9],
                                      "roleId": RID["Packer"], "roleIds": [RID["Driver"]]})
MU = mu.get("id")
st, ulist = call("GET", "/users")
urow = next((u for u in ulist.get("users", []) if u["id"] == MU), None)
held = sorted(r["name"] for r in (urow or {}).get("roles", []))
record(11, "a user can hold two roles", held == ["Driver", "Packer"], f"roles held: {held}")

pv = subprocess.run(["psql", "postgres://fnv:fnv@127.0.0.1:5432/fnv_local?sslmode=disable", "-tAF|", "-c",
                     f"SELECT role_id, perm_v, tenant_id FROM users WHERE id='{MU}'"],
                    capture_output=True, text=True).stdout.strip().split("|")
mtok = subprocess.run(["go", "run", "./internal/devtools/mintok", MU, pv[0], pv[2], pv[1],
                       "local-dev-secret-not-for-production"],
                      cwd=os.path.expanduser("~/Projects/fnv-platform/backend"),
                      capture_output=True, text=True).stdout.strip()
TOK["multi"] = mtok
st_me, me = call("GET", "/me", role="multi")
perms = me.get("user", {}).get("permissions", {})
union_ok = perms.get("ITM") == "read" and perms.get("PCK") == "write_own" \
    and perms.get("CHN") == "read" and perms.get("DSP") == "write_own"
record(11, "permissions are the union of both roles", union_ok,
       f"ITM={perms.get('ITM')} PCK={perms.get('PCK')} CHN={perms.get('CHN')} DSP={perms.get('DSP')}")
st_i, _ = call("GET", "/items", role="multi")
st_c, _ = call("GET", "/channels", role="multi")
st_u, _ = call("GET", "/users", role="multi")
record(11, "both jobs reachable from one login; no extra access",
       st_i == 200 and st_c == 200 and st_u == 403,
       f"/items={st_i} (packer) /channels={st_c} (driver) /users={st_u} (neither)")

# ------------------------------------------------- #8 + #9 + #10 dispatch chain
# The full warehouse chain, because verification, trip times and delivery proof
# only exist on a real trip: indent -> stock-in -> gate -> grade -> pack ->
# segregate -> dispatch.
STORE_CODE = f"JBP-{RUN[:3]}"
ensure_store(CH["BLINKIT"], STORE_CODE)
apple_rows = [HDR, [STORE_CODE, f"BLK-APPLE-{RUN}", f"Apple {RUN}", 100, "kg", 40]]
st_imp2, imp2 = call("POST", "/imports", files={
    "file": ("apple.xlsx", xlsx(apple_rows), XLSX_MIME),
    "channelId": CH["BLINKIT"], "fulfilmentDate": DAY, "mode": "merge"})
st, ai = call("POST", "/items", body={"productCode": f"E2E-APPLE-{RUN}",
                                      "nameEn": f"Apple {RUN}", "baseUom": "kg"})
APPLE = ai.get("id")
call("POST", f"/items/{APPLE}/channel-links",
     body={"channelId": CH["BLINKIT"], "channelCode": f"BLK-APPLE-{RUN}",
           "channelName": f"Apple {RUN}", "purchaseUom": "kg", "packQty": "1"})
st, stores = call("GET", f"/channels/{CH['BLINKIT']}/stores")
STORE = next((x["id"] for x in stores.get("stores", []) if x["storeCode"] == STORE_CODE), None)

# Stock in 100 kg, gate it, grade it all A.
st, si2 = call("POST", "/stock-ins", role="supervisor",
               body={"fulfilmentDate": DAY, "vendorId": VENDOR, "itemId": APPLE,
                     "netQty": "100", "rate": "30"})
SI2 = si2.get("id")
call("POST", f"/stock-ins/{SI2}/gate", role="admin", files={"verifiedQty": "100"})
call("POST", f"/stock-ins/{SI2}/confirm", role="supervisor")
st_gr, _ = call("POST", "/gradings", role="supervisor",
                body={"stockInId": SI2, "gradeA": "100", "gradeB": "0", "reject": "0"})

# Pack 60 kg for that store.
PACKER_ID = subprocess.run(["psql", "postgres://fnv:fnv@127.0.0.1:5432/fnv_local?sslmode=disable", "-tAc",
                            "SELECT id FROM users WHERE name='Ramesh Yadav'"],
                           capture_output=True, text=True).stdout.strip()
st_wo, _ = call("POST", "/work-orders",
                body={"fulfilmentDate": DAY, "assignedUserId": PACKER_ID,
                      "lines": [{"itemId": APPLE, "grade": "A", "targetQty": "60", "packCount": 10,
                                 "channelId": CH["BLINKIT"], "storeId": STORE}]})
st, wos = call("GET", f"/work-orders?date={DAY}", role="packer")
wol = None
for wo in wos.get("workOrders", []):
    for ln in wo.get("lines", []):
        if ln.get("itemId") == APPLE:
            wol = ln["id"]
st_pack, _ = call("POST", f"/work-order-lines/{wol}/packing", role="packer",
                  body={"inputQty": "60", "goodQty": "60"}) if wol else (0, {})
st, seg = call("GET", f"/segregation?date={DAY}", role="supervisor")
segline = None
for stg in seg.get("stores", []):
    for ln in stg.get("lines", []):
        if ln.get("itemId") == APPLE:
            segline = ln["id"]
if segline:
    call("PATCH", f"/segregation/lines/{segline}", role="supervisor", body={})
call("POST", f"/segregation/stores/{STORE}/complete", role="supervisor", body={"date": DAY})

DRIVER_ID = subprocess.run(["psql", "postgres://fnv:fnv@127.0.0.1:5432/fnv_local?sslmode=disable", "-tAc",
                            "SELECT id FROM users WHERE name='Test Driver'"],
                           capture_output=True, text=True).stdout.strip()
call("POST", "/drivers", body={"userId": DRIVER_ID, "licenseNumber": f"MP20-{RUN}",
                               "licenseExpiry": "2028-06-30"})
st_d, disp = call("POST", "/dispatches", role="supervisor",
                  body={"fulfilmentDate": DAY, "driverUserId": DRIVER_ID,
                        "vehicleNumber": f"MP20 {RUN[:2]} 5678", "gate": "G1",
                        "stores": [{"storeId": STORE, "crates": 10, "boxes": 4}]})
DISP = disp.get("id")
chain_ok = st_gr in (200, 201) and st_pack in (200, 201) and st_d in (200, 201) and DISP
record(8, "warehouse chain builds a real trip", bool(chain_ok),
       f"import={st_imp2} grade={st_gr} pack={st_pack} dispatch={st_d}"
       + ("" if chain_ok else f" | dispatch says: {json.dumps(disp)[:200]}"
                              f" | segline={segline} wol={wol} store={STORE}"))

if DISP:
    st, trip = call("GET", f"/dispatches/{DISP}/trip", role="supervisor")
    lines = trip.get("lines", [])
    unverified = [l for l in lines if not l.get("verifiedAt")]
    record(8, "trip lines start unverified and expose it",
           len(lines) > 0 and len(unverified) == len(lines),
           f"{len(lines)} lines, all unverified")

    st_early, _ = call("POST", f"/dispatches/{DISP}/confirm", role="supervisor", body={})
    record(8, "send-off refused while a line is unverified", st_early == 409, f"HTTP {st_early}")

    st_drv, _ = call("POST", f"/dispatch-lines/{lines[0]['id']}/verify", role="driver", body={}) if lines else (0, {})
    record(8, "a driver cannot verify their own trip", st_drv == 403, f"driver HTTP {st_drv}")

    for l in lines:
        call("POST", f"/dispatch-lines/{l['id']}/verify", role="supervisor", body={})
    st, trip2 = call("GET", f"/dispatches/{DISP}/trip", role="supervisor")
    named = all(l.get("verifiedAt") and (trip2.get("people") or {}).get(l.get("verifiedById"))
                for l in trip2.get("lines", []))
    record(8, "verified lines record who checked them, by name", named,
           f"people={list((trip2.get('people') or {}).values())}")

    st_ok, _ = call("POST", f"/dispatches/{DISP}/confirm", role="supervisor", body={})
    record(8, "send-off succeeds once every line is ticked", st_ok == 200, f"HTTP {st_ok}")

    st_frozen, _ = call("POST", f"/dispatch-lines/{lines[0]['id']}/verify", role="supervisor",
                        body={"unverify": True})
    record(8, "ticks freeze once the van has gone", st_frozen == 409, f"HTTP {st_frozen}")

    # ---- #10 trip times ----
    st_dep, _ = call("POST", f"/dispatches/{DISP}/depart", role="driver", body={})
    st_ret, _ = call("POST", f"/dispatches/{DISP}/return", role="driver", body={})
    st, trip3 = call("GET", f"/dispatches/{DISP}/trip", role="driver")
    record(10, "driver stamps departure and return; both reach the trip view",
           st_dep == 200 and st_ret == 200 and trip3.get("departedAt") and trip3.get("returnedAt"),
           f"depart={st_dep} return={st_ret} left={str(trip3.get('departedAt'))[:19]} back={str(trip3.get('returnedAt'))[:19]}")

    # ---- #9 delivery proof ----
    st_gen, _ = call("POST", "/media", role="driver",
                     files={"kind": "photo", "file": ("x.png", png, "image/png")})
    st_pf, pf = call("POST", f"/dispatches/{DISP}/proof", role="driver",
                     files={"file": ("door.png", png, "image/png")})
    record(9, "driver attaches proof to their OWN trip, without KYC access",
           st_gen == 403 and st_pf == 201,
           f"general /media (KYC path)={st_gen}, trip-scoped proof={st_pf}")

    st_bogus, _ = call("POST", "/dispatches/00000000-0000-0000-0000-000000000000/proof",
                       role="driver", files={"file": ("x.png", png, "image/png")})
    record(9, "proof cannot be filed against a trip that is not theirs",
           st_bogus in (403, 404), f"HTTP {st_bogus}")

    st, rtv = call("GET", f"/dispatches/{DISP}/rtv", role="driver")
    dl = rtv.get("deliveries", [])
    if dl:
        st_rc, _ = call("POST", f"/dispatches/{DISP}/receivings", role="driver",
                        body={"storeId": STORE, "proofMediaId": pf.get("id"),
                              "driverNote": "e2e: left at the back door",
                              "lines": [{"dispatchLineId": dl[0]["dispatchLineId"],
                                         "acceptedQty": dl[0]["dispatchedQty"]}]})
        st, after = call("GET", f"/dispatches/{DISP}/rtv")
        seen = next((d for d in after.get("deliveries", []) if d.get("proofMediaId") == pf.get("id")), None)
        record(9, "photo and note reach the Admin's delivery view",
               st_rc == 201 and seen is not None and seen.get("driverNote"),
               f"receiving HTTP {st_rc}, note={(seen or {}).get('driverNote')!r}")
    else:
        record(9, "photo and note reach the Admin's delivery view", None, "no deliverable lines")

# ---------------------------------------------------------------- #12 day fulfilment
st, ful = call("GET", f"/days/{DAY}/fulfilment")
record(12, "day fulfilment returns a verdict", st == 200 and ful.get("status") in ("complete", "incomplete", "nothing_ordered"),
       f"{DAY}: {ful.get('status')}, {ful.get('shortRows')}/{ful.get('totalRows')} short, quarantine={ful.get('openQuarantine')}")
st, quiet = call("GET", "/days/2019-01-01/fulfilment")
record(12, "a day with no orders is 'nothing ordered', not 'complete'",
       quiet.get("status") == "nothing_ordered", f"status={quiet.get('status')}")

# ---------------------------------------------------------------- #13 day close
st_close_sup, _ = call("POST", f"/days/{DAY}/close", role="supervisor", body={})
st_close, _ = call("POST", f"/days/{DAY}/close", body={})
st_reopen_sup, _ = call("POST", f"/days/{DAY}/reopen", role="supervisor", body={})
st_reopen, _ = call("POST", f"/days/{DAY}/reopen", body={})
record(13, "close and reopen are both Admin-only",
       st_close_sup == 403 and st_close == 200 and st_reopen_sup == 403 and st_reopen == 200,
       f"close: sup={st_close_sup} admin={st_close} | reopen: sup={st_reopen_sup} admin={st_reopen}")

# ================================================================ IMPROVEMENTS
# The nine items from the review's second tab, checked the same way.
print()

# --- I5 / I4: a new item from the mapping grid needs a real product code ---
st_empty, b_empty = call("POST", "/imports", files={
    "file": ("imp.xlsx", xlsx([HDR, ["JBP-01", f"IMPCODE-{RUN}", f"Improve Test {RUN}", 4, "1 pack", 25]]),
             XLSX_MIME),
    "channelId": CH["BLINKIT"], "fulfilmentDate": DAY, "mode": "merge"})
st, grid2 = call("GET", f"/orders/mapping-grid?date={DAY}")
qrow = None
for r in grid2.get("rows", []):
    for cells in r["cells"].values():
        for c in cells:
            if c["channelCode"] == f"IMPCODE-{RUN}":
                qrow = c["quarantineRowId"]
if qrow:
    st_blank, body_blank = call("POST", f"/quarantine/{qrow}/resolve",
                                body={"newItem": {"productCode": "", "nameEn": "X"}, "purchaseUom": ""})
    record("I5", "an empty product code is refused with a reason (not silently)",
           st_blank == 400 and "productCode" in json.dumps(body_blank),
           f"HTTP {st_blank}: {body_blank.get('error','')[:60]}")
else:
    record("I5", "an empty product code is refused with a reason", None, "no quarantine row to test")

# --- I6: a variety must not confidently match its generic parent ---
call("POST", "/items", body={"productCode": f"MANGO-GEN-{RUN}", "nameEn": "Mango", "baseUom": "kg"})
call("POST", "/imports", files={
    "file": ("m.xlsx", xlsx([HDR, ["JBP-01", f"KESAR-{RUN}", f"Kesar {RUN} Mango", 5, "kg", 95]]), XLSX_MIME),
    "channelId": CH["BLINKIT"], "fulfilmentDate": DAY, "mode": "merge"})
st, inds = call("GET", f"/indents?date={DAY}")
generic_ok, detail = None, "no Kesar row found"
for ind in inds.get("indents", []):
    st, qb = call("GET", f"/indents/{ind['id']}/quarantine")
    for r in qb.get("rows", []):
        if r["itemName"] == f"Kesar {RUN} Mango" and r["status"] == "open":
            sug = r.get("suggestions") or []
            top = sug[0] if sug else None
            if top and top["nameEn"] == "Mango":
                generic_ok = top.get("confident") is False and bool(top.get("extraWords"))
                detail = f"top={top['nameEn']} confident={top.get('confident')} extra={top.get('extraWords')}"
            elif top:
                generic_ok, detail = True, f"top={top['nameEn']} (generic not first)"
            else:
                generic_ok, detail = True, "no suggestion — prompts create-new"
record("I6", "a variety does not confidently match its generic parent", generic_ok, detail)

# --- I7 / I8: one resolve clears every store for that code ---
STORES = ["JBP-01", "JBP-02", "JBP-03"]
for sc in STORES:
    ensure_store(CH["BLINKIT"], sc)
call("POST", "/imports", files={
    "file": ("g.xlsx", xlsx([HDR] + [[sc, f"GROUP-{RUN}", f"Grouped Produce {RUN}", 4, "kg", 30] for sc in STORES]),
             XLSX_MIME),
    "channelId": CH["BLINKIT"], "fulfilmentDate": DAY, "mode": "merge"})
st, inds = call("GET", f"/indents?date={DAY}")
grp_rows = []
for ind in inds.get("indents", []):
    st, qb = call("GET", f"/indents/{ind['id']}/quarantine")
    grp_rows += [r for r in qb.get("rows", []) if r["channelCode"] == f"GROUP-{RUN}" and r["status"] == "open"]
if len(grp_rows) >= 2:
    st_res, res = call("POST", f"/quarantine/{grp_rows[0]['id']}/resolve",
                       body={"newItem": {"productCode": f"GROUPED-{RUN}", "nameEn": f"Grouped Produce {RUN}"},
                             "purchaseUom": "kg"})
    record("I7", "one resolve clears EVERY store for that code",
           st_res == 200 and res.get("rowsResolved", 0) >= len(grp_rows),
           f"{len(grp_rows)} store rows -> rowsResolved={res.get('rowsResolved')}")
else:
    record("I7", "one resolve clears EVERY store for that code", None,
           f"only {len(grp_rows)} rows produced")

# --- I3: the supplier pairing holds from both directions ---
st, vb2 = call("POST", "/vendors", body={"name": f"Pairing Mandi {RUN}", "type": "mandi",
                                         "phone": "9" + uuid.uuid4().hex[:9], "openingBalance": "0"})
PAIR_V = vb2.get("id")
call("POST", f"/items/{ITEM}/vendors", body={"vendorId": PAIR_V})
st, from_v = call("GET", f"/items?suppliedBy={PAIR_V}")
ids = {i["id"] for i in from_v.get("items", [])}
st_bad2, _ = call("GET", "/items?suppliedBy=nonsense")
record("I3", "vendor-first: only the items that vendor supplies; bad id refused",
       ITEM in ids and len(ids) == 1 and st_bad2 == 400,
       f"{len(ids)} item(s) offered, malformed suppliedBy -> {st_bad2}")

# --- I9: whoever recorded a receipt cannot verify it ---
st, si3 = call("POST", "/stock-ins", role="supervisor",
               body={"fulfilmentDate": DAY, "vendorId": VENDOR, "itemId": ITEM, "netQty": "40", "rate": "20"})
SI3 = si3.get("id")
st_self, _ = call("POST", f"/stock-ins/{SI3}/gate", role="supervisor", files={"verifiedQty": "40"})
st_other, _ = call("POST", f"/stock-ins/{SI3}/gate", role="admin", files={"verifiedQty": "38"})
record("I9", "the recorder cannot gate their own receipt; a second person can",
       st_self == 403 and st_other == 200, f"recorder={st_self}, someone else={st_other}")

st, pend = call("GET", f"/stock-ins?date={DAY}", role="supervisor")
has_fields = all("gated" in r and "recordedByMe" in r for r in pend.get("stockIns", []))
record("I9", "the queue tells each client who may act", has_fields,
       f"{len(pend.get('stockIns', []))} receipts carry gated + recordedByMe")

# --- I2: unmapping returns the demand and frees the item ---
st, ub = call("POST", "/items", body={"productCode": f"UNMAP-{RUN}", "nameEn": f"Unmap Me {RUN}", "baseUom": "kg"})
UN = ub.get("id")
call("POST", "/imports", files={
    "file": ("u.xlsx", xlsx([HDR, ["JBP-01", f"UNMAP-SKU-{RUN}", f"Unmap Me {RUN}", 6, "kg", 20]]), XLSX_MIME),
    "channelId": CH["BLINKIT"], "fulfilmentDate": DAY, "mode": "merge"})
st_l, lb2 = call("POST", f"/items/{UN}/channel-links",
                 body={"channelId": CH["BLINKIT"], "channelCode": f"UNMAP-SKU-{RUN}",
                       "channelName": f"Unmap Me {RUN}", "purchaseUom": "kg", "packQty": "1"})
LINK = lb2.get("id")
if not LINK:
    st, ls2 = call("GET", f"/items/{UN}/channel-links")
    LINK = ls2["links"][0]["id"] if ls2.get("links") else None
st_un, undo = call("DELETE", f"/items/{UN}/channel-links/{LINK}")
st_del, del_body = call("DELETE", f"/items/{UN}")
record("I2", "unmapping undoes the mapping and frees the item for deletion",
       st_un == 200 and undo.get("codesReopened", 0) >= 1 and st_del == 200,
       f"unlink={st_un} demandRemoved={undo.get('demandRemoved')} codesReopened={undo.get('codesReopened')} delete={st_del}")

# --- I1: the items list exposes each item's channel mappings ---
st, il = call("GET", f"/items?q=Green+Chilli+{RUN}")
carries = all("channels" in i for i in il.get("items", []))
mapped_one = next((i for i in il.get("items", []) if i.get("channels")), None)
record("I1", "the items list carries channel mappings (duplicates visible)",
       carries and mapped_one is not None,
       f"{len(il.get('items', []))} rows; sample -> {[c['channelCode'] for c in (mapped_one or {}).get('channels', [])][:2]}")

# --- deletion: derived references must not block; real history must ---
st, tb = call("POST", "/items", body={"productCode": f"TYPO-{RUN}", "nameEn": f"Typo {RUN}", "baseUom": "kg"})
st_typo, _ = call("DELETE", f"/items/{tb.get('id')}")
st_real, real_body = call("DELETE", f"/items/{ITEM}")
record("DEL", "an unused item deletes; one with real history refuses with a reason",
       st_typo == 200 and st_real == 409 and "Deactivate" in real_body.get("error", ""),
       f"unused={st_typo}, with-history={st_real}: {real_body.get('error','')[:70]}")

st, vlist = call("GET", "/vendors")
busy = next((v for v in vlist["vendors"] if v.get("balance") not in (None, "0")), None)
if busy:
    st_v, vbody = call("DELETE", f"/vendors/{busy['id']}")
    record("DEL", "a vendor with khata history says what is blocking it",
           st_v == 409 and "balance" in vbody.get("error", ""),
           f"HTTP {st_v}: {vbody.get('error','')[:80]}")
else:
    record("DEL", "a vendor with khata history says what is blocking it", None, "no vendor with a balance")

print()
print("=" * 78)
passed = sum(1 for _, _, s, _ in results if s == "PASS")
failed = [r for r in results if r[2] == "FAIL"]
skipped = [r for r in results if r[2] == "SKIP"]
print(f"{passed} passed, {len(failed)} failed, {len(skipped)} skipped  (of {len(results)} checks)")
if failed:
    print("\nFAILURES:")
    for no, label, _, detail in failed:
        print(f"  #{no} {label} — {detail}")
if skipped:
    print("\nSKIPPED:")
    for no, label, _, detail in skipped:
        print(f"  #{no} {label} — {detail}")
print("=" * 78)
sys.exit(1 if failed else 0)
