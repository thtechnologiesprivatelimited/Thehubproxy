package adapters_test

import (
	"bytes"
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"

	"github.com/netsphere/fnv-platform/backend/internal/platform/adapters"
)

// blinkitConfig is the provisional fixture layout used until the client's
// sample files lock the real one (Q-05). Locking = changing this config.
func blinkitConfig() adapters.FormatConfig {
	return adapters.FormatConfig{
		Version:   1,
		HeaderRow: 1,
		Columns: map[string]string{
			adapters.FieldStoreCode:   "Store Code",
			adapters.FieldChannelCode: "Item Code",
			adapters.FieldItemName:    "Item Name",
			adapters.FieldQty:         "Qty",
			adapters.FieldUOM:         "UOM",
		},
		MandatoryFields: []string{adapters.FieldStoreCode, adapters.FieldChannelCode, adapters.FieldQty},
	}
}

func buildXLSX(t *testing.T, rows [][]any) *bytes.Reader {
	t.Helper()
	f := excelize.NewFile()
	sheet := f.GetSheetName(0)
	for i, row := range rows {
		for j, v := range row {
			cell, _ := excelize.CoordinatesToCellName(j+1, i+1)
			if err := f.SetCellValue(sheet, cell, v); err != nil {
				t.Fatal(err)
			}
		}
	}
	var buf bytes.Buffer
	if err := f.Write(&buf); err != nil {
		t.Fatal(err)
	}
	return bytes.NewReader(buf.Bytes())
}

func TestGenericXLSXHappyPath(t *testing.T) {
	a, err := adapters.Import(adapters.KeyGenericXLSX)
	if err != nil {
		t.Fatal(err)
	}
	file := buildXLSX(t, [][]any{
		{"Store Code", "Item Code", "Item Name", "Qty", "UOM"},
		{"JBP-01", "BLK-1001", "Apple", 25, "kg"},
		{"JBP-02", "BLK-1002", "Beans", 12.5, "kg"},
		{"", "", "", "", ""}, // blank row is skipped, not rejected
		{"JBP-01", "BLK-1003", "Okra", 8, "kg"},
	})

	rows, report, err := a.Parse(file, blinkitConfig())
	if err != nil {
		t.Fatal(err)
	}
	if report.RowsRead != 3 || report.RowsParsed != 3 || len(report.RejectedRows) != 0 {
		t.Fatalf("report = %+v", report)
	}
	if rows[0].StoreCode != "JBP-01" || rows[0].ChannelCode != "BLK-1001" || rows[0].Qty != "25" {
		t.Fatalf("row 0 = %+v", rows[0])
	}
	if rows[1].Qty != "12.5" {
		t.Fatalf("decimal qty lost: %+v", rows[1])
	}
}

func TestGenericXLSXColumnOrderIndependent(t *testing.T) {
	// The marketplace reshuffling columns must not break parsing: mapping is
	// by header title, not position.
	a, _ := adapters.Import(adapters.KeyGenericXLSX)
	file := buildXLSX(t, [][]any{
		{"Qty", "Item Name", "Store Code", "Item Code"},
		{40, "Tomato", "JBP-03", "BLK-2001"},
	})
	rows, report, err := a.Parse(file, blinkitConfig())
	if err != nil {
		t.Fatal(err)
	}
	if report.RowsParsed != 1 || rows[0].ChannelCode != "BLK-2001" || rows[0].Qty != "40" {
		t.Fatalf("rows = %+v report = %+v", rows, report)
	}
}

func TestGenericXLSXMissingMandatoryColumn(t *testing.T) {
	// FR-IND-11: structural failure names the missing column.
	a, _ := adapters.Import(adapters.KeyGenericXLSX)
	file := buildXLSX(t, [][]any{
		{"Store Code", "Item Name", "UOM"}, // no Item Code, no Qty
		{"JBP-01", "Apple", "kg"},
	})
	_, _, err := a.Parse(file, blinkitConfig())
	var se adapters.StructuralError
	if !errorsAs(err, &se) {
		t.Fatalf("want StructuralError, got %v", err)
	}
	if !strings.Contains(se.Reason, "Item Code") || !strings.Contains(se.Reason, "Qty") {
		t.Fatalf("error must name missing columns: %q", se.Reason)
	}
}

func TestGenericXLSXRejectsRowsWithEmptyMandatoryCells(t *testing.T) {
	a, _ := adapters.Import(adapters.KeyGenericXLSX)
	file := buildXLSX(t, [][]any{
		{"Store Code", "Item Code", "Item Name", "Qty", "UOM"},
		{"JBP-01", "BLK-1001", "Apple", 25, "kg"},
		{"JBP-01", "", "Mystery", 5, "kg"}, // empty channel code -> rejected row
	})
	rows, report, err := a.Parse(file, blinkitConfig())
	if err != nil {
		t.Fatal(err)
	}
	if report.RowsParsed != 1 || len(report.RejectedRows) != 1 || len(rows) != 1 {
		t.Fatalf("report = %+v", report)
	}
	if report.RejectedRows[0].RowNumber != 3 {
		t.Fatalf("rejected row number = %d, want 3", report.RejectedRows[0].RowNumber)
	}
}

func TestGenericXLSXRejectsNonXLSX(t *testing.T) {
	// A PDF renamed to .xlsx (test plan seed data) must fail structurally.
	a, _ := adapters.Import(adapters.KeyGenericXLSX)
	_, _, err := a.Parse(strings.NewReader("%PDF-1.7 not a workbook"), blinkitConfig())
	var se adapters.StructuralError
	if !errorsAs(err, &se) {
		t.Fatalf("want StructuralError, got %v", err)
	}
}

func errorsAs(err error, target any) bool {
	if err == nil {
		return false
	}
	switch tgt := target.(type) {
	case *adapters.StructuralError:
		se, ok := err.(adapters.StructuralError)
		if ok {
			*tgt = se
		}
		return ok
	}
	return false
}
