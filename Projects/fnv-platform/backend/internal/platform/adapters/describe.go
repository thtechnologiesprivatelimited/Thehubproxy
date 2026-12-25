package adapters

import (
	"io"
	"sort"
	"strings"
)

// Preview is what a FormatConfig would do to a specific sample sheet. It backs
// the "try it before you save it" step of channel onboarding: without it the
// only way to discover that a header was misspelled — Flipkart really does
// send "UMO" — was to run a real import and read the rejections.
type Preview struct {
	Sheets  []string `json:"sheets"`
	Sheet   string   `json:"sheet"`
	Headers []string `json:"headers"`
	// Mapped is field -> the header text actually found in the sheet.
	Mapped map[string]string `json:"mapped"`
	// Unresolved lists fields whose configured header is not in this sheet,
	// which is almost always a typo in the config.
	Unresolved []string `json:"unresolved"`
	// StoreColumns are the headers that would become stores (matrix only).
	StoreColumns []string `json:"storeColumns"`
	Ignored      []string `json:"ignored"`
	Layout       string   `json:"layout"`
}

// DescribeXLSX reports how cfg resolves against a sample workbook without
// importing anything. It deliberately shares openSheet/resolveColumns/
// matrixStoreColumns with Parse, so the preview cannot drift from the real
// import.
func DescribeXLSX(r io.Reader, cfg FormatConfig) (Preview, error) {
	rows, sheet, sheets, headerIdx, err := openSheet(r, cfg)
	p := Preview{Sheets: sheets, Sheet: sheet, Layout: cfg.Layout}
	if p.Layout == "" {
		p.Layout = LayoutLong
	}
	if err != nil {
		return p, err
	}

	header := rows[headerIdx-1]
	p.Headers = make([]string, 0, len(header))
	for _, h := range header {
		p.Headers = append(p.Headers, strings.TrimSpace(h))
	}

	colIndex := resolveColumns(header, cfg)
	p.Mapped = map[string]string{}
	for field, idx := range colIndex {
		p.Mapped[field] = strings.TrimSpace(header[idx])
	}
	for field := range cfg.Columns {
		if _, ok := colIndex[field]; !ok {
			p.Unresolved = append(p.Unresolved, field)
		}
	}
	sort.Strings(p.Unresolved)

	p.Ignored = append([]string{}, cfg.IgnoreColumns...)
	if cfg.Layout == LayoutMatrix {
		for _, sc := range matrixStoreColumns(header, colIndex, cfg) {
			p.StoreColumns = append(p.StoreColumns, sc.code)
		}
	}
	if p.StoreColumns == nil {
		p.StoreColumns = []string{}
	}
	if p.Unresolved == nil {
		p.Unresolved = []string{}
	}
	return p, nil
}
