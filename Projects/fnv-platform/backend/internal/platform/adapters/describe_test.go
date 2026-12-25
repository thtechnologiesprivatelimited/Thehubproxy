package adapters_test

import (
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/adapters"
)

func TestDescribeReportsMappingAndStores(t *testing.T) {
	file := buildXLSX(t, [][]any{
		{"Item Code", "Product Description", "UOM", "Rate", "Gupteshwer", "Adhartal", "Total"},
		{"10007246", "Avocado Hass", "1 piece", 87, 11, 2, 13},
	})
	p, err := adapters.DescribeXLSX(file, blinkitMatrixConfig())
	if err != nil {
		t.Fatal(err)
	}
	if p.Mapped[adapters.FieldChannelCode] != "Item Code" {
		t.Errorf("channel_code should resolve to the Item Code column: %+v", p.Mapped)
	}
	if len(p.Unresolved) != 0 {
		t.Errorf("nothing should be unresolved: %v", p.Unresolved)
	}
	want := map[string]bool{"Gupteshwer": true, "Adhartal": true}
	if len(p.StoreColumns) != 2 {
		t.Fatalf("want 2 store columns, got %v", p.StoreColumns)
	}
	for _, s := range p.StoreColumns {
		if !want[s] {
			t.Errorf("%q should not be a store column", s)
		}
	}
	if p.Layout != adapters.LayoutMatrix {
		t.Errorf("layout not reported: %q", p.Layout)
	}
}

// The whole reason this endpoint exists: Flipkart's header really is "UMO",
// so a config that says "UOM" silently maps nothing. The preview has to name
// the field that failed to resolve instead of leaving the operator to guess.
func TestDescribeNamesUnresolvedColumns(t *testing.T) {
	file := buildXLSX(t, [][]any{
		{"FSN", "Title", "UMO", "Gupteshwer"},
		{"FRT123", "Apple", "2 Units", 4},
	})
	cfg := adapters.FormatConfig{
		HeaderRow: 1,
		Layout:    adapters.LayoutMatrix,
		Columns: map[string]string{
			adapters.FieldChannelCode: "FSN",
			adapters.FieldUOM:         "UOM", // typo: the sheet says UMO
		},
		MandatoryFields: []string{adapters.FieldChannelCode},
	}
	p, err := adapters.DescribeXLSX(file, cfg)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Unresolved) != 1 || p.Unresolved[0] != adapters.FieldUOM {
		t.Fatalf("want uom reported unresolved, got %v", p.Unresolved)
	}
	// An unresolved field is not claimed, so its column falls through to the
	// stores — exactly the trap the operator needs to see.
	found := false
	for _, s := range p.StoreColumns {
		if s == "UMO" {
			found = true
		}
	}
	if !found {
		t.Errorf("the unmapped UMO column should show up as a would-be store: %v", p.StoreColumns)
	}
}

func TestDescribeSurfacesStructuralProblems(t *testing.T) {
	file := buildXLSX(t, [][]any{
		{"Item Code", "Gupteshwer"},
		{"10007246", 4},
	})
	cfg := blinkitMatrixConfig()
	cfg.HeaderRow = 99
	if _, err := adapters.DescribeXLSX(file, cfg); err == nil {
		t.Fatal("a header row past the end of the sheet should be reported")
	}
}

// Long-layout channels get a description too; they simply have no store
// columns, because the store arrives as a value rather than a header.
func TestDescribeLongLayoutHasNoStoreColumns(t *testing.T) {
	file := buildXLSX(t, [][]any{
		{"Store Code", "Item Code", "Item Name", "Qty", "UOM"},
		{"JBP-01", "BLK-1001", "Apple", 25, "kg"},
	})
	p, err := adapters.DescribeXLSX(file, blinkitConfig())
	if err != nil {
		t.Fatal(err)
	}
	if len(p.StoreColumns) != 0 {
		t.Errorf("long layout should report no store columns: %v", p.StoreColumns)
	}
	if p.Layout != adapters.LayoutLong {
		t.Errorf("an unset layout should be reported as long, got %q", p.Layout)
	}
}
