// Package export turns a table of strings into a spreadsheet or a PDF.
//
// The XLSX half existed already — as three identical copies, in vnd, anl and
// rtv. This codebase has been bitten before by a rule living in several places
// and drifting apart (see platform/uom), so the fourth caller got a shared home
// instead of a fourth copy.
package export

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/johnfercher/maroto/v2"
	"github.com/johnfercher/maroto/v2/pkg/components/text"
	"github.com/johnfercher/maroto/v2/pkg/config"
	"github.com/johnfercher/maroto/v2/pkg/consts/align"
	"github.com/johnfercher/maroto/v2/pkg/consts/fontstyle"
	"github.com/johnfercher/maroto/v2/pkg/consts/orientation"
	"github.com/johnfercher/maroto/v2/pkg/core"
	"github.com/johnfercher/maroto/v2/pkg/props"
	"github.com/xuri/excelize/v2"
)

// Format is what the caller asked for. Empty means JSON — the default.
type Format string

const (
	None Format = ""
	XLSX Format = "xlsx"
	PDF  Format = "pdf"
)

// Wanted reads ?export=. Anything unrecognised is None, so a typo returns the
// normal JSON rather than an error nobody expected.
func Wanted(r *http.Request) Format {
	switch r.URL.Query().Get("export") {
	case "xlsx":
		return XLSX
	case "pdf":
		return PDF
	default:
		return None
	}
}

// WriteXLSX streams a single-sheet workbook. Cells are the exact strings the
// JSON reports, so a spreadsheet and the screen can never disagree about a
// rounding.
func WriteXLSX(w http.ResponseWriter, report, label string, headers []string, rows [][]string) {
	f := excelize.NewFile()
	defer f.Close()
	sheet := f.GetSheetName(0)
	for i, h := range headers {
		cell, _ := excelize.CoordinatesToCellName(i+1, 1)
		_ = f.SetCellValue(sheet, cell, h)
	}
	for rowIdx, row := range rows {
		for colIdx, v := range row {
			cell, _ := excelize.CoordinatesToCellName(colIdx+1, rowIdx+2)
			_ = f.SetCellValue(sheet, cell, v)
		}
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", `attachment; filename="`+report+`-`+label+`.xlsx"`)
	w.WriteHeader(http.StatusOK)
	_ = f.Write(w)
}

// WritePDF streams the same table as a landscape PDF.
//
// Landscape deliberately: these are wide cost tables, and portrait would either
// clip the right-hand columns or shrink the type past reading size on paper —
// which is where a printed price list is actually used.
//
// Columns are measured rather than divided equally. See layout.go for why: an
// equal split is what made the pricing PDF unreadable, because maroto neither
// breaks an over-long word nor grows a row to fit the lines it wrapped.
func WritePDF(w http.ResponseWriter, report, label string, headers []string, rows [][]string) {
	const (
		fontSize = 7.5
		// A wider grid than the default 12 is the whole point: with twelve
		// columns on a twelve-unit grid every column is locked to one unit and
		// no proportional layout is possible.
		grid = 48
		// Page and margins, in mm. A4 landscape is 297 wide.
		pageWidth = 297.0
		margin    = 8.0
		// Breathing room inside a cell, so adjacent columns do not read as one.
		cellPad = 2.0
	)
	usable := pageWidth - 2*margin
	lineHeight := fontSize * ptToMM

	// How much text does each column actually carry?
	natural := make([]float64, len(headers))
	for i, h := range headers {
		natural[i] = textWidth(h, fontSize, true) + cellPad
	}
	for _, r := range rows {
		for i, v := range r {
			if i >= len(natural) {
				break
			}
			if wdt := textWidth(v, fontSize, false) + cellPad; wdt > natural[i] {
				natural[i] = wdt
			}
		}
	}

	// What each column must not break: header words and figures.
	atomic := make([]float64, len(headers))
	for i, h := range headers {
		vals := make([]string, 0, len(rows))
		for _, r := range rows {
			if i < len(r) {
				vals = append(vals, r[i])
			}
		}
		atomic[i] = atomicWidth(h, vals, fontSize) + cellPad
	}

	sp := spans(natural, atomic, grid, usable)
	// The width each column really gets, less padding, is what text must fit
	// into. The extra half-millimetre absorbs the difference between these
	// metrics and gofpdf's own rounding, so a token can never land just over.
	fit := make([]float64, len(sp))
	for i, s := range sp {
		fit[i] = float64(s)/float64(grid)*usable - cellPad - 0.5
	}

	cfg := config.NewBuilder().
		WithOrientation(orientation.Horizontal).
		WithMaxGridSize(grid).
		WithLeftMargin(margin).WithRightMargin(margin).WithTopMargin(margin).
		Build()
	m := maroto.New(cfg)

	m.AddRow(9, text.NewCol(grid, report, props.Text{
		Size: 13, Style: fontstyle.Bold, Align: align.Left,
	}))
	m.AddRow(6, text.NewCol(grid, label+"  ·  generated "+time.Now().Format("2006-01-02 15:04"),
		props.Text{Size: 8, Color: &props.Color{Red: 110, Green: 110, Blue: 110}}))
	m.AddRow(3)

	addRow(m, headers, sp, fit, lineHeight, props.Text{Size: fontSize, Style: fontstyle.Bold})
	for _, r := range rows {
		addRow(m, r, sp, fit, lineHeight, props.Text{Size: fontSize})
	}

	doc, err := m.Generate()
	if err != nil {
		http.Error(w, "could not build the PDF", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Content-Disposition", `attachment; filename="`+report+`-`+label+`.pdf"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(doc.GetBytes())
}

// addRow lays out one line of the table, sized to the tallest cell in it.
//
// Each value is pre-wrapped to its own column and the pieces rejoined with
// spaces. maroto breaks on spaces, so handing it tokens that already fit means
// it wraps where this code intended and cannot overflow sideways; setting the
// row height from the resulting line count stops it overflowing downwards.
func addRow(m core.Maroto, values []string, sp []int, fit []float64, lineHeight float64, p props.Text) {
	cells := make([]cell, 0, len(values))
	maxLines := 1
	for i, v := range values {
		if i >= len(sp) {
			break
		}
		lines := wrapLines(v, fit[i], p.Size, p.Style == fontstyle.Bold)
		if len(lines) > maxLines {
			maxLines = len(lines)
		}
		cells = append(cells, cell{strings.Join(lines, " "), sp[i]})
	}
	m.AddRow(float64(maxLines)*lineHeight+2.2, cols(cells, p)...)
}

type cell struct {
	value string
	span  int
}

func cols(cs []cell, p props.Text) []core.Col {
	out := make([]core.Col, 0, len(cs))
	for _, c := range cs {
		out = append(out, text.NewCol(c.span, c.value, p))
	}
	return out
}

// Label makes a filename-safe suffix from a description.
func Label(parts ...string) string {
	out := ""
	for _, p := range parts {
		if p == "" {
			continue
		}
		if out != "" {
			out += "-"
		}
		out += p
	}
	if out == "" {
		out = fmt.Sprintf("%d", time.Now().Unix())
	}
	return out
}
