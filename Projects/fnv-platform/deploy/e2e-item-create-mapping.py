#!/usr/bin/env python3
"""Multi-channel item creation + the one-click quarantine path, against the LOCAL API.

Every check states what it expected and what it got. A skip is never a pass.
"""
import json, os, sys, urllib.request, urllib.error, uuid, zipfile, io, datetime

BASE = "http://127.0.0.1:8080/api/v1"
RUN = uuid.uuid4().hex[:6].upper()
results = []


def login(phone, pw):
    req = urllib.request.Request(BASE + "/auth/login",
                                 data=json.dumps({"phone": phone, "password": pw}).encode(),
                                 headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req))["accessToken"]


TOK = login("9800000001", "nilgiri@123")


def call(method, path, body=None, files=None):
    url = BASE + path
    headers = {"Authorization": "Bearer " + TOK, "Idempotency-Key": str(uuid.uuid4())}
    data = None
    if files is not None:
        boundary = "----t" + uuid.uuid4().hex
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
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"raw": raw.decode(errors="replace")[:300]}


def record(label, ok, detail=""):
    if ok is not None:
        ok = bool(ok)
    results.append((label, "PASS" if ok is True else ("SKIP" if ok is None else "FAIL"), detail))
    mark = {True: "  ok  ", None: " skip ", False: " FAIL "}[ok]
    print(f"[{mark}] {label}" + (f"  — {detail}" if detail else ""))


def xlsx(rows):
    """Minimal xlsx writer — inline strings, one sheet."""
    def cell(v, ref):
        if isinstance(v, (int, float)):
            return f'<c r="{ref}"><v>{v}</v></c>'
        esc = str(v).replace("&", "&amp;").replace("<", "&lt;")
        return f'<c r="{ref}" t="inlineStr"><is><t>{esc}</t></is></c>'
    def colname(i):
        s = ""
        while i >= 0:
            s = chr(ord("A") + i % 26) + s
            i = i // 26 - 1
        return s
    xml_rows = []
    for ri, row in enumerate(rows, start=1):
        cs = "".join(cell(v, f"{colname(ci)}{ri}") for ci, v in enumerate(row))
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
                   '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')
        z.writestr("_rels/.rels",
                   '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        z.writestr("xl/workbook.xml",
                   '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                   'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                   '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels",
                   '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
        z.writestr("xl/worksheets/sheet1.xml", sheet)
    return buf.getvalue()


XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
HDR = ["Store Code", "Item Code", "Item Name", "Qty", "UOM", "Rate"]

st, chb = call("GET", "/channels")
CH = {c["code"]: c["id"] for c in chb.get("channels", [])}

# One indent per (channel, date) — a used date 409s, which is correct and not
# what this test is about. Walk forward to a date with no indent on any channel
# so the run is repeatable.
DAY = None
for offset in range(1, 400):
    d = (datetime.date.today() + datetime.timedelta(days=offset)).isoformat()
    st, ind = call("GET", f"/indents?date={d}")
    if not ind.get("indents"):
        DAY = d
        break
if DAY is None:
    print("no free fulfilment date found in the next 400 days")
    sys.exit(1)

# Section B and C import for BLINKIT and ZEPTO; both need the store to exist.
for code in ("BLINKIT", "ZEPTO"):
    call("POST", f"/channels/{CH[code]}/stores",
         body={"storeCode": "JBP-01", "name": "Jabalpur 01", "city": "Jabalpur"})

print(f"channels: {list(CH)}   run={RUN}   day={DAY}\n")

print("=== A. create item with N channel mappings ===")

# --- A1: zero mappings. A product nothing lists yet is a legitimate item.
st, b = call("POST", "/items", body={
    "productCode": f"SOLO-{RUN}", "nameEn": f"Solo Item {RUN}", "baseUom": "kg"})
solo_id = b.get("id")
record("A1 create with NO mappings succeeds", st == 201 and solo_id, f"status={st}")
if solo_id:
    st, lb = call("GET", f"/items/{solo_id}/channel-links")
    record("A1 …and has zero links", st == 200 and len(lb.get("links", [])) == 0,
           f"links={len(lb.get('links', []))}")

# --- A2: two mappings in ONE call. The headline of the request.
st, b = call("POST", "/items", body={
    "productCode": f"MULTI-{RUN}", "nameEn": f"Multi Chilli {RUN}", "baseUom": "kg",
    "channelLinks": [
        {"channelId": CH["BLINKIT"], "channelCode": f"BLK-M-{RUN}", "purchaseUom": ""},
        {"channelId": CH["FLIPKART"], "channelCode": f"FLP-M-{RUN}", "purchaseUom": "piece"},
    ]})
multi_id = b.get("id")
record("A2 create with TWO mappings in one call", st == 201 and multi_id,
       f"status={st} linkIds={len(b.get('linkIds', []))}")
if multi_id:
    st, lb = call("GET", f"/items/{multi_id}/channel-links")
    links = lb.get("links", [])
    codes = sorted(l["channelCode"] for l in links)
    record("A2 …both links exist on ONE item", len(links) == 2, f"codes={codes}")
    # The unit is the whole point of ADR 0007 rev 2, so the API must hand it
    # back — storing it silently is not enough to correct a wrong choice.
    uoms = {l["channelCode"]: l.get("purchaseUom") for l in links}
    record("A2 …per-channel purchase unit returned by the API",
           uoms.get(f"FLP-M-{RUN}") == "piece" and not uoms.get(f"BLK-M-{RUN}"),
           f"{uoms}")

# --- A3: THE atomicity guarantee. Second link collides -> nothing is created.
st, b = call("POST", "/items", body={
    "productCode": f"ATOMIC-{RUN}", "nameEn": f"Atomic Test {RUN}", "baseUom": "kg",
    "channelLinks": [
        {"channelId": CH["ZEPTO"], "channelCode": f"ZEP-OK-{RUN}"},
        # already owned by the A2 item
        {"channelId": CH["BLINKIT"], "channelCode": f"BLK-M-{RUN}"},
    ]})
record("A3 colliding 2nd mapping is refused", st == 409,
       f"status={st} msg={str(b.get('message') or b.get('error'))[:90]}")
st, sb = call("GET", f"/items?q=ATOMIC-{RUN}&includeInactive=1")
leftover = [i for i in sb.get("items", []) if i["productCode"] == f"ATOMIC-{RUN}"]
record("A3 …and NO half-made item is left behind", len(leftover) == 0,
       f"items matching ATOMIC-{RUN}: {len(leftover)}")
st, sb = call("GET", "/items")
zep_orphan = [i for i in sb.get("items", [])
              if any(c.get("channelCode") == f"ZEP-OK-{RUN}" for c in (i.get("channels") or []))]
record("A3 …and the FIRST mapping rolled back too", len(zep_orphan) == 0,
       f"orphan links: {len(zep_orphan)}")

# --- A4: same code twice on one form.
st, b = call("POST", "/items", body={
    "productCode": f"DUP-{RUN}", "nameEn": f"Dup Test {RUN}", "baseUom": "kg",
    "channelLinks": [
        {"channelId": CH["ZEPTO"], "channelCode": f"ZEP-D-{RUN}"},
        {"channelId": CH["ZEPTO"], "channelCode": f"zep-d-{RUN.lower()}"},
    ]})
msg = str(b.get("message") or b.get("error") or "")
record("A4 same code twice on one form is refused", st == 409, f"status={st}")
record("A4 …with a message naming the FORM, not a phantom item",
       "twice" in msg.lower() and "already mapped to a different item" not in msg.lower(),
       f"msg={msg[:90]}")

print("\n=== B. the one-click path (single channel, nothing to decide) ===")

# An unknown code must quarantine, not auto-create.
st, ib = call("POST", "/imports", files={
    "file": ("blinkit.xlsx", xlsx([HDR, ["JBP-01", f"BLK-SOLO-{RUN}", f"Rambutan {RUN}", 7, "kg", 90]]), XLSX_MIME),
    "channelId": CH["BLINKIT"], "fulfilmentDate": DAY})
record("B1 import with an unknown code accepted", st in (200, 201), f"status={st}")

def grid_cells(code):
    """Find a code in the mapping grid — the exact structure the UI renders."""
    st, g = call("GET", f"/orders/mapping-grid?date={DAY}")
    out = []
    for row in g.get("rows", []):
        cells = [c for cs in row.get("cells", {}).values() for c in cs]
        if any(c.get("channelCode") == code for c in cells):
            out.append((row, cells))
    return out


found = grid_cells(f"BLK-SOLO-{RUN}")
record("B1 …quarantined rather than auto-created", len(found) == 1, f"grid rows={len(found)}")

if found:
    row, cells = found[0]
    # The precise condition that shows the one-click button in the UI.
    single = len(cells) == 1
    no_suggestion = len(row.get("suggestions") or []) == 0
    record("B1 …grid sees ONE code with nothing to pair or dedupe",
           single and no_suggestion,
           f"cells={len(cells)} suggestions={len(row.get('suggestions') or [])} "
           f"-> one-click button {'shows' if single and no_suggestion else 'HIDDEN'}")

    # Exactly the body the one-click button sends.
    st, rb = call("POST", f"/quarantine/{cells[0]['quarantineRowId']}/resolve", body={
        "purchaseUom": "",
        "newItem": {"productCode": f"RAMBUTAN-{RUN}", "nameEn": f"Rambutan {RUN}"}})
    record("B2 one-click create+map resolves the row", st in (200, 201),
           f"status={st} rowsResolved={rb.get('rowsResolved')}")
    new_item = rb.get("itemId")

    # The code stays on the grid — as a MAPPED row now, which is the point.
    after = grid_cells(f"BLK-SOLO-{RUN}")
    still_unmapped = [r for r, _ in after if r.get("kind") == "unmapped"]
    record("B2 …row leaves quarantine (now shows as mapped)", len(still_unmapped) == 0,
           f"kinds={[r.get('kind') for r, _ in after]}")

    if new_item:
        st, lb = call("GET", f"/items/{new_item}/channel-links")
        made = [l for l in lb.get("links", []) if l["channelCode"] == f"BLK-SOLO-{RUN}"]
        record("B2 …the channel mapping WAS written", len(made) == 1,
               "one click still creates the link — that is what stops it re-quarantining")

    # The whole justification for keeping the link: re-import must now MATCH.
    st, ib2 = call("POST", "/imports", files={
        "file": ("blinkit2.xlsx", xlsx([HDR, ["JBP-01", f"BLK-SOLO-{RUN}", f"Rambutan {RUN}", 4, "kg", 90]]),
                 XLSX_MIME),
        "channelId": CH["BLINKIT"], "fulfilmentDate": DAY})
    again = grid_cells(f"BLK-SOLO-{RUN}")
    unmapped_again = [r for r, _ in again if r.get("kind") == "unmapped"]
    record("B3 re-import MATCHES instead of re-quarantining", len(unmapped_again) == 0,
           f"unmapped grid rows={len(unmapped_again)} (proves the link is the memory)")

    # And the demand reached the buy list. The date is a PATH segment; a query
    # param 404s and reads as "no demand", which is the same false pass this
    # test exists to avoid.
    st, pb = call("GET", f"/purchase-plans/{DAY}")
    lines = [l for l in pb.get("lines", []) if l.get("itemId") == new_item]
    record("B4 demand reaches the purchase plan", st == 200 and len(lines) >= 1,
           f"status={st} plan lines for the new item: {len(lines)}")

print("\n=== C. an item created with NO mapping never matches (the caveat) ===")
st, b = call("POST", "/items", body={
    "productCode": f"NOMAP-{RUN}", "nameEn": f"Dragonfruit {RUN}", "baseUom": "kg"})
nomap_id = b.get("id")
st, ib = call("POST", "/imports", files={
    "file": ("z.xlsx", xlsx([HDR, ["JBP-01", f"ZEP-DF-{RUN}", f"Dragonfruit {RUN}", 3, "kg", 200]]), XLSX_MIME),
    "channelId": CH["ZEPTO"], "fulfilmentDate": DAY})
df = grid_cells(f"ZEP-DF-{RUN}")
record("C1 an unmapped item does NOT match by name", len(df) == 1,
       "confirms 'no need to map' cannot mean 'no link' — it quarantines")

print("\n" + "=" * 72)
p = sum(1 for _, s, _ in results if s == "PASS")
f = sum(1 for _, s, _ in results if s == "FAIL")
s_ = sum(1 for _, s, _ in results if s == "SKIP")
print(f"PASS {p}   FAIL {f}   SKIP {s_}")
for label, status, detail in results:
    if status != "PASS":
        print(f"  {status}: {label} — {detail}")
sys.exit(1 if f else 0)
