package adapters

import (
	"fmt"
	"io"
	"strconv"
	"strings"

	"github.com/xuri/excelize/v2"
)

// GenericXLSX is the workhorse adapter: header-driven column mapping over the
// configured sheet. Blinkit, Flipkart, Zepto, and Instamart all run through
// it with different FormatConfigs; a truly bespoke format would get its own
// adapter key that still delegates here where possible.
//
// It reads both sheet shapes, selected by FormatConfig.Layout: the long form
// (one row per store+item) and the matrix form the marketplaces actually send
// (one row per item, one column per store). Both produce the same ParsedRow
// stream, so nothing downstream of the adapter knows which shape arrived.
type GenericXLSX struct{}

const KeyGenericXLSX = "generic_xlsx"

func init() { RegisterImport(KeyGenericXLSX, GenericXLSX{}) }

// openSheet resolves the configured worksheet and header row. Parse and
// Describe share it so a dry-run can never disagree with the real import.
func openSheet(r io.Reader, cfg FormatConfig) (rows [][]string, sheet string, sheets []string, headerIdx int, err error) {
	f, err := excelize.OpenReader(r)
	if err != nil {
		return nil, "", nil, 0, StructuralError{Reason: "the file is not a readable XLSX workbook"}
	}
	defer f.Close()

	sheets = f.GetSheetList()
	sheet = cfg.SheetName
	if sheet == "" && len(sheets) > 0 {
		sheet = sheets[0]
	}
	rows, err = f.GetRows(sheet)
	if err != nil || len(rows) == 0 {
		return nil, sheet, sheets, 0, StructuralError{Reason: fmt.Sprintf("worksheet %q is missing or empty", sheet)}
	}

	headerIdx = cfg.HeaderRow
	if headerIdx < 1 {
		headerIdx = 1
	}
	if headerIdx > len(rows) {
		return nil, sheet, sheets, 0, StructuralError{Reason: fmt.Sprintf("header row %d is beyond the end of the sheet", headerIdx)}
	}
	return rows, sheet, sheets, headerIdx, nil
}

// resolveColumns maps each configured field to a 0-based column index, by
// case-insensitive match on the trimmed header text. Fields whose header is
// absent from the sheet are simply missing from the result.
func resolveColumns(header []string, cfg FormatConfig) map[string]int {
	colIndex := map[string]int{}
	for field, title := range cfg.Columns {
		for i, cell := range header {
			if strings.EqualFold(strings.TrimSpace(cell), strings.TrimSpace(title)) {
				colIndex[field] = i
				break
			}
		}
	}
	return colIndex
}

// effectiveMandatory drops the fields a matrix sheet supplies from the grid
// rather than from a column, so leaving them in a hand-written config is
// harmless instead of a spurious structural rejection.
func effectiveMandatory(cfg FormatConfig) []string {
	if cfg.Layout != LayoutMatrix {
		return cfg.MandatoryFields
	}
	var out []string
	for _, f := range cfg.MandatoryFields {
		if f != FieldStoreCode && f != FieldQty {
			out = append(out, f)
		}
	}
	return out
}

func (GenericXLSX) Parse(r io.Reader, cfg FormatConfig) ([]ParsedRow, ImportReport, error) {
	rows, _, _, headerIdx, err := openSheet(r, cfg)
	if err != nil {
		return nil, ImportReport{}, err
	}
	colIndex := resolveColumns(rows[headerIdx-1], cfg)

	// In a matrix sheet the store and the quantity come from the grid itself,
	// so they are never expected as columns.
	matrix := cfg.Layout == LayoutMatrix
	mandatory := effectiveMandatory(cfg)

	// Missing mandatory columns fail structurally, naming each one (FR-IND-11).
	var missing []string
	for _, field := range mandatory {
		if _, ok := colIndex[field]; !ok {
			missing = append(missing, fmt.Sprintf("%s (expected header %q)", field, cfg.Columns[field]))
		}
	}
	if len(missing) > 0 {
		return nil, ImportReport{}, StructuralError{
			Reason: "missing mandatory columns: " + strings.Join(missing, ", "),
		}
	}

	cell := func(row []string, field string) string {
		idx, ok := colIndex[field]
		if !ok || idx >= len(row) {
			return ""
		}
		return strings.TrimSpace(row[idx])
	}

	if matrix {
		return parseMatrix(rows, headerIdx, cfg, colIndex, mandatory, cell)
	}

	var parsed []ParsedRow
	report := ImportReport{}
	for i := headerIdx; i < len(rows); i++ {
		row := rows[i]
		rowNo := i + 1
		if isBlank(row) {
			continue
		}
		report.RowsRead++

		p := ParsedRow{
			RowNumber:   rowNo,
			StoreCode:   cell(row, FieldStoreCode),
			ChannelCode: cell(row, FieldChannelCode),
			ItemName:    cell(row, FieldItemName),
			Qty:         cell(row, FieldQty),
			UOM:         cell(row, FieldUOM),
			Rate:        cell(row, FieldRate),
		}

		var reject []string
		for _, field := range cfg.MandatoryFields {
			if cell(row, field) == "" {
				reject = append(reject, field+" is empty")
			}
		}
		if len(reject) > 0 {
			report.RejectedRows = append(report.RejectedRows, RowError{
				RowNumber: rowNo,
				Reason:    strings.Join(reject, "; "),
			})
			continue
		}
		parsed = append(parsed, p)
		report.RowsParsed++
	}
	return parsed, report, nil
}

type storeCol struct {
	idx  int
	code string
}

// matrixStoreColumns picks the store columns out of a header row: everything
// that is neither claimed by a mapped field nor listed in IgnoreColumns. The
// header text becomes the store code, which is why a forgotten totals column
// would otherwise be imported as a store.
func matrixStoreColumns(header []string, colIndex map[string]int, cfg FormatConfig) []storeCol {
	claimed := map[int]bool{}
	for _, idx := range colIndex {
		claimed[idx] = true
	}
	ignored := map[string]bool{}
	for _, name := range cfg.IgnoreColumns {
		ignored[strings.ToLower(strings.TrimSpace(name))] = true
	}

	var stores []storeCol
	for i, raw := range header {
		name := strings.TrimSpace(raw)
		if claimed[i] || name == "" || ignored[strings.ToLower(name)] {
			continue
		}
		stores = append(stores, storeCol{idx: i, code: name})
	}
	return stores
}

// parseMatrix flattens a wide sheet — one row per item, one column per store —
// into the long ParsedRow shape the import layer already understands, emitting
// one row per (item, store) pair that carries a quantity.
func parseMatrix(
	rows [][]string,
	headerIdx int,
	cfg FormatConfig,
	colIndex map[string]int,
	mandatory []string,
	cell func([]string, string) string,
) ([]ParsedRow, ImportReport, error) {
	stores := matrixStoreColumns(rows[headerIdx-1], colIndex, cfg)
	if len(stores) == 0 {
		return nil, ImportReport{}, StructuralError{
			Reason: "no store columns found: every header is either a mapped field or listed in ignore_columns",
		}
	}

	var parsed []ParsedRow
	report := ImportReport{}
	for i := headerIdx; i < len(rows); i++ {
		row := rows[i]
		rowNo := i + 1
		if isBlank(row) {
			continue
		}
		base := ParsedRow{
			RowNumber:   rowNo,
			ChannelCode: cell(row, FieldChannelCode),
			ItemName:    cell(row, FieldItemName),
			UOM:         cell(row, FieldUOM),
			Rate:        cell(row, FieldRate),
		}

		// A trailing grand-total row carries figures under every store column
		// but no item identity whatsoever. Letting it through would invent a
		// phantom order the size of the whole sheet, and rejecting it once per
		// store column is pure noise, so it is skipped. A row that has *some*
		// identity but is missing its code is genuinely broken and still falls
		// through to the rejection below.
		if base.ChannelCode == "" && base.ItemName == "" && base.UOM == "" && base.Rate == "" {
			continue
		}

		for _, sc := range stores {
			qty := ""
			if sc.idx < len(row) {
				qty = strings.TrimSpace(row[sc.idx])
			}
			// An empty or zero cell means this store simply did not order the
			// item. In a matrix sheet most cells are zero, so these are skipped
			// silently — counting them as rejections would bury the real ones.
			if qty == "" || isZeroQty(qty) {
				continue
			}
			report.RowsRead++

			p := base
			p.StoreCode = sc.code
			p.Qty = qty

			var reject []string
			for _, field := range mandatory {
				if cell(row, field) == "" {
					reject = append(reject, field+" is empty")
				}
			}
			if len(reject) > 0 {
				report.RejectedRows = append(report.RejectedRows, RowError{
					RowNumber: rowNo,
					Reason:    strings.Join(reject, "; "),
				})
				continue
			}
			parsed = append(parsed, p)
			report.RowsParsed++
		}
	}
	return parsed, report, nil
}

// isZeroQty reports whether a cell means "nothing ordered". Marketplaces write
// this as 0, 0.0 or a dash. A non-numeric cell is NOT zero — it is a real
// value that should reach the import layer and be rejected there with a
// message naming the row.
func isZeroQty(s string) bool {
	if s == "-" {
		return true
	}
	f, err := strconv.ParseFloat(s, 64)
	return err == nil && f == 0
}

func isBlank(row []string) bool {
	for _, c := range row {
		if strings.TrimSpace(c) != "" {
			return false
		}
	}
	return true
}
