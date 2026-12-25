// Package bulk provides the shared XLSX reading and row-error reporting used
// by the master-data bulk uploads (FR-ITM-13, FR-VND-02): fixed template
// headers, row-level validation, and an error report naming each rejected
// row — never partial garbage rows.
package bulk

import (
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/xuri/excelize/v2"
)

type RowError struct {
	Row    int    `json:"row"`
	Reason string `json:"reason"`
}

type Report struct {
	Created  int        `json:"created"`
	Rejected []RowError `json:"rejected"`
}

// Rows reads the first worksheet and maps each data row by lower-cased header
// title. Returns the 1-based row number with each record.
type Row struct {
	Number int
	Cells  map[string]string
}

func Rows(r io.Reader, requiredHeaders []string) ([]Row, error) {
	f, err := excelize.OpenReader(r)
	if err != nil {
		return nil, fmt.Errorf("the file is not a readable XLSX workbook")
	}
	defer f.Close()

	sheets := f.GetSheetList()
	if len(sheets) == 0 {
		return nil, fmt.Errorf("the workbook has no sheets")
	}
	raw, err := f.GetRows(sheets[0])
	if err != nil || len(raw) == 0 {
		return nil, fmt.Errorf("the first worksheet is empty")
	}

	headerIndex := map[string]int{}
	for i, h := range raw[0] {
		headerIndex[strings.ToLower(strings.TrimSpace(h))] = i
	}
	var missing []string
	for _, h := range requiredHeaders {
		if _, ok := headerIndex[strings.ToLower(h)]; !ok {
			missing = append(missing, h)
		}
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("missing columns: %s", strings.Join(missing, ", "))
	}

	var rows []Row
	for i := 1; i < len(raw); i++ {
		cells := map[string]string{}
		empty := true
		for header, idx := range headerIndex {
			v := ""
			if idx < len(raw[i]) {
				v = strings.TrimSpace(raw[i][idx])
			}
			cells[header] = v
			if v != "" {
				empty = false
			}
		}
		if empty {
			continue
		}
		rows = append(rows, Row{Number: i + 1, Cells: cells})
	}
	return rows, nil
}

// File extracts the uploaded file from a multipart request (field "file").
func File(r *http.Request) (io.Reader, error) {
	if err := r.ParseMultipartForm(16 << 20); err != nil {
		return nil, fmt.Errorf("expected a multipart upload with a file field")
	}
	f, _, err := r.FormFile("file")
	if err != nil {
		return nil, fmt.Errorf("file field is missing")
	}
	return f, nil
}
