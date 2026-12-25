#!/usr/bin/env python3
# Demo-day seeder: runs a realistic full business day through the live API
# (items, vendors, indents with rates, purchases with pay-at-purchase,
# stock-in with tare, grading with video, work orders, packing, segregation,
# dispatch, receiving with typed remainders, damage note, crate returns,
# draft invoice, wastage learning). Idempotent only against an EMPTY tenant —
# reset the dev DB first (see README scratch-postgres recipe), then:
#
#   platformctl migrate --dsn $DSN
#   platformctl create-tenant --dsn $DSN --name "Nilgiri FnV" \
#       --admin-name Abhishek --admin-phone 9800000001 --admin-password nilgiri@123
#   (seed field-team users: see the psql INSERT in the README or below)
#   DRIVER_ID must be replaced with the Driver-role user's uuid.
#   python3 deploy/seed-demo.py
import json, urllib.request, uuid, datetime, sys

BASE = "http://localhost:8080/api/v1"
TODAY = datetime.date.today().isoformat()

def call(method, path, body=None, token=None, expect=(200, 201)):
    req = urllib.request.Request(BASE + path, method=method)
    req.add_header("Content-Type", "application/json")
    if token: req.add_header("Authorization", "Bearer " + token)
    if method != "GET": req.add_header("Idempotency-Key", str(uuid.uuid4()))
    data = json.dumps(body).encode() if body is not None else None
    try:
        with urllib.request.urlopen(req, data) as r:
            out = json.loads(r.read() or b"{}")
            code = r.status
    except urllib.error.HTTPError as e:
        out = json.loads(e.read() or b"{}")
        code = e.code
    if code not in expect:
        print(f"FAIL {method} {path} -> {code}: {out}"); sys.exit(1)
    return out

tok = call("POST", "/auth/login", {"phone": "9800000001", "password": "nilgiri@123"})["accessToken"]

# Channels + stores
channels = call("GET", "/channels", token=tok)["channels"]
blinkit = next(c["id"] for c in channels if c["code"] == "BLINKIT")

# Items with Hindi names, aliases, channel links (price + quality specs)
items = {}
for code, en, hi, extra, link in [
    ("APL", "Apple", "seb", {"bufferPct":"5","wastagePctOverride":"10","crateKg":"20","aliases":"SEB-1, APL-OLD","uomConversions":{"crate":20}}, ("BLK-APL","55","Firm, 70mm+, no bruising")),
    ("BNS", "Beans", "sem", {"bufferPct":"8","aliases":"SEM-F"}, ("BLK-BNS","42","Tender, snap test")),
    ("TMT", "Tomato", "tamatar", {"bufferPct":"6","crateKg":"25","uomConversions":{"crate":25}}, ("BLK-TMT","32","Ripe, uniform red")),
    ("BHN", "Okra", "bhindi", {"bufferPct":"10"}, ("BLK-BHN","38","Under 10cm, tender")),
]:
    r = call("POST", "/items", {"productCode":code,"nameEn":en,"nameHi":hi,**extra}, token=tok)
    items[code] = r["id"]
    call("POST", f"/items/{items[code]}/channel-links",
         {"channelId":blinkit,"channelCode":link[0],"channelName":en,"channelPrice":link[1],"qualitySpec":link[2]}, token=tok)

# Vendors
vend = {}
for name, typ, phone, opening in [
    ("Ramesh Traders","mandi","9111100001","5000"),
    ("Anand Farm","farm","9111100002","0"),
    ("Suresh Bhaji Co","mandi","9111100003","1200"),
]:
    vend[name] = call("POST","/vendors",{"name":name,"type":typ,"phone":phone,"openingBalance":opening},token=tok)["id"]

# Today's orders (manual indents with rates) for two stores
call("POST","/indents/manual",{"channelId":blinkit,"fulfilmentDate":TODAY,"lines":[
    {"storeCode":"JBP-01","itemId":items["APL"],"qty":"100","uom":"kg","rate":"55"},
    {"storeCode":"JBP-01","itemId":items["BNS"],"qty":"40","uom":"kg","rate":"42"},
    {"storeCode":"JBP-02","itemId":items["APL"],"qty":"60","uom":"kg","rate":"55"},
    {"storeCode":"JBP-02","itemId":items["TMT"],"qty":"50","uom":"kg","rate":"32"},
]},token=tok)
stores = {s["storeCode"]: s["id"] for s in call("GET", f"/channels/{blinkit}/stores", token=tok)["stores"]}

# Buying list
call("POST", f"/purchase-plans/generate?date={TODAY}", token=tok)

# Tare + mandi purchases (one partial-paid, one credit)
call("PUT","/crates/tare",{"assetType":"crate","tareWeightKg":"1.5"},token=tok)
p1 = call("POST","/purchases",{"vendorId":vend["Ramesh Traders"],"fulfilmentDate":TODAY,"lines":[
    {"itemId":items["APL"],"qty":"180","rate":"30","rateStatus":"provisional","cratesTaken":9},
],"payment":{"kind":"partial","amount":"2000","mode":"upi","reference":"UTR-4471"}},token=tok)
p2 = call("POST","/purchases",{"vendorId":vend["Anand Farm"],"fulfilmentDate":TODAY,"lines":[
    {"itemId":items["BNS"],"qty":"48","rate":"26","cratesTaken":2},
    {"itemId":items["TMT"],"qty":"55","rate":"18","cratesTaken":2},
]},token=tok)

# Stock-in + confirm (apple via gross+crates to show tare)
si = {}
si["APL"] = call("POST","/stock-ins",{"fulfilmentDate":TODAY,"vendorId":vend["Ramesh Traders"],
    "purchaseLineId":p1["lineIds"][0],"itemId":items["APL"],"grossQty":"193.5","crateCount":9,"rate":"30"},token=tok)["id"]
si["BNS"] = call("POST","/stock-ins",{"fulfilmentDate":TODAY,"vendorId":vend["Anand Farm"],
    "purchaseLineId":p2["lineIds"][0],"itemId":items["BNS"],"netQty":"48","rate":"26"},token=tok)["id"]
si["TMT"] = call("POST","/stock-ins",{"fulfilmentDate":TODAY,"vendorId":vend["Anand Farm"],
    "purchaseLineId":p2["lineIds"][1],"itemId":items["TMT"],"netQty":"55","rate":"18"},token=tok)["id"]
for k in si: call("POST", f"/stock-ins/{si[k]}/confirm", token=tok)

# Grading (apple has a video-backed reject)
import io, urllib.request as ur
boundary = "----fnvseed"
video = b"--"+boundary.encode()+b"\r\nContent-Disposition: form-data; name=\"file\"; filename=\"reject.mp4\"\r\nContent-Type: video/mp4\r\n\r\nfake-video-bytes\r\n--"+boundary.encode()+b"\r\nContent-Disposition: form-data; name=\"kind\"\r\n\r\nwastage_video\r\n--"+boundary.encode()+b"--\r\n"
req = ur.Request(BASE+"/media", data=video, method="POST")
req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
req.add_header("Authorization","Bearer "+tok); req.add_header("Idempotency-Key",str(uuid.uuid4()))
with ur.urlopen(req) as r: vid = json.loads(r.read())["id"]

call("POST","/gradings",{"stockInId":si["APL"],"gradeA":"160","gradeB":"15","reject":"5","videoMediaId":vid},token=tok)
call("POST","/gradings",{"stockInId":si["BNS"],"gradeA":"48","gradeB":"0","reject":"0"},token=tok)
call("POST","/gradings",{"stockInId":si["TMT"],"gradeA":"50","gradeB":"5","reject":"0"},token=tok)

# Work orders: Sunita (JBP-01 full), Ravi (JBP-02, left in progress)
workers = call("GET","/packing/workers",token=tok)["workers"]
sunita = next(w["id"] for w in workers if w["name"].startswith("Sunita"))
ravi = next(w["id"] for w in workers if w["name"].startswith("Ravi"))
wo1 = call("POST","/work-orders",{"fulfilmentDate":TODAY,"assignedUserId":sunita,"lines":[
    {"itemId":items["APL"],"grade":"A","targetQty":"100","packCount":10,"channelId":blinkit,"storeId":stores["JBP-01"]},
    {"itemId":items["BNS"],"grade":"A","targetQty":"40","packCount":4,"channelId":blinkit,"storeId":stores["JBP-01"]},
]},token=tok)
wo2 = call("POST","/work-orders",{"fulfilmentDate":TODAY,"assignedUserId":ravi,"lines":[
    {"itemId":items["APL"],"grade":"A","targetQty":"60","packCount":6,"channelId":blinkit,"storeId":stores["JBP-02"]},
    {"itemId":items["TMT"],"grade":"A","targetQty":"50","packCount":5,"channelId":blinkit,"storeId":stores["JBP-02"]},
]},token=tok)

wos = call("GET", f"/work-orders?date={TODAY}", token=tok)["workOrders"]
def lines_of(uid): return next(w["lines"] for w in wos if w["assignedUserId"]==uid)
for l in lines_of(sunita):
    if l["nameEn"]=="Apple":
        call("POST", f"/work-order-lines/{l['id']}/packing",{"inputQty":"100","goodQty":"100","packsProduced":10},token=tok)
    else:
        call("POST", f"/work-order-lines/{l['id']}/packing",{"inputQty":"40","goodQty":"39","wastageQty":"1","reasonCode":"bruised","packsProduced":4},token=tok)
for l in lines_of(ravi):
    if l["nameEn"]=="Apple":  # partial — leaves the board showing in-progress
        call("POST", f"/work-order-lines/{l['id']}/packing",{"inputQty":"30","goodQty":"30","packsProduced":3},token=tok)

# Segregation: confirm + complete JBP-01 only (JBP-02 stays pending)
seg = call("GET", f"/segregation?date={TODAY}", token=tok)["stores"]
for s in seg:
    if s["storeCode"]=="JBP-01":
        for l in s["lines"]: call("PATCH", f"/segregation/lines/{l['id']}", {}, token=tok)
call("POST", f"/segregation/stores/{stores['JBP-01']}/complete", {"date":TODAY}, token=tok)


DRIVER_ID = "32740fb4-5402-4d35-9744-a7c54b3d0acc"
call("POST","/drivers",{"userId":DRIVER_ID,"licenseNumber":"MP20 20260012345","licenseExpiry":"2027-02-28","address":"Adhartal, Jabalpur"},token=tok)
d = call("POST","/dispatches",{"fulfilmentDate":TODAY,"driverUserId":DRIVER_ID,"vehicleNumber":"MP20 GA 4412","gate":"G1",
    "stores":[{"storeId":stores["JBP-01"],"crates":12,"boxes":4}]},token=tok)
call("POST", f"/dispatches/{d['id']}/confirm", token=tok)

# Receiving: apple 2kg gate-rejected (quality), beans 1kg not sent
trip = call("GET", f"/dispatches/{d['id']}/trip", token=tok)["lines"]
rlines = []
for l in trip:
    if l["nameEn"]=="Apple":
        rlines.append({"dispatchLineId":l["id"],"acceptedQty":"98","gateRejectedQty":"2","gateReasonCode":"quality","notSentQty":"0"})
    else:
        rlines.append({"dispatchLineId":l["id"],"acceptedQty":"38","notSentQty":"1"})
call("POST", f"/dispatches/{d['id']}/receivings",{"storeId":stores["JBP-01"],"acknowledgmentRef":"GRN-20260716-01","lines":rlines},token=tok)

# A later damage claim: 3 kg apple
apple_line = next(l for l in trip if l["nameEn"]=="Apple")
call("POST", f"/dispatches/{d['id']}/rtv-notes",{"storeId":stores["JBP-01"],
    "lines":[{"dispatchLineId":apple_line["id"],"qty":"3","reasonCode":"crushed in transit"}]},token=tok)

# Store returns 8 crates; draft invoice left for the user to override + issue
call("POST","/crates/store-returns",{"storeId":stores["JBP-01"],"assetType":"crate","count":8},token=tok)
pos = call("GET", f"/pos?date={TODAY}", token=tok)["pos"]
po1 = next(p for p in pos if p["storeCode"]=="JBP-01")
inv = call("POST", f"/invoices/from-po/{po1['id']}", token=tok)
call("POST","/jobs/wastage-learn",token=tok)

print("SEED COMPLETE")
print("  invoice draft:", inv["id"], "grand total:", inv["grandTotal"])
