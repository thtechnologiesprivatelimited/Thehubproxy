# Amazon SP-API — Registration Pack

Everything needed to register Sellvio as a **public** SP-API developer.
Prepared 2026-08-20.

---

## 1. Which path, and why

Register through the **Solution Provider Portal** as a *public* developer.

- **Free.** The $1,400/year developer fee announced in November 2025 was cancelled.
  Registration, portal access and production usage cost nothing.
- **No selling account needed.** The Professional-account requirement (₹999/month)
  applies only to *private* applications — using SP-API on your own seller account.
  Sellvio is authorised by other sellers, so it does not apply.
- **Sole proprietor is fine.** No incorporation requirement on the public path.

Start at <https://developer.amazonservices.com/register>.

---

## 2. Registrant details

| Field | Value |
|---|---|
| Legal name | Abhishek Singh |
| Entity type | Sole proprietor / individual developer |
| Country | India |
| Tax ID | Your individual PAN |
| Business email | `support@forbedev.com` |
| Privacy contact | `privacy@forbedev.com` |
| Public website | <https://sellvio.forbedev.com> |
| Privacy policy | <https://sellvio.forbedev.com/privacy> |
| OAuth login URI | `https://sellvio.forbedev.com/api/integrations/amazon/auth` |
| OAuth redirect URI | `https://sellvio.forbedev.com/api/integrations/amazon/callback` |
| SPP account | `A14JLQ5QJF9SFU` |
| App client (sandbox) | `amzn1.sp.solution.faba34d4-d6e7-48d9-b528-7a5c2575bb85` |

The operator named in the privacy policy and the registrant name **must match** —
both now say Abhishek Singh. Do not change one without the other.

---

## 3. Roles to request

Request only what the product actually uses. Every extra role invites scrutiny.

| Role | Needed? | Why |
|---|---|---|
| Inventory and Order Tracking | **Yes** | Populates the unified order queue, drives stock sync |
| Direct-to-Consumer Shipping | **Yes** (PII) | Buyer address is required to book shipments and diagnose failed deliveries |
| Product Listing | **Yes** | Catalogue sync into the products module |
| Pricing | Optional | Only if you surface price management |
| Finance and Accounting | Optional | Payments reconciliation module |
| Tax Invoicing | Optional | GST invoice generation |
| Brand Analytics / Selling Partner Insights | **No** | Not used — do not request |

**Direct-to-Consumer Shipping is the restricted one.** It exposes buyer name,
address and phone, and it is what triggers the Data Protection Policy audit.
Justify it in terms of shipment booking and failed-delivery detection, which is
exactly what the product does.

---

## 4. Developer profile text

Under 500 words, original content. Do not paste anything from Amazon's own AUP
or DPP — reviewers flag copied policy language. Ready to paste:

> Sellvio is a multichannel order management system for independent ecommerce
> sellers in India. Our users typically ship between 100 and 5,000 orders a month
> across Amazon, Flipkart, Meesho, Shopify and their own websites, and they manage
> those channels today by logging into each seller panel separately and
> reconciling by hand in spreadsheets.
>
> Sellvio brings those channels into one dashboard. Once a seller authorises their
> Amazon selling account, we retrieve their orders and listings so they can see
> every channel's orders in a single queue, keep stock levels aligned so an item
> sold on Amazon is decremented everywhere else, generate GST-compliant invoices,
> and book shipments through the courier account they already use.
>
> The capability our users come to us for is failed-delivery detection. In Indian
> ecommerce a large share of cash-on-delivery parcels fail on the first attempt,
> and a seller has roughly forty-eight hours to correct an address or request a
> reattempt before the courier returns the parcel. Sellers usually discover the
> problem only when the return arrives. Sellvio polls courier tracking, classifies
> the failure reason, and surfaces it the same day with the remaining time shown,
> so the seller can act while it is still recoverable. Sellvio reports and warns;
> the seller decides what to do and acts in their own courier panel. We do not
> take fulfilment actions on their behalf.
>
> We request order and shipping data because both functions depend on it. Order
> retrieval populates the unified queue and drives inventory decrements. Buyer
> name, address and contact details are required to book a shipment with the
> courier and to detect and diagnose a failed delivery, which is the core of what
> our users pay for.
>
> Buyer personal information is used only to fulfil the order it belongs to. We do
> not use it for marketing, we do not combine it across sellers, we do not build
> buyer profiles, and we do not sell or share it with anyone other than the
> courier the seller has chosen. Each seller's data is isolated by tenant and
> every request is scoped to the authenticated seller.
>
> Sellvio is operated by Abhishek Singh, an independent software developer in
> India. The application is a Node.js service with a PostgreSQL database.
> Marketplace credentials and tokens are encrypted with AES-256-GCM before
> storage, all traffic is served over TLS, and administrative access to a seller's
> account is recorded in an audit log.

---

## 5. Security questionnaire — honest answers

You answer these as the technical owner. **Everything below is true of the
codebase as it stands today**, except where marked ⚠️.

**Encryption in transit.** All traffic is served over TLS. The web application,
the API and the database connection all require TLS; the database rejects
non-TLS connections.

**Encryption at rest.** Marketplace credentials and OAuth tokens are encrypted
with AES-256-GCM (`apps/api/src/lib/encryption.ts`) before being written to the
database. The managed database provider encrypts stored data at rest.

**Key management.** ⚠️ The encryption key is held as an environment variable on
the hosting platform, not in a dedicated key management service. Say this
plainly — do not claim a KMS you do not run.

**Access control.** Multi-tenant isolation: every API request derives its tenant
from the authenticated session, never from client input. Role-based permissions
gate destructive operations. Passwords are salted and hashed with scrypt.

**Administrative access.** Limited to the operator. Where an administrator views
a seller's account for support, that access is written to an audit log with the
acting user recorded.

**Logging and monitoring.** Application errors are reported to Sentry. Channel
sync activity is written to a sync log. Administrative actions are written to an
audit log.

**Rate limiting.** Public and authentication endpoints are rate limited.

**Incident response.** A written incident response plan is maintained at
`docs/incident-response-plan.md`. It defines what constitutes an incident, how
incidents are detected, containment and assessment steps, and notification
windows: affected sellers within 72 hours of confirmation, and Amazon within 24
hours where SP-API data is involved. Security reports are received at
`security@forbedev.com`.

**Data retention and deletion.** Buyer personal information sourced from a
marketplace is redacted 30 days after the order is delivered. A scheduled job
clears buyer name, phone, email and street address, retaining only the order
record, line items and area-level location (city, state, pincode) needed for
tax records and delivery analytics.

Where a return, failed delivery or payment dispute is open, buyer details are
retained until the matter closes and for 30 days afterwards, since a seller may
have to evidence what was shipped and to where. Orders carrying a GST invoice
with a buyer GSTIN are retained as required by Indian tax law.

Sellers may request deletion of their account and all associated data, which is
actioned within 30 days.

---

## 6. Gaps to close before submitting

**1. ~~PII retention purge~~ — BUILT 2026-08-20.**
`apps/api/src/modules/privacy/retention.ts`, exposed at
`POST /internal/pii-retention` (guarded by `INTERNAL_CRON_SECRET`).

Redacts buyer name, phone, email and street address on marketplace orders
delivered more than 30 days ago. Keeps order number, totals, line items, dates
and city/state/pincode. Skips orders with a GST invoice carrying a buyer GSTIN.
Own-store channels (Shopify, WooCommerce) are excluded — there the seller is the
controller.

Two locks before anything is deleted: `PII_RETENTION_ENABLED=true` must be set on
the deployment, **and** the caller must pass `?dryRun=false`. Absent either, it
reports what it would touch and changes nothing.

Env: `PII_RETENTION_ENABLED`, `PII_RETENTION_DAYS` (default 30),
`PII_RETENTION_CHANNELS` (default `amazon,flipkart,meesho`).

Verified against production: the eligibility query and both redaction statements
execute cleanly on the live schema (checked inside a rolled-back transaction).

**2. ~~Written incident response plan~~ — WRITTEN 2026-08-20.**
`docs/incident-response-plan.md`. Covers detection, containment, notification
windows (sellers within 72h, Amazon within 24h via the Solution Provider Portal),
recovery and review, plus a plainly stated limitations section. Read it before
you answer the questionnaire — it is written to be true, not flattering.

**3. ~~OAuth callback and cookies~~ — RESOLVED 2026-08-20.**
Both OAuth URLs must be on the **web origin**, not the API host. The session
cookie is set for `sellvio.forbedev.com`, and the API is reached through the
`/api/integrations` proxy, so a browser landing on `sellvio-1.onrender.com`
arrives with no cookie and gets a 401 every time.

Register these, not the onrender.com equivalents:
- Login URI: `https://sellvio.forbedev.com/api/integrations/amazon/auth`
- Redirect URI: `https://sellvio.forbedev.com/api/integrations/amazon/callback`

The proxy now forwards 3xx responses instead of following them server-side,
which the OAuth handoff depends on.

---

## 7. After approval

1. Amazon issues LWA client ID and client secret.
2. Set on Render **three** values, not two:
   - `AMAZON_SP_APP_ID` — the Solution Provider app id, `amzn1.sellerapps.app...`.
     This is what the consent screen takes.
   - `AMAZON_SP_CLIENT_ID` — the LWA client id, `amzn1.application-oa2-client...`
   - `AMAZON_SP_CLIENT_SECRET` — the LWA secret

   The app id and the LWA client id are different values from the same portal,
   and they are not interchangeable. The consent URL uses the app id; the token
   exchange uses the LWA pair. Getting this wrong produces an authorization page
   that fails with no useful error.
3. Confirm `BETTER_AUTH_URL=https://sellvio-1.onrender.com` — the redirect URI is
   derived from it in `apps/api/src/integrations/amazon/routes.ts`.
4. Test the authorisation flow against a sandbox seller account.
5. Until approval lands, sellers can still run fully on Sellvio by connecting
   their Shiprocket account — marketplace orders are read from there instead.

---

## Sources

- [SP-API registration overview](https://developer-docs.amazon.com/sp-api/docs/sp-api-registration-overview)
- [Register as a public SP-API developer](https://developer-docs.amazon/sp-api/docs/register-as-a-public-developer)
- [Register as a private SP-API developer](https://developer-docs.amazon/sp-api/docs/register-as-a-private-developer)
