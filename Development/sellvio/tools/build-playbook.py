"""Generates the Sellvio sales playbook PDF."""

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (
    BaseDocTemplate, Frame, PageTemplate, Paragraph, Spacer, Table, TableStyle,
    KeepTogether, PageBreak,
)

OUT = "/Users/abhisheksingh/Development/sellvio/Sellvio-Sales-Playbook.pdf"

INDIGO = colors.HexColor("#4f46e5")
INK = colors.HexColor("#111827")
BODY = colors.HexColor("#374151")
MUTED = colors.HexColor("#6b7280")
LINE = colors.HexColor("#e5e7eb")
RED = colors.HexColor("#b91c1c")
REDBG = colors.HexColor("#fef2f2")
GREENBG = colors.HexColor("#ecfdf5")
GREEN = colors.HexColor("#047857")
TINT = colors.HexColor("#f5f5fb")

ss = getSampleStyleSheet()

def S(name, **kw):
    base = dict(fontName="Helvetica", fontSize=9.5, leading=14.5, textColor=BODY,
                alignment=TA_LEFT, spaceAfter=0)
    base.update(kw)
    return ParagraphStyle(name, **base)

H1 = S("H1", fontName="Helvetica-Bold", fontSize=26, leading=30, textColor=INK, spaceAfter=4)
SUB = S("SUB", fontSize=11, leading=16, textColor=MUTED, spaceAfter=16)
H2 = S("H2", fontName="Helvetica-Bold", fontSize=14, leading=18, textColor=INK, spaceAfter=6)
H3 = S("H3", fontName="Helvetica-Bold", fontSize=10.5, leading=14, textColor=INK, spaceAfter=3)
P = S("P", spaceAfter=7)
SMALL = S("SMALL", fontSize=8.5, leading=12.5, textColor=MUTED)
KICKER = S("KICKER", fontName="Helvetica-Bold", fontSize=8, leading=11,
           textColor=INDIGO, spaceAfter=3)
QUOTE = S("QUOTE", fontName="Helvetica-Oblique", fontSize=10.5, leading=16, textColor=INK)
BIG = S("BIG", fontName="Helvetica-Bold", fontSize=13, leading=18, textColor=INK, spaceAfter=6)

def rule():
    t = Table([[""]], colWidths=[170 * mm], rowHeights=[1.2])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), INDIGO)]))
    return t

def section(kicker, title):
    return [Spacer(1, 6), Paragraph(kicker.upper(), KICKER), Paragraph(title, H2)]

def callout(text, tone="indigo"):
    bg = {"indigo": TINT, "red": REDBG, "green": GREENBG}[tone]
    bar = {"indigo": INDIGO, "red": RED, "green": GREEN}[tone]
    inner = Paragraph(text, S("co", fontSize=10, leading=15, textColor=INK))
    t = Table([[inner]], colWidths=[170 * mm])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), bg),
        ("LEFTPADDING", (0, 0), (-1, -1), 12),
        ("RIGHTPADDING", (0, 0), (-1, -1), 12),
        ("TOPPADDING", (0, 0), (-1, -1), 10),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
        ("LINEBEFORE", (0, 0), (0, -1), 3, bar),
    ]))
    return t

def script_box(lines):
    rows = [[Paragraph(l, QUOTE if l.startswith('"') else P)] for l in lines]
    t = Table(rows, colWidths=[170 * mm])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fafafa")),
        ("BOX", (0, 0), (-1, -1), 0.6, LINE),
        ("LEFTPADDING", (0, 0), (-1, -1), 12),
        ("RIGHTPADDING", (0, 0), (-1, -1), 12),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    return t

def table(data, widths, header=True, highlight_last_row=False):
    rows = []
    for r_i, row in enumerate(data):
        cells = []
        for c_i, cell in enumerate(row):
            if r_i == 0 and header:
                st = S("th", fontName="Helvetica-Bold", fontSize=8.5, leading=12,
                       textColor=colors.white)
            else:
                bold = (c_i == 0)
                st = S("td", fontSize=9, leading=13,
                       fontName="Helvetica-Bold" if bold else "Helvetica",
                       textColor=INK if bold else BODY)
            cells.append(Paragraph(str(cell), st))
        rows.append(cells)
    t = Table(rows, colWidths=widths, repeatRows=1 if header else 0)
    style = [
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 8),
        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
        ("LINEBELOW", (0, 0), (-1, -2), 0.5, LINE),
        ("BOX", (0, 0), (-1, -1), 0.6, LINE),
    ]
    if header:
        style += [("BACKGROUND", (0, 0), (-1, 0), INK)]
    for i in range(1 if header else 0, len(data)):
        if i % 2 == (1 if header else 0):
            style.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor("#fbfbfd")))
    if highlight_last_row:
        style += [("BACKGROUND", (0, len(data) - 1), (-1, len(data) - 1), REDBG),
                  ("TEXTCOLOR", (0, len(data) - 1), (-1, len(data) - 1), RED)]
    t.setStyle(TableStyle(style))
    return t

story = []

# ── Cover ───────────────────────────────────────────────────────────────
story += [
    Spacer(1, 8),
    Paragraph("SELLVIO", S("brand", fontName="Helvetica-Bold", fontSize=9,
                           textColor=INDIGO, spaceAfter=10)),
    Paragraph("Sales Playbook", H1),
    Paragraph("How to pitch a multichannel OMS to Indian sellers, and win.", SUB),
    rule(),
    Spacer(1, 16),
]

story += section("start here", "The one thing to lead with")
story += [
    Paragraph(
        "Every competitor opens with the same line: manage all your channels from one dashboard. "
        "It describes the category, it does not create urgency, and no seller can put a rupee "
        "figure on it. You need a hook that is a number they already feel.", P),
    callout(
        "<b>Lead with failed deliveries.</b> Not the dashboard, not ONDC, not the "
        "price. A parcel does not turn around on the first missed attempt, it turns "
        "around after two or three, and almost nobody acts inside that window "
        "because nobody watches the courier panel hourly.", "indigo"),
    Spacer(1, 10),
    callout(
        "<b>Do not pitch COD confirmation.</b> Flipkart and Amazon already verify "
        "COD orders and call the buyer themselves. A second confirmation from the "
        "seller is duplicated, irritating, and the seller cannot convert a "
        "marketplace order to prepaid anyway. Pitching it makes you look like you "
        "do not know the market.", "red"),
    Spacer(1, 14),
]

story += section("the maths", "Why this hook is undeniable")
story += [
    Paragraph("Walk a seller through this on paper or on WhatsApp. They will recognise every line.", P),
    Spacer(1, 4),
    table([
        ["Line", "Number", "Where it comes from"],
        ["Orders a month", "1,000", "a seller who has found product-market fit"],
        ["Fail on the first attempt", "180", "wrong address, nobody home, refused at the door"],
        ["Turn into returns", "130", "because nobody acted inside the window"],
        ["Cost of one return", "Rs. 150", "forward shipping, reverse shipping, packaging"],
        ["Lost every month", "Rs. 19,500", "before counting stock blocked for 15 days"],
    ], [42 * mm, 30 * mm, 98 * mm], highlight_last_row=True),
    Spacer(1, 10),
    callout(
        "Sellvio is Rs. 999. Stop one return in five and the seller saves Rs. 3,900 a month. "
        "The product pays for itself four times over on a single line item, before they touch "
        "inventory sync, GST invoicing or reconciliation.", "green"),
]

story.append(PageBreak())

# ── How it actually works ───────────────────────────────────────────────
story += section("the question that decides the sale",
                 "How Sellvio actually stops a return")
story += [
    callout(
        "<b>Say this first, every time:</b> Rs. 19,500 is what you lose, not what "
        "we save. We help you recover a part of it. Overclaim here and the seller "
        "churns in month two.", "red"),
    Spacer(1, 12),

    Paragraph("<b>After shipping: the failed delivery gets caught</b>", H3),
    Paragraph(
        "This is the main event. Sellvio polls the seller's own courier account, "
        "reads the status text, and raises a failed delivery the same day with the "
        "reason the courier gave. Wrong address, nobody home, refused, phone "
        "unreachable, outside the delivery area. The seller corrects it or rebooks "
        "while the parcel is still in the city.", P),
    Spacer(1, 8),
    Paragraph("<b>Before shipping: the buyer gets scored</b>", H3),
    Paragraph(
        "Secondary, and be careful how you sell it. The marketplace runs its own "
        "COD check, but that check is per order and anonymous. Your score knows "
        "this buyer already sent two parcels back to this seller. That is real "
        "information the marketplace cannot give them, but on a marketplace order "
        "it is insight rather than an action, because they cannot switch it to "
        "prepaid and cancelling hurts their metrics. It drives real decisions on "
        "their own Shopify or WooCommerce store, where they control checkout.", P),
    Spacer(1, 3),
    table([
        ["Signal", "Adds", "Why it matters"],
        ["Order over Rs. 5,000", "+20", "bigger the cash ask, likelier the refusal at the door"],
        ["New customer", "+15", "no history with this seller to judge by"],
        ["Flagged pincode", "+25", "areas with a known pattern of failed deliveries"],
        ["More than 2 past cancellations", "+30", "this buyer cancels as a habit"],
        ["More than 1 past RTO", "+35", "the single strongest predictor of another one"],
        ["Clean repeat buyer", "-20", "reward the ones who always take delivery"],
    ], [52 * mm, 18 * mm, 100 * mm]),
    Spacer(1, 8),
    Paragraph(
        "Score 60 or above is flagged high risk. The seller phones to confirm, "
        "offers prepaid instead, or cancels before spending on packing and freight.", P),
    Spacer(1, 12),

    Paragraph("<b>The arithmetic, honestly</b>", H3),
    table([
        ["Where it comes from", "RTOs prevented", "Value"],
        ["Failed deliveries caught inside the window", "20 to 25", "Rs. 3,000 to 3,750"],
        ["Repeat-RTO buyers handled differently", "15 to 20", "Rs. 2,250 to 3,000"],
        ["Realistic total", "35 to 45", "Rs. 5,000 to 6,700"],
        ["What we claim publicly", "26", "Rs. 3,900"],
    ], [78 * mm, 40 * mm, 52 * mm]),
    Spacer(1, 8),
    callout(
        "We publish the lower number on purpose. A seller who expected Rs. 3,900 "
        "and got Rs. 5,000 renews. One who expected Rs. 19,000 and got Rs. 5,000 "
        "tells other sellers you exaggerate.", "green"),
]

story.append(PageBreak())

story += section("be straight about this", "What is live today, and what is not")
story += [
    Paragraph(
        "Checked against the running production API, not the roadmap. A seller "
        "finds this out either way, and telling them first is what makes the rest "
        "of your pitch believable.", P),
    Spacer(1, 6),

    Paragraph("<b>Lead with these. They work.</b>", H3),
    table([
        ["Capability", "How to say it"],
        ["COD risk scoring", "Every COD order is scored the moment it arrives, on Amazon, Flipkart, Meesho, Shopify and ONDC alike."],
        ["Unified order inbox", "One list for every channel, with search, date filters and bulk accept."],
        ["NDR visibility", "Failed deliveries reach you the same day with the courier's reason. You act, we make sure you see it in time."],
        ["GST invoicing", "Generate and print a compliant invoice from the order, CGST, SGST and IGST handled."],
        ["Customer tracking page", "A link you send on WhatsApp. No login, shows the timeline and courier tracking."],
        ["Inventory and low stock", "Stock per warehouse with low stock alerts."],
    ], [40 * mm, 130 * mm]),
    Spacer(1, 8),

    Paragraph("<b>True, but say it precisely</b>", H3),
    table([
        ["Capability", "The honest wording"],
        ["Inventory sync", "Stock updates across channels when a sync runs, not automatically on every order yet. Do not promise two seconds."],
        ["Pincode risk signal", "Only a couple of pincodes are seeded today, so scoring effectively runs on buyer history and order value. Still works, just do not claim area intelligence."],
    ], [40 * mm, 130 * mm]),
    Spacer(1, 8),

]
story.append(PageBreak())
story += section("be straight about this", "What to avoid in front of a prospect")
story += [
    Paragraph(
        "None of these are dealbreakers on their own. Opening one by accident in "
        "front of a seller is what does the damage.", P),
    Spacer(1, 6),
    Paragraph("<b>Do not open these screens in a demo</b>", H3),
    table([
        ["Screen", "What happens if you open it"],
        ["Shipping", "Rate comparison, labels and manifests all fail. Shiprocket is not connected."],
        ["WhatsApp notify button", "Returns a send failure. Meta credentials are not set."],
        ["Forgot password", "The endpoint returns 404. Only an admin reset works."],
        ["Team invites", "No email is sent. Resend is not configured."],
    ], [40 * mm, 130 * mm]),
    Spacer(1, 8),

    Paragraph("<b>Never mention these</b>", H3),
    Paragraph(
        "Address validation at checkout is not built. COD OTP generates a code but "
        "nothing delivers it. WhatsApp messaging is deliberately not part of the "
        "pitch: the marketplaces already confirm COD orders themselves, so there is "
        "nothing useful for us to send. Do not promise buyer messaging of any kind.", P),
    Spacer(1, 8),

    callout(
        "<b>The sentence that is accurate today:</b> we tell you which orders to "
        "worry about, and which failed deliveries you can still save. You make the "
        "call, we make sure you see it in time. That is still a better offer than "
        "finding out at the returns shelf three weeks later.", "green"),
]

story.append(PageBreak())

# ── Pitch scripts ───────────────────────────────────────────────────────
story += section("scripts", "Three ways to open")
story += [
    Paragraph("<b>1. The question that starts every conversation</b>", H3),
    Paragraph("Never open with what Sellvio is. Open with what is bleeding.", P),
    script_box([
        '"How many of your COD orders come back undelivered?"',
        "They will say 20%, 25%, sometimes 30%. Now the problem is theirs, not your pitch.",
        '"That is about Rs. 19,000 a month you are spending to ship boxes back to yourself."',
    ]),
    Spacer(1, 12),

    Paragraph("<b>2. WhatsApp, cold</b>", H3),
    script_box([
        '"Hi [name], I build software for sellers on Amazon and Flipkart. Quick question: '
        'what percent of your COD orders come back as RTO?"',
        "Wait for the reply. Do not send a second message. The reply is the whole opening.",
        '"That is roughly Rs. [X] a month gone. We flag the risky COD orders before you pack '
        'them and chase failed deliveries the same day. Free while we are in beta, takes two '
        'minutes to connect. Want the link?"',
    ]),
    Spacer(1, 12),

    Paragraph("<b>3. In person, at a warehouse or a seller meetup</b>", H3),
    script_box([
        '"Show me your returns shelf."',
        "Every seller has one. Stand next to it while you talk.",
        '"Each of those cost you about Rs. 150 to get there and back. Sellvio tells you which '
        'of those orders looked risky before you shipped them."',
    ]),
    Spacer(1, 14),
]

story += section("positioning", "Your line against each competitor")
story += [
    callout(
        "<b>Checked on their own site.</b> Their plan page lists three tiers with "
        "no prices at all and a Request Demo button on each, and describes their "
        "Growth tier as built for 5,000 to 50 lakh orders a month. They do sell "
        "COD and RTO tooling, so never claim they have none. Claim what is true: "
        "they start where you stop, and they will not tell anyone what it costs.", "indigo"),
    Spacer(1, 10),
    table([
        ["They say", "You say"],
        ["Unicommerce", "Good platform, built for companies doing 5,000 orders a month and up. Their COD tools are an add-on inside that suite and you need a sales call to hear a price. We start where they stop, COD is the main feature, and the price is on the website."],
        ["EasyEcom / Browntape", "Same category, built for bigger operations. We are built for sellers doing 100 to 5,000 orders, and we lead on COD losses because that is where your money actually goes."],
        ["Zoho Inventory", "Good accounting company, generic inventory tool. No COD risk scoring, no NDR workflow, no ONDC. Those are India problems and they are not solving them."],
        ["Excel and WhatsApp groups", "Free until you oversell on Amazon and take an account health hit, or until an RTO wave eats a month of margin. Sellvio is Rs. 999 and it never forgets."],
    ], [34 * mm, 136 * mm]),
]

story.append(PageBreak())

# ── Demo ────────────────────────────────────────────────────────────────
story += section("demo", "The order that closes")
story += [
    Paragraph(
        "Most founders demo in the order the product was built. Demo in the order the seller "
        "feels pain instead. Never open on the dashboard.", P),
    Spacer(1, 4),
    table([
        ["Step", "What you show", "What you say"],
        ["1", "NDR page", "This delivery failed this morning. The courier said wrong address. You have about two days to fix it before it comes back to you."],
        ["2", "A flagged COD order", "And this buyer has sent two parcels back to you before. Flipkart's own check cannot see that, because it does not know your history."],
        ["3", "Orders, all channels", "And everything else you sell, Amazon, Flipkart, Meesho, in one list. Search, filter, accept in bulk."],
        ["4", "Customer tracking link", "Send this to the buyer on WhatsApp. Fewer where is my order calls, fewer refused deliveries."],
        ["5", "Pricing page", "Rs. 999. It is on the website. No call, no contract, cancel whenever."],
    ], [14 * mm, 46 * mm, 110 * mm]),
    Spacer(1, 10),
    callout(
        "<b>Close on a number, not a feature.</b> End with: at your volume this pays for itself "
        "if it saves four returns a month. How many did you have last week?", "indigo"),
    Spacer(1, 14),
]

story += section("objections", "What they will push back with")
story += [
    table([
        ["Objection", "Your answer"],
        ["Flipkart already confirms COD orders", "Correct, and we do not duplicate that. Our job starts after dispatch, when the delivery fails and nobody tells you in time. That part nobody is doing for you."],
        ["I already use Excel", "Excel does not tell you an order is risky at 11pm when you are packing. And it never syncs stock to Flipkart while you sleep. Keep Excel for accounts, let this run dispatch."],
        ["Too costly", "What did last month's RTOs cost you? If it was more than Rs. 999, this is not a cost. And it is free while we are in beta, so you can prove it before paying anything."],
        ["I only sell on one marketplace", "Then start with the COD tools. When you add a second channel, the sync is already built and you will not need to change software."],
        ["Will my data be safe", "Your marketplace passwords never touch us. We connect through each platform's official API, credentials are encrypted, and you can disconnect a channel in one click."],
        ["I tried Unicommerce, too complex", "Fair. That is why our onboarding is five minutes and there is no setup fee and no minimum billing. Connect one channel today, judge it this week."],
        ["Send me details, I will check later", "Send the tracking link demo instead of a brochure. Give them something to click while you are still in the conversation."],
    ], [40 * mm, 130 * mm]),
]

story.append(PageBreak())

# ── Pricing ─────────────────────────────────────────────────────────────
story += section("pricing", "How to handle the money conversation")
story += [
    Paragraph(
        "Price is your closing argument, never your opener. Lead with price and you invite a "
        "comparison you will eventually lose to someone cheaper. Lead with money saved and the "
        "price becomes an easy yes.", P),
    Spacer(1, 4),
    table([
        ["Plan", "Price", "Pitch it as"],
        ["Starter", "Rs. 999", "For sellers doing up to 1,000 orders. This is the one you quote first, and it is the one that beats Unicommerce on the same volume."],
        ["Growth", "Rs. 2,499", "5,000 orders, 5 warehouses. Mention only when they tell you they are past 1,000."],
        ["Professional", "Rs. 4,999", "Unlimited. Do not lead with this. Let them ask."],
    ], [24 * mm, 24 * mm, 122 * mm]),
    Spacer(1, 10),
    Paragraph("<b>Three rules</b>", H3),
    Paragraph(
        "<b>Publish everything.</b> Your biggest competitor hides pricing behind a form. Every "
        "time you show a price on screen you are making an argument about how you do business.", P),
    Paragraph(
        "<b>Never discount on price, discount on time.</b> If they hesitate, give a longer free "
        "period, not a lower rate. A discounted rate is permanent, a free month is not.", P),
    Paragraph(
        "<b>Collect payment yourself for now.</b> UPI or bank transfer, then activate the plan "
        "from the admin panel. No gateway fees and no integration to maintain until volume "
        "justifies it.", P),
    Spacer(1, 14),
]

story += section("acquisition", "Where the first 50 sellers come from")
story += [
    table([
        ["Channel", "How to work it"],
        ["Seller WhatsApp groups", "Every marketplace category has them. Do not post a link. Answer one RTO question properly, then let people ask what you built."],
        ["Amazon and Flipkart seller meetups", "Local events in Jabalpur, Indore, Bhopal, Nagpur. Bring a phone with the demo store loaded, not a laptop deck."],
        ["Shiprocket and courier partners", "They see RTO pain daily and already have the seller relationships. A referral arrangement costs you nothing upfront."],
        ["YouTube in Hindi", "Search volume for how to reduce RTO is real and nobody good is answering it. One honest 8 minute video outranks a landing page."],
        ["Direct outreach", "Marketplace listings show seller names. Find them on Justdial or IndiaMART, message on WhatsApp with the RTO question."],
    ], [40 * mm, 130 * mm]),
    Spacer(1, 12),
    callout(
        "<b>Talk to one seller every evening, without exception.</b> Fifty conversations will "
        "teach you more about what to build than fifty features will. Every founder who skipped "
        "this step built the wrong product beautifully.", "indigo"),
]

story.append(PageBreak())

# ── Don'ts + checklist ──────────────────────────────────────────────────
story += section("avoid", "What not to say")
story += [
    table([
        ["Do not say", "Because"],
        ["We are an OMS", "Nobody wakes up wanting an OMS. They want fewer returns and no oversells."],
        ["We have 40 features", "Feature counts sound like work. Lead with one number they lose every month."],
        ["We support ONDC", "Volumes are still thin. Keep it as proof you are forward looking, never as the opening."],
        ["We are cheaper than Unicommerce", "This frames you as the budget option. You are the one that saves them money, which is a different claim."],
        ["We are AI powered", "Indian sellers have heard it from ten vendors this month. Show the flagged order instead."],
    ], [42 * mm, 128 * mm]),
    Spacer(1, 14),
]

story += section("before every call", "Two minute checklist")
story += [
    Paragraph("&#9744; &nbsp; Demo account is loaded and has orders in it, including one flagged COD order", P),
    Paragraph("&#9744; &nbsp; You know their marketplace and roughly their monthly volume", P),
    Paragraph("&#9744; &nbsp; You have their RTO number ready to convert into rupees", P),
    Paragraph("&#9744; &nbsp; The tracking link demo is open in a second tab", P),
    Paragraph("&#9744; &nbsp; You know what you are asking for at the end, which is a channel connected today, not a follow up next week", P),
    Spacer(1, 16),
    rule(),
    Spacer(1, 8),
    Paragraph(
        "The product is built and it works. The only question left is whether enough sellers "
        "hear about it before they get used to losing the money. That is a conversation problem, "
        "not an engineering one.", QUOTE),
]

def decorate(canvas, doc):
    canvas.saveState()
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(MUTED)
    canvas.drawString(20 * mm, 12 * mm, "Sellvio Sales Playbook")
    canvas.drawRightString(190 * mm, 12 * mm, "Page %d" % doc.page)
    canvas.setStrokeColor(LINE)
    canvas.setLineWidth(0.5)
    canvas.line(20 * mm, 15.5 * mm, 190 * mm, 15.5 * mm)
    canvas.restoreState()

doc = BaseDocTemplate(OUT, pagesize=A4,
                      leftMargin=20 * mm, rightMargin=20 * mm,
                      topMargin=18 * mm, bottomMargin=20 * mm,
                      title="Sellvio Sales Playbook",
                      author="Sellvio")
frame = Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, id="f")
doc.addPageTemplates([PageTemplate(id="main", frames=[frame], onPage=decorate)])
doc.build(story)
print("written:", OUT)
