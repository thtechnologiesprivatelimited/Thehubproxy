package export

import (
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

// The pricing table, with the real values that overlapped on paper.
var (
	pricingHeaders = []string{"Item code", "Channel code", "Item name", "Channel", "Base price",
		"UOM", "Grading", "Vendor margin", "Packaging", "Labour", "Transit", "Final LP"}
	pricingRows = [][]string{
		{"FWR0005", "10237118", "AAK FLOWER GARLAND", "Blinkit", "10", "1", "0%", "0%", "0", "0", "0", "10"},
		{"FWR0014", "FFWH32SZNFU8YG9XZK2ASSORTED", "ASSORTED POOJA FLOWER", "Flipkart", "—", "1", "0%", "0%", "0", "0", "0", "—"},
		{"IMP0001", "FRTGFWZT6B7KZQK6", "AVOCADO TANZANIA", "Flipkart", "75", "1", "0%", "0%", "0", "0", "0", "75"},
		{"BABYCORN", "VEGFF2S8VWKTC4B7", "Baby Corn Peeled 100 gm", "Flipkart", "29.4", "0.1", "0%", "0%", "0", "0", "0", "2.94"},
		{"BLUEIMPO", "10110378", "Blueberry - Imported 125 g", "Blinkit", "141.6", "0.125", "0%", "0%", "0", "0", "0", "17.7"},
	}
)

// widths reproduces WritePDF's column arithmetic so the tests measure the same
// geometry the renderer uses.
func widths(headers []string, rows [][]string) []float64 {
	const fontSize, grid, usable, cellPad = 7.5, 48, 297.0 - 16, 2.0
	natural := make([]float64, len(headers))
	for i, h := range headers {
		natural[i] = textWidth(h, fontSize, true) + cellPad
	}
	for _, r := range rows {
		for i, v := range r {
			if w := textWidth(v, fontSize, false) + cellPad; w > natural[i] {
				natural[i] = w
			}
		}
	}
	atomic := make([]float64, len(headers))
	for i, h := range headers {
		vals := make([]string, 0, len(rows))
		for _, r := range rows {
			vals = append(vals, r[i])
		}
		atomic[i] = atomicWidth(h, vals, fontSize) + cellPad
	}
	sp := spans(natural, atomic, grid, usable)
	fit := make([]float64, len(sp))
	for i, s := range sp {
		fit[i] = float64(s)/float64(grid)*usable - cellPad - 0.5
	}
	return fit
}

// The bug on paper: no line of any cell may be wider than the column holding
// it. maroto draws an over-wide line as-is, straight across its neighbour.
func TestNoCellLineOverflowsItsColumn(t *testing.T) {
	fit := widths(pricingHeaders, pricingRows)
	// The header row is drawn bold and must be measured as bold; the data rows
	// are regular. Measuring everything as bold would flag lines that actually
	// fit, and measuring everything as regular would miss a header that does not.
	for _, row := range append([][]string{pricingHeaders}, pricingRows...) {
		bold := &row[0] == &pricingHeaders[0]
		for i, v := range row {
			for _, line := range wrapLines(v, fit[i], 7.5, bold) {
				if w := textWidth(line, 7.5, bold); w > fit[i]+0.01 {
					t.Errorf("column %d (%s): line %q is %.2fmm in a %.2fmm column",
						i, pricingHeaders[i], line, w, fit[i])
				}
			}
		}
	}
}

// A Flipkart channel code has no spaces, so maroto's space-only wrapper leaves
// it whole and it bleeds. It must come back as several pieces.
func TestLongUnbrokenTokenIsSplit(t *testing.T) {
	lines := wrapLines("FFWH32SZNFU8YG9XZK2ASSORTED", 12, 7.5, false)
	if len(lines) < 2 {
		t.Fatalf("expected the code to be broken up, got %q", lines)
	}
	if got := strings.Join(lines, ""); got != "FFWH32SZNFU8YG9XZK2ASSORTED" {
		t.Errorf("breaking it lost or changed characters: %q", got)
	}
}

// Every column must survive: a zero-width column does not render at all, and
// the spans have to add up to the grid exactly or the row is malformed.
func TestSpansCoverTheGridAndKeepEveryColumn(t *testing.T) {
	const grid = 48
	natural := make([]float64, len(pricingHeaders))
	for i, h := range pricingHeaders {
		natural[i] = textWidth(h, 7.5, true) + 2
	}
	for _, r := range pricingRows {
		for i, v := range r {
			if w := textWidth(v, 7.5, false) + 2; w > natural[i] {
				natural[i] = w
			}
		}
	}
	atomic := make([]float64, len(pricingHeaders))
	for i, h := range pricingHeaders {
		vals := make([]string, 0, len(pricingRows))
		for _, r := range pricingRows {
			vals = append(vals, r[i])
		}
		atomic[i] = atomicWidth(h, vals, 7.5) + 2
	}
	sp := spans(natural, atomic, grid, 297.0-16)
	sum := 0
	for i, s := range sp {
		if s < 1 {
			t.Errorf("column %d got span %d — it would not render", i, s)
		}
		sum += s
	}
	if sum != grid {
		t.Errorf("spans total %d, want exactly the grid %d", sum, grid)
	}
	// The point of measuring: the name column must end up wider than "Labour".
	name, labour := sp[2], sp[9]
	if name <= labour {
		t.Errorf("item name (span %d) should be wider than Labour (span %d)", name, labour)
	}
}

// The old layout gave all twelve columns one unit each. Guard the regression.
func TestColumnsAreNotAllEqual(t *testing.T) {
	fit := widths(pricingHeaders, pricingRows)
	for i := 1; i < len(fit); i++ {
		if fit[i] != fit[0] {
			return
		}
	}
	t.Fatal("every column came out the same width — proportional layout is not applied")
}

// An unknown rune must not be free: charging zero is how text silently
// outgrows its column.
func TestUnknownRuneIsNotFree(t *testing.T) {
	if w := textWidth("—", 7.5, false); w <= 0 {
		t.Fatalf("em dash measured %.3fmm", w)
	}
}

// Renders the real table so the output can be inspected as a document, not
// just as numbers.
func TestWritePDFRenders(t *testing.T) {
	w := httptest.NewRecorder()
	WritePDF(w, "Pricing — landed price per marketplace pack", "sample", pricingHeaders, pricingRows)
	if w.Code != 200 {
		t.Fatalf("status %d", w.Code)
	}
	b := w.Body.Bytes()
	if len(b) < 1000 || string(b[:4]) != "%PDF" {
		t.Fatalf("not a PDF: %d bytes", len(b))
	}
	if out := os.Getenv("PDF_OUT"); out != "" {
		if err := os.WriteFile(out, b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// The first attempt's other failure: with columns sized purely in proportion to
// their widest content, the pack size 0.125 was rendered as "0. 12 5" and the
// header "UOM" as "U O M". A split figure is not a cosmetic problem — it is a
// wrong number on a price list — so nothing short may ever be broken.
func TestFiguresAndHeaderWordsAreNeverSplit(t *testing.T) {
	fit := widths(pricingHeaders, pricingRows)

	for i, h := range pricingHeaders {
		for _, word := range strings.Fields(h) {
			if lines := wrapLines(word, fit[i], 7.5, true); len(lines) > 1 {
				t.Errorf("header word %q (column %d) was split into %q", word, i, lines)
			}
		}
	}
	for _, r := range pricingRows {
		for i, v := range r {
			if len([]rune(v)) > atomicMaxRunes {
				continue // codes and long names are allowed to wrap
			}
			if lines := wrapLines(v, fit[i], 7.5, false); len(lines) > 1 {
				t.Errorf("value %q in column %d (%s) was split into %q",
					v, i, pricingHeaders[i], lines)
			}
		}
	}
}
