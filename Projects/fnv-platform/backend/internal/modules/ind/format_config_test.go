package ind_test

import (
	"encoding/json"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/modules/ind"
	"github.com/netsphere/fnv-platform/backend/internal/platform/adapters"
)

// A stored config must REPLACE the defaults, not merge into them. This is the
// subtle one: encoding/json unmarshals into an existing non-nil map by keeping
// the entries already there, so decoding a config onto DefaultFormatConfig()
// made it impossible for a channel to drop a default column mapping.
//
// In production that meant a matrix config which deliberately left UOM
// unmapped still inherited the default uom -> "UOM", stamping every imported
// row with the file's pack-size text ("3 pieces", "250 g"). Those are not
// units any item master knows, so every row would fail UOM conversion the
// moment an operator resolved it out of quarantine.
func TestStoredFormatConfigReplacesDefaults(t *testing.T) {
	raw := []byte(`{
		"header_row": 1,
		"layout": "matrix",
		"columns": {
			"channel_code": "Item Code",
			"item_name": "Product Description",
			"rate": "Rate"
		},
		"mandatory_fields": ["channel_code"],
		"ignore_columns": ["UOM", "Total"]
	}`)

	cfg, ok := ind.ParseFormatConfig(raw)
	if !ok {
		t.Fatal("config should parse")
	}

	// Present in DefaultFormatConfig, absent from the stored config: these must
	// NOT survive, or the matrix import picks up columns it was told to ignore.
	for _, field := range []string{
		adapters.FieldUOM, adapters.FieldStoreCode, adapters.FieldQty,
	} {
		if got, leaked := cfg.Columns[field]; leaked {
			t.Errorf("default mapping %s -> %q leaked into the stored config", field, got)
		}
	}

	if cfg.Columns[adapters.FieldChannelCode] != "Item Code" {
		t.Errorf("channel_code mapping lost: %q", cfg.Columns[adapters.FieldChannelCode])
	}
	if cfg.Layout != adapters.LayoutMatrix {
		t.Errorf("layout lost: %q", cfg.Layout)
	}
	if len(cfg.IgnoreColumns) != 2 {
		t.Errorf("ignore_columns lost: %v", cfg.IgnoreColumns)
	}
}

// Guards the mechanism itself, so nobody reintroduces the merge by decoding
// onto a populated struct again.
func TestUnmarshalOntoDefaultsWouldMerge(t *testing.T) {
	cfg := ind.DefaultFormatConfig()
	if err := json.Unmarshal([]byte(`{"columns":{"channel_code":"FSN"}}`), &cfg); err != nil {
		t.Fatal(err)
	}
	if _, stillThere := cfg.Columns[adapters.FieldUOM]; !stillThere {
		t.Skip("encoding/json no longer merges maps; the replace-wholesale guard is moot")
	}
	// Merging is real — which is exactly why ParseFormatConfig must not do it.
	if got, _ := ind.ParseFormatConfig([]byte(`{"columns":{"channel_code":"FSN"}}`)); got.Columns[adapters.FieldUOM] != "" {
		t.Error("ParseFormatConfig merged instead of replacing")
	}
}

// A malformed stored config must not silently become an empty mapping that
// rejects every row; the caller keeps the defaults instead.
func TestMalformedFormatConfigRejected(t *testing.T) {
	if _, ok := ind.ParseFormatConfig([]byte(`{"columns": "not an object"}`)); ok {
		t.Fatal("malformed config should not parse")
	}
}
