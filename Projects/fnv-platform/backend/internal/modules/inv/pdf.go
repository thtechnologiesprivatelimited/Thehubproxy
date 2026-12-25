// PDF rendering for the GST tax invoice (FR-INV-04). The layout is coded with
// pure-Go maroto v2 (ADR 0004) so the API ships as a single static binary with
// no headless-Chrome dependency. The seller identity, brand colour, bank block
// and footer/terms all come from tenant branding (tenantcfg.Branding); the line
// data and totals come from the immutable issued invoice.
//
// Q-06 (GST rates/splits) is still open: this renderer prints ONLY the tax
// fields the invoice data already carries. Today the schema carries none, so
// the tax section is a labelled placeholder rather than invented CGST/SGST/IGST
// rows. When Q-06 lands and tax columns exist, extend renderTaxSection.
package inv

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/johnfercher/maroto/v2"
	"github.com/johnfercher/maroto/v2/pkg/components/col"
	"github.com/johnfercher/maroto/v2/pkg/components/line"
	"github.com/johnfercher/maroto/v2/pkg/components/text"
	"github.com/johnfercher/maroto/v2/pkg/config"
	"github.com/johnfercher/maroto/v2/pkg/consts/align"
	"github.com/johnfercher/maroto/v2/pkg/consts/border"
	"github.com/johnfercher/maroto/v2/pkg/consts/extension"
	"github.com/johnfercher/maroto/v2/pkg/consts/fontstyle"
	"github.com/johnfercher/maroto/v2/pkg/core"
	"github.com/johnfercher/maroto/v2/pkg/props"

	"github.com/johnfercher/maroto/v2/pkg/components/image"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenantcfg"
)

// invoicePDFData is the fully-resolved payload the renderer draws. Header and
// line fields mirror what the GET /invoices/{id} handler already exposes; buyer
// is the channel + store the invoice bills, poRef is the linked PO number.
type invoicePDFData struct {
	number     string // formatted_number, e.g. FY26-27/INV-000001 (blank => DRAFT)
	status     string
	date       string // fulfilment_date (YYYY-MM-DD)
	fySeries   string // FY prefix parsed from the formatted number
	channel    string // buyer channel code (e.g. FLIPKART)
	storeCode  string // buyer store code
	poRef      string // linked PO formatted number, if any
	grandTotal string // totals->>grandTotal (trimmed decimal string)
	totalTax   string // GST total (CGST+SGST) from per-item rates
	cgst       string
	sgst       string
	payable    string // grandTotal + totalTax
	lines      []pdfLine
}

type pdfLine struct {
	name     string
	grade    string
	billable string // billable_qty (trimmed)
	uom      string // unit the quantity AND the rate are in — see basis.go
	rate     string // rate (trimmed)
	amount   string // amount (trimmed)
	hsn      string // item HSN code
	gstRate  string // item GST rate percent (trimmed)
}

// getPDF renders and streams the invoice as application/pdf. Read-only,
// tenant-scoped (RLS), RBAC INV read — registered alongside the JSON get.
func getPDF(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		invoiceID, err := uuid.Parse(chi.URLParam(r, "invoiceID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid invoice id")
			return
		}
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "load failed")
			return
		}
		defer tx.Rollback(ctx)

		brand, _, err := tenantcfg.Load(ctx, tx)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "branding load failed")
			return
		}

		data, err := loadInvoicePDF(ctx, tx, invoiceID)
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "invoice not found")
			return
		}

		doc, err := buildInvoicePDF(brand, data)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "render failed")
			return
		}
		body := doc.GetBytes()

		filename := data.number
		if filename == "" {
			filename = invoiceID.String()
		}
		// Slashes in the FY series break Content-Disposition filenames.
		filename = strings.ReplaceAll(filename, "/", "-")
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`inline; filename="invoice-%s.pdf"`, filename))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(body)
	}
}

// loadInvoicePDF reads the header + lines for one invoice under the current
// tenant. Mirrors get()'s query and additionally resolves the linked PO number
// so the buyer block can print a PO reference.
func loadInvoicePDF(ctx context.Context, tx pgx.Tx, invoiceID uuid.UUID) (invoicePDFData, error) {
	var out invoicePDFData
	var formatted, poRef *string
	var grandTotal *string
	if err := tx.QueryRow(ctx, `
		SELECT i.status, i.fulfilment_date::text, i.formatted_number,
		       i.totals->>'grandTotal', NULLIF(p.po_number, ''), s.store_code, c.code
		FROM invoices i
		JOIN stores s ON s.tenant_id = i.tenant_id AND s.id = i.store_id
		JOIN channels c ON c.tenant_id = i.tenant_id AND c.id = i.channel_id
		LEFT JOIN pos p ON p.tenant_id = i.tenant_id AND p.id = i.po_id
		WHERE i.tenant_id = current_tenant() AND i.id = $1`,
		invoiceID).Scan(&out.status, &out.date, &formatted, &grandTotal, &poRef, &out.storeCode, &out.channel); err != nil {
		return invoicePDFData{}, err
	}
	if formatted != nil {
		out.number = *formatted
		// The FY series is the part before the trailing "/INV-NNNNNN".
		if idx := strings.LastIndex(*formatted, "/INV-"); idx > 0 {
			out.fySeries = (*formatted)[:idx]
		}
	}
	if poRef != nil {
		out.poRef = *poRef
	}
	if grandTotal != nil {
		out.grandTotal = *grandTotal
	}

	rows, err := tx.Query(ctx, `
		SELECT it.name_en, l.grade, trim_scale(l.billable_qty)::text,
		       COALESCE(NULLIF(l.uom, ''), it.base_uom),
		       trim_scale(l.rate)::text, trim_scale(l.amount)::text,
		       it.hsn_code, trim_scale(it.gst_rate)::text
		FROM invoice_lines l
		JOIN items it ON it.tenant_id = l.tenant_id AND it.id = l.item_id
		WHERE l.tenant_id = current_tenant() AND l.invoice_id = $1
		ORDER BY it.name_en`, invoiceID)
	if err != nil {
		return invoicePDFData{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var l pdfLine
		if err := rows.Scan(&l.name, &l.grade, &l.billable, &l.uom, &l.rate, &l.amount, &l.hsn, &l.gstRate); err != nil {
			return invoicePDFData{}, err
		}
		out.lines = append(out.lines, l)
	}
	if err := rows.Err(); err != nil {
		return invoicePDFData{}, err
	}

	// GST now that each line carries its item's gst_rate: sum tax over lines
	// (CGST + SGST split intra-state), and the payable is subtotal + tax.
	var taxTotal float64
	for _, l := range out.lines {
		amt, _ := strconv.ParseFloat(l.amount, 64)
		rate, _ := strconv.ParseFloat(l.gstRate, 64)
		taxTotal += amt * rate / 100
	}
	subtotal, _ := strconv.ParseFloat(out.grandTotal, 64)
	out.payable = strconv.FormatFloat(subtotal+taxTotal, 'f', 2, 64)
	if taxTotal > 0 {
		out.totalTax = strconv.FormatFloat(taxTotal, 'f', 2, 64)
		out.cgst = strconv.FormatFloat(taxTotal/2, 'f', 2, 64)
		// sgst = totalTax − cgst off the rounded values so the two halves
		// always sum to the tax shown.
		tt, _ := strconv.ParseFloat(out.totalTax, 64)
		cg, _ := strconv.ParseFloat(out.cgst, 64)
		out.sgst = strconv.FormatFloat(tt-cg, 'f', 2, 64)
	}
	return out, nil
}

// buildInvoicePDF lays out the tax invoice with maroto v2 and returns the
// rendered document.
func buildInvoicePDF(b tenantcfg.Branding, d invoicePDFData) (core.Document, error) {
	accent := parseHexColor(b.PrimaryColor)
	white := &props.Color{Red: 255, Green: 255, Blue: 255}

	cfg := config.NewBuilder().
		WithLeftMargin(12).
		WithRightMargin(12).
		WithTopMargin(12).
		WithBottomMargin(12).
		Build()
	m := maroto.New(cfg)

	// --- Title banner (accent background) ---
	m.AddRow(11,
		text.NewCol(12, "TAX INVOICE", props.Text{
			Top: 3, Size: 14, Style: fontstyle.Bold, Align: align.Center, Color: white,
		}),
	).WithStyle(&props.Cell{BackgroundColor: accent})

	// --- Seller identity block + optional logo ---
	sellerName := firstNonEmpty(b.LegalName, b.BusinessName, "Seller")
	sellerLines := sellerIdentityLines(b)

	logoBytes, logoExt, hasLogo := loadEmbeddableLogo(b.LogoAssetID)
	if hasLogo {
		m.AddRow(14,
			image.NewFromBytesCol(3, logoBytes, logoExt, props.Rect{Center: true, Percent: 90}),
			text.NewCol(9, sellerName, props.Text{Top: 2, Size: 13, Style: fontstyle.Bold, Color: accent}),
		)
	} else {
		m.AddRow(9, text.NewCol(12, sellerName, props.Text{Top: 3, Size: 13, Style: fontstyle.Bold, Color: accent}))
	}
	for _, ln := range sellerLines {
		m.AddRow(4.2, text.NewCol(12, ln, props.Text{Size: 8}))
	}
	if strings.TrimSpace(b.InvoiceHeader) != "" {
		m.AddRow(4.5, text.NewCol(12, b.InvoiceHeader, props.Text{Size: 8, Style: fontstyle.Italic}))
	}

	m.AddRow(3, line.NewCol(12, props.Line{Color: accent, Thickness: 0.4}))

	// --- Invoice meta (number / date / FY series) and buyer block, side by side ---
	number := d.number
	if number == "" {
		number = "DRAFT (not issued)"
	}
	metaLeft := []string{
		"Invoice No: " + number,
		"Invoice Date: " + d.date,
	}
	if d.fySeries != "" {
		metaLeft = append(metaLeft, "FY Series: "+d.fySeries)
	}
	if d.status != "" {
		metaLeft = append(metaLeft, "Status: "+strings.ToUpper(d.status))
	}

	buyer := []string{
		"Bill To (Channel): " + d.channel,
		"Store: " + d.storeCode,
	}
	if d.poRef != "" {
		buyer = append(buyer, "PO Ref: "+d.poRef)
	}

	metaRows := len(metaLeft)
	if len(buyer) > metaRows {
		metaRows = len(buyer)
	}
	for i := 0; i < metaRows; i++ {
		var l, rr string
		if i < len(metaLeft) {
			l = metaLeft[i]
		}
		if i < len(buyer) {
			rr = buyer[i]
		}
		style := props.Text{Size: 9}
		if i == 0 {
			style.Style = fontstyle.Bold
		}
		m.AddRow(5,
			text.NewCol(6, l, style),
			text.NewCol(6, rr, style),
		)
	}

	m.AddRow(2, line.NewCol(12, props.Line{Color: accent, Thickness: 0.2}))

	// --- Line table header ---
	headerText := func(s string, a align.Type) props.Text {
		return props.Text{Top: 1.5, Size: 8.5, Style: fontstyle.Bold, Align: a, Color: white}
	}
	m.AddRow(7,
		text.NewCol(5, "Item", headerText("Item", align.Left)),
		text.NewCol(2, "Qty", headerText("Qty", align.Right)),
		text.NewCol(2, "Rate", headerText("Rate", align.Right)),
		text.NewCol(3, "Amount", headerText("Amount", align.Right)),
	).WithStyle(&props.Cell{BackgroundColor: accent})

	// --- Line rows ---
	for _, l := range d.lines {
		item := l.name
		if note := gradeNote(l.grade); note != "" {
			item = item + "  (" + note + ")"
		}
		if l.hsn != "" {
			item = item + "   HSN " + l.hsn
		}
		m.AddRow(6,
			text.NewCol(5, item, props.Text{Top: 1, Size: 8.5, Align: align.Left}),
			// The unit rides with the number. A bare "14" next to a bare "46"
			// is what let a per-pack rate be multiplied by a kilo count for so
			// long without anyone seeing it.
			text.NewCol(2, l.billable+" "+l.uom, props.Text{Top: 1, Size: 8.5, Align: align.Right}),
			text.NewCol(2, formatMoney(l.rate)+"/"+l.uom, props.Text{Top: 1, Size: 8.5, Align: align.Right}),
			text.NewCol(3, formatMoney(l.amount), props.Text{Top: 1, Size: 8.5, Align: align.Right}),
		).WithStyle(&props.Cell{BorderType: border.Bottom, BorderColor: &props.Color{Red: 210, Green: 210, Blue: 210}, BorderThickness: 0.1})
	}

	// --- Totals ---
	m.AddRow(2, line.NewCol(12, props.Line{Color: accent, Thickness: 0.2}))
	m.AddRow(7,
		col.New(7),
		text.NewCol(2, "Subtotal", props.Text{Top: 1.5, Size: 9, Style: fontstyle.Bold, Align: align.Right}),
		text.NewCol(3, formatMoney(d.grandTotal), props.Text{Top: 1.5, Size: 9, Style: fontstyle.Bold, Align: align.Right}),
	)

	renderTaxSection(m, d)

	m.AddRow(8,
		col.New(7),
		text.NewCol(2, "Grand Total", props.Text{Top: 2, Size: 10, Style: fontstyle.Bold, Align: align.Right, Color: accent}),
		text.NewCol(3, formatMoney(d.payable), props.Text{Top: 2, Size: 10, Style: fontstyle.Bold, Align: align.Right, Color: accent}),
	).WithStyle(&props.Cell{BorderType: border.Top, BorderColor: accent, BorderThickness: 0.3})

	// --- Bank remittance block ---
	if bank := bankLines(b); len(bank) > 0 {
		m.AddRow(6, text.NewCol(12, "Bank Details / Remittance", props.Text{Top: 2, Size: 9, Style: fontstyle.Bold, Color: accent}))
		for _, ln := range bank {
			m.AddRow(4.2, text.NewCol(12, ln, props.Text{Size: 8}))
		}
	}

	// --- Terms + footer ---
	if strings.TrimSpace(b.InvoiceTerms) != "" {
		m.AddRow(6, text.NewCol(12, "Terms", props.Text{Top: 2, Size: 9, Style: fontstyle.Bold, Color: accent}))
		m.AddRow(5, text.NewCol(12, b.InvoiceTerms, props.Text{Size: 8}))
	}
	if strings.TrimSpace(b.InvoiceFooter) != "" {
		m.AddRow(3, line.NewCol(12, props.Line{Color: accent, Thickness: 0.2}))
		m.AddRow(6, text.NewCol(12, b.InvoiceFooter, props.Text{Top: 1, Size: 8, Align: align.Center, Style: fontstyle.Italic}))
	}

	return m.Generate()
}

// renderTaxSection prints ONLY the tax information the invoice data carries.
// The current schema has no tax columns (Q-06 is open), so this prints an
// explicit placeholder instead of inventing CGST/SGST/IGST rows. When tax
// fields are added post-Q-06, replace the placeholder with real rows.
func renderTaxSection(m core.Maroto, d invoicePDFData) {
	if d.totalTax == "" || d.totalTax == "0" {
		return // no GST rate configured on any line
	}
	m.AddRow(5,
		col.New(7),
		text.NewCol(2, "CGST", props.Text{Top: 1, Size: 8.5, Align: align.Right}),
		text.NewCol(3, formatMoney(d.cgst), props.Text{Top: 1, Size: 8.5, Align: align.Right}),
	)
	m.AddRow(5,
		col.New(7),
		text.NewCol(2, "SGST", props.Text{Top: 1, Size: 8.5, Align: align.Right}),
		text.NewCol(3, formatMoney(d.sgst), props.Text{Top: 1, Size: 8.5, Align: align.Right}),
	)
}

// gradeNote renders the grade adjustment note shown on a line. Grade B is
// billed at 50% of the grade-A rate (A-01), so it gets an explicit note.
func gradeNote(grade string) string {
	switch grade {
	case "B":
		return "Grade B @50%"
	case "A":
		return "Grade A"
	default:
		if grade == "" {
			return ""
		}
		return "Grade " + grade
	}
}

// sellerIdentityLines builds the seller identity lines (GSTIN/PAN, address with
// state code, phone/email) from branding, skipping empty fields.
func sellerIdentityLines(b tenantcfg.Branding) []string {
	var lines []string
	var idParts []string
	if b.GSTIN != "" {
		idParts = append(idParts, "GSTIN: "+b.GSTIN)
	}
	if b.PAN != "" {
		idParts = append(idParts, "PAN: "+b.PAN)
	}
	if len(idParts) > 0 {
		lines = append(lines, strings.Join(idParts, "    "))
	}

	if b.AddressLine1 != "" {
		lines = append(lines, b.AddressLine1)
	}
	if b.AddressLine2 != "" {
		lines = append(lines, b.AddressLine2)
	}
	// City, State (state code) - Pincode
	cityState := joinNonEmpty(", ", b.City, b.State)
	stateCode := ""
	if b.StateCode != "" {
		stateCode = " (State Code: " + b.StateCode + ")"
	}
	tail := joinNonEmpty(" - ", cityState, b.Pincode)
	if tail != "" || stateCode != "" {
		lines = append(lines, strings.TrimSpace(tail+stateCode))
	}

	contact := ""
	if b.Phone != "" {
		contact = "Phone: " + b.Phone
	}
	if b.Email != "" {
		if contact != "" {
			contact += "    "
		}
		contact += "Email: " + b.Email
	}
	if contact != "" {
		lines = append(lines, contact)
	}
	return lines
}

// bankLines builds the remittance block lines from branding, skipping empties.
func bankLines(b tenantcfg.Branding) []string {
	var lines []string
	if b.BankName != "" {
		lines = append(lines, "Bank: "+b.BankName)
	}
	if b.BankAccountNo != "" {
		lines = append(lines, "A/C No: "+b.BankAccountNo)
	}
	acc := joinNonEmpty("    ",
		prefixIf("IFSC: ", b.BankIFSC),
		prefixIf("Branch: ", b.BankBranch),
	)
	if acc != "" {
		lines = append(lines, acc)
	}
	return lines
}

// loadEmbeddableLogo returns logo bytes ONLY when logo_asset_id is trivially
// embeddable: a data: URI (base64) or an existing local file path. Remote URLs
// (http/https) are never fetched — the logo is omitted gracefully.
func loadEmbeddableLogo(assetID string) ([]byte, extension.Type, bool) {
	assetID = strings.TrimSpace(assetID)
	if assetID == "" {
		return nil, "", false
	}

	// data:image/png;base64,....
	if strings.HasPrefix(assetID, "data:") {
		comma := strings.IndexByte(assetID, ',')
		if comma < 0 {
			return nil, "", false
		}
		meta, payload := assetID[5:comma], assetID[comma+1:]
		if !strings.Contains(meta, "base64") {
			return nil, "", false
		}
		raw, err := base64.StdEncoding.DecodeString(payload)
		if err != nil || len(raw) == 0 {
			return nil, "", false
		}
		ext := extension.Png
		switch {
		case strings.Contains(meta, "jpeg"), strings.Contains(meta, "jpg"):
			ext = extension.Jpeg
		}
		return raw, ext, true
	}

	// Explicit remote URL: never fetch.
	if strings.HasPrefix(assetID, "http://") || strings.HasPrefix(assetID, "https://") {
		return nil, "", false
	}

	// Local file path (absolute or relative) that actually exists.
	if info, err := os.Stat(assetID); err == nil && !info.IsDir() {
		raw, err := os.ReadFile(assetID)
		if err != nil || len(raw) == 0 {
			return nil, "", false
		}
		ext := extension.Png
		lower := strings.ToLower(assetID)
		switch {
		case strings.HasSuffix(lower, ".jpg"), strings.HasSuffix(lower, ".jpeg"):
			ext = extension.Jpeg
		}
		return raw, ext, true
	}
	return nil, "", false
}

// formatMoney renders a decimal string as money at 2 dp, matching the app's
// NUMERIC(14,2) convention. Totals are stored trimmed (e.g. "1250"), so this
// normalises them for display ("1250.00"). Non-numeric input is returned as-is.
func formatMoney(s string) string {
	if s == "" {
		return ""
	}
	v, err := dec.New(s)
	if err != nil {
		return s
	}
	return dec.Money(v).StringFixed(2)
}

func parseHexColor(hex string) *props.Color {
	hex = strings.TrimPrefix(strings.TrimSpace(hex), "#")
	if len(hex) != 6 {
		hex = strings.TrimPrefix(tenantcfg.DefaultPrimaryColor, "#")
	}
	r, err1 := strconv.ParseInt(hex[0:2], 16, 0)
	g, err2 := strconv.ParseInt(hex[2:4], 16, 0)
	bl, err3 := strconv.ParseInt(hex[4:6], 16, 0)
	if err1 != nil || err2 != nil || err3 != nil {
		return &props.Color{Red: 15, Green: 110, Blue: 86} // #0F6E56
	}
	return &props.Color{Red: int(r), Green: int(g), Blue: int(bl)}
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func joinNonEmpty(sep string, vals ...string) string {
	var parts []string
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			parts = append(parts, v)
		}
	}
	return strings.Join(parts, sep)
}

func prefixIf(prefix, v string) string {
	if strings.TrimSpace(v) == "" {
		return ""
	}
	return prefix + v
}
