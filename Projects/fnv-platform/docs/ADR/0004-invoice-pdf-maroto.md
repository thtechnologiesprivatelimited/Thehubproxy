# ADR 0004 — Invoice PDF rendering with pure-Go maroto v2

Date: 2026-07-16 · Status: accepted

## Context

FR-INV-04 requires the marketplace tax invoice (M14) to be downloadable as a
PDF. The invoice is generated against the uploaded PO, is FY-numbered and
immutable once issued, and must print the seller's legal identity, GST/PAN,
address with state code, a verifiable line table (item, billable qty, rate,
grade adjustment, amount), totals, bank-remittance details, and the tenant's
invoice footer/terms. The seller identity block is driven entirely by
per-tenant branding (`tenantcfg.Branding` — `legal_name`, `gstin`, `pan`,
address fields + `state_code`, `phone`/`email`, `primary_color`, bank details,
`invoice_header`/`footer`/`terms`) so there are no per-tenant builds.

The backend is a single Go binary (chi + pgx) deployed as one static artifact.
The realistic PDF options were:

1. **Headless Chromium / wkhtmltopdf** — render an HTML template. Most flexible
   layout, but adds a heavyweight runtime dependency (a browser or a patched Qt
   binary) that must be installed, version-pinned, and sandboxed alongside the
   API. That breaks the single-binary deploy story and complicates the container
   image and local dev.
2. **A pure-Go PDF library** — layout is expressed in Go code, no external
   runtime. Ships inside the existing binary.

ADR 0003 already committed the label-printing pipeline to deterministic,
dependency-light rendering (TSPL text generated in-process, no driver stack).
The invoice PDF follows the same principle for the same reasons.

## Decision

Render the invoice PDF with **pure-Go maroto v2**
(`github.com/johnfercher/maroto/v2`, wrapping `gofpdf`).

- New endpoint `GET /invoices/{invoiceID}/pdf` (RBAC `INV` read, tenant-scoped
  under RLS) loads the issued invoice + lines and the tenant `Branding`, lays
  the document out with maroto, and streams it with
  `Content-Type: application/pdf` and
  `Content-Disposition: inline; filename="invoice-<number>.pdf"`.
- The renderer lives in `backend/internal/modules/inv/pdf.go`; no other module
  is touched. Money is formatted at 2 dp and quantities at 3 dp per the
  platform `dec` conventions (NUMERIC(14,2) / NUMERIC(14,3)).
- The brand `primary_color` (default `#0F6E56`) is the accent for the title
  banner, table header, and totals rule. A logo is embedded **only** when
  `logo_asset_id` is trivially embeddable — a `data:` URI or an existing local
  file — and is omitted gracefully otherwise; remote URLs are never fetched from
  the request path.
- **Tax section is deferred to Q-06.** The invoice schema currently carries no
  tax columns, so the renderer prints only the amounts it has (subtotal = grand
  total) plus an explicit "GST: pending configuration (Q-06)" placeholder. It
  does **not** invent CGST/SGST/IGST rates or splits. When Q-06 lands and tax
  fields exist, `renderTaxSection` is the single extension point.

## Consequences

- The API stays a single static binary: no Chromium, no wkhtmltopdf, nothing to
  install or sandbox in the container or in CI. Deploy and local dev are
  unchanged.
- Trade-off: the layout is **coded**, not templated. Non-trivial visual changes
  mean editing Go (rows/cols/props) rather than an HTML/CSS template, and maroto
  v2's grid is less expressive than a browser. This is an accepted cost for the
  operational simplicity, matching the ADR 0003 stance.
- New Go dependencies enter `go.mod` (maroto v2 and its transitive PDF stack:
  `phpdave11/gofpdf`, `pdfcpu/pdfcpu`, `mattn/go-runewidth`, `pkg/errors`,
  `gopkg.in/yaml.v2`). All pure Go — no cgo, no system libraries.
- The endpoint is covered by an integration test that issues a grade-B invoice
  (E2E-02 shape) and asserts a `%PDF-` body, `application/pdf`, RBAC gating, and
  tenant scoping under real RLS.
