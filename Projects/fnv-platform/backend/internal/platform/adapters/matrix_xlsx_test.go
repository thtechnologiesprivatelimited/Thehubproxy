package adapters_test

import (
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/adapters"
)

// blinkitMatrixConfig mirrors the real Blinkit indent ("NIlgiri d.xlsx"): item
// metadata on the left, one column per store, a Total column to ignore. The
// UOM column is deliberately unmapped — in these files it is a pack-size
// description ("1 piece (150-200 g)"), not a unit the item master knows, so
// mapping it would make every row fail UOM conversion.
func blinkitMatrixConfig() adapters.FormatConfig {
	return adapters.FormatConfig{
		Version:   1,
		HeaderRow: 1,
		Layout:    adapters.LayoutMatrix,
		Columns: map[string]string{
			adapters.FieldChannelCode: "Item Code",
			adapters.FieldItemName:    "Product Description",
			adapters.FieldRate:        "Rate",
		},
		MandatoryFields: []string{adapters.FieldChannelCode},
		IgnoreColumns:   []string{"UOM", "Total"},
	}
}

func TestMatrixXLSXFlattensStoreColumns(t *testing.T) {
	a, err := adapters.Import(adapters.KeyGenericXLSX)
	if err != nil {
		t.Fatal(err)
	}
	file := buildXLSX(t, [][]any{
		{"Item Code", "Product Description", "UOM", "Rate", "Gupteshwer", "Adhartal", "Civil", "Total"},
		{"10007246", "Avocado Hass", "1 piece", 87, 11, 0, 14, 25},
		{"10002219", "Banana 3 pcs", "3 pieces", 25, 53, 23, 0, 76},
		{"", "", "", "", "", "", "", ""}, // blank row is skipped
	})
	rows, report, err := a.Parse(file, blinkitMatrixConfig())
	if err != nil {
		t.Fatal(err)
	}

	// 4 non-zero cells across the two items; the zeros and the Total column
	// must not become rows.
	if len(rows) != 4 {
		t.Fatalf("want 4 flattened rows, got %d: %+v", len(rows), rows)
	}
	if report.RowsRead != 4 || report.RowsParsed != 4 || len(report.RejectedRows) != 0 {
		t.Fatalf("unexpected report: %+v", report)
	}

	got := map[string]string{} // "store/code" -> qty
	for _, r := range rows {
		got[r.StoreCode+"/"+r.ChannelCode] = r.Qty
	}
	for key, want := range map[string]string{
		"Gupteshwer/10007246": "11",
		"Civil/10007246":      "14",
		"Gupteshwer/10002219": "53",
		"Adhartal/10002219":   "23",
	} {
		if got[key] != want {
			t.Errorf("%s: want qty %s, got %q", key, want, got[key])
		}
	}
	if _, ok := got["Total/10007246"]; ok {
		t.Error("the Total column was treated as a store")
	}

	// Item metadata must ride along on every flattened row.
	for _, r := range rows {
		if r.ItemName == "" {
			t.Errorf("row %d lost its item name", r.RowNumber)
		}
		if r.UOM != "" {
			t.Errorf("row %d picked up an unmapped UOM %q", r.RowNumber, r.UOM)
		}
	}
}

// The Flipkart PO uses different headers for the same concepts and carries
// several extra metadata columns; only configuration should differ.
func TestMatrixXLSXFlipkartHeaders(t *testing.T) {
	a, _ := adapters.Import(adapters.KeyGenericXLSX)
	cfg := adapters.FormatConfig{
		HeaderRow: 1,
		Layout:    adapters.LayoutMatrix,
		Columns: map[string]string{
			adapters.FieldChannelCode: "FSN",
			adapters.FieldItemName:    "Title",
		},
		MandatoryFields: []string{adapters.FieldChannelCode},
		IgnoreColumns: []string{
			"CATEGORY", "UMO", "MRP", "T100/T500 FSN", "Ean code",
			"Shelf life (Days)", "Temperature Zone", "Total Result",
		},
	}
	file := buildXLSX(t, [][]any{
		{"FSN", "Title", "CATEGORY", "UMO", "MRP", "T100/T500 FSN", "Ean code",
			"Shelf life (Days)", "Temperature Zone", "Jab_103_6_Sarvodya Nagar",
			"Rmp_102_1_Bharhut Nagar", "Total Result"},
		{"FRTFECZ85B8HYX5U", "Apple Red Delicious", "Fruits", "2 Units", 248,
			"Top 101-500", "8904293704503", 0, "Chiller 1-4 C", 1, 1, 2},
	})
	rows, report, err := a.Parse(file, cfg)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 {
		t.Fatalf("want 2 rows (one per ordering store), got %d: %+v", len(rows), rows)
	}
	if report.RowsParsed != 2 {
		t.Fatalf("unexpected report: %+v", report)
	}
	for _, r := range rows {
		if r.StoreCode != "Jab_103_6_Sarvodya Nagar" && r.StoreCode != "Rmp_102_1_Bharhut Nagar" {
			t.Errorf("metadata column leaked in as a store: %q", r.StoreCode)
		}
		if r.ChannelCode != "FRTFECZ85B8HYX5U" {
			t.Errorf("wrong channel code %q", r.ChannelCode)
		}
	}
}

// A matrix config must not be asked for store_code/qty columns: they come from
// the grid. Leaving them in mandatory_fields is easy to do by hand, and it
// must not turn into a spurious structural rejection.
func TestMatrixXLSXIgnoresGridFieldsInMandatory(t *testing.T) {
	a, _ := adapters.Import(adapters.KeyGenericXLSX)
	cfg := blinkitMatrixConfig()
	cfg.MandatoryFields = []string{
		adapters.FieldStoreCode, adapters.FieldQty, adapters.FieldChannelCode,
	}
	file := buildXLSX(t, [][]any{
		{"Item Code", "Product Description", "UOM", "Rate", "Gupteshwer", "Total"},
		{"10007246", "Avocado Hass", "1 piece", 87, 11, 11},
	})
	rows, _, err := a.Parse(file, cfg)
	if err != nil {
		t.Fatalf("store_code/qty in mandatory_fields must not fail a matrix sheet: %v", err)
	}
	if len(rows) != 1 {
		t.Fatalf("want 1 row, got %d", len(rows))
	}
}

// A sheet whose every column is mapped or ignored has no stores at all; that
// is a structural problem worth naming rather than a silent empty import.
func TestMatrixXLSXNoStoreColumns(t *testing.T) {
	a, _ := adapters.Import(adapters.KeyGenericXLSX)
	cfg := blinkitMatrixConfig()
	file := buildXLSX(t, [][]any{
		{"Item Code", "Product Description", "UOM", "Rate", "Total"},
		{"10007246", "Avocado Hass", "1 piece", 87, 0},
	})
	if _, _, err := a.Parse(file, cfg); err == nil {
		t.Fatal("want a structural error when no store columns remain")
	}
}

// A row missing its item code cannot be matched to an item, so every store
// cell on that row is rejected with the row number the operator sees in Excel.
func TestMatrixXLSXRejectsRowMissingItemCode(t *testing.T) {
	a, _ := adapters.Import(adapters.KeyGenericXLSX)
	file := buildXLSX(t, [][]any{
		{"Item Code", "Product Description", "UOM", "Rate", "Gupteshwer", "Adhartal", "Total"},
		{"", "Mystery item", "1 piece", 87, 3, 4, 7},
	})
	rows, report, err := a.Parse(file, blinkitMatrixConfig())
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 0 {
		t.Fatalf("want no parsed rows, got %d", len(rows))
	}
	if len(report.RejectedRows) != 2 {
		t.Fatalf("want 2 rejections (one per ordering store), got %+v", report.RejectedRows)
	}
	if report.RejectedRows[0].RowNumber != 2 {
		t.Errorf("want the Excel row number 2, got %d", report.RejectedRows[0].RowNumber)
	}
}

// The real Flipkart PO ends with a grand-total row: no FSN, no title, but a
// column sum under every store. It must be skipped outright — accepting it
// would book a phantom order of 1,475 units.
func TestMatrixXLSXSkipsGrandTotalRow(t *testing.T) {
	a, _ := adapters.Import(adapters.KeyGenericXLSX)
	file := buildXLSX(t, [][]any{
		{"Item Code", "Product Description", "UOM", "Rate", "Gupteshwer", "Adhartal", "Total"},
		{"10007246", "Avocado Hass", "1 piece", 87, 11, 2, 13},
		{"", "", "", "", 472, 245, 717}, // grand total, no item identity
	})
	rows, report, err := a.Parse(file, blinkitMatrixConfig())
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 {
		t.Fatalf("want only the real item's 2 rows, got %d: %+v", len(rows), rows)
	}
	if len(report.RejectedRows) != 0 {
		t.Fatalf("the totals row should be skipped, not rejected: %+v", report.RejectedRows)
	}
	for _, r := range rows {
		if r.Qty == "472" || r.Qty == "245" {
			t.Fatalf("a grand-total figure became an order: %+v", r)
		}
	}
}

// Non-numeric quantities are real values, not "nothing ordered" — they must
// reach the import layer so it can reject them by row rather than vanish.
func TestMatrixXLSXKeepsNonNumericQty(t *testing.T) {
	a, _ := adapters.Import(adapters.KeyGenericXLSX)
	file := buildXLSX(t, [][]any{
		{"Item Code", "Product Description", "UOM", "Rate", "Gupteshwer", "Adhartal", "Total"},
		{"10007246", "Avocado Hass", "1 piece", 87, "n/a", "-", 0},
	})
	rows, _, err := a.Parse(file, blinkitMatrixConfig())
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("want the n/a cell kept and the dash skipped, got %d rows: %+v", len(rows), rows)
	}
	if rows[0].Qty != "n/a" || rows[0].StoreCode != "Gupteshwer" {
		t.Errorf("unexpected row %+v", rows[0])
	}
}

// The long layout must keep working untouched — existing channel configs have
// no Layout field at all, so the zero value has to mean "long".
func TestEmptyLayoutStaysLong(t *testing.T) {
	a, _ := adapters.Import(adapters.KeyGenericXLSX)
	cfg := blinkitConfig()
	if cfg.Layout != "" {
		t.Fatal("fixture should have no layout set")
	}
	file := buildXLSX(t, [][]any{
		{"Store Code", "Item Code", "Item Name", "Qty", "UOM"},
		{"JBP-01", "BLK-1001", "Apple", 25, "kg"},
	})
	rows, _, err := a.Parse(file, cfg)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].StoreCode != "JBP-01" || rows[0].Qty != "25" {
		t.Fatalf("long layout regressed: %+v", rows)
	}
}
