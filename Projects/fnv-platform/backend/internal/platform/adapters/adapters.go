// Package adapters implements the pluggable channel import framework
// (FR-TEN-03, SRS Section 7). Parsers are registered per key; channels point
// at a key plus a versioned FormatConfig, so locking a marketplace's exact
// layout when sample files arrive (Q-05) is a configuration change, never a
// code change.
package adapters

import (
	"fmt"
	"io"
	"sort"
	"sync"
)

// Field names the system understands. A FormatConfig maps file columns to
// these.
const (
	FieldStoreCode   = "store_code"
	FieldChannelCode = "channel_code"
	FieldItemName    = "item_name"
	FieldQty         = "qty"
	FieldUOM         = "uom"
	FieldRate        = "rate"
)

// Layouts a sheet can take. The marketplaces send LayoutMatrix in practice;
// LayoutLong stays the default so existing channel configs keep their meaning.
const (
	// LayoutLong: one row per store+item, carrying store_code and qty columns.
	LayoutLong = "long"
	// LayoutMatrix: one row per item and one COLUMN per store, each cell
	// holding that store's ordered quantity. Blinkit and Flipkart both send
	// this shape, so store_code and qty come from the grid, not from columns.
	LayoutMatrix = "matrix"
)

// FormatConfig is the versioned per-channel mapping stored on the channel
// master (FR-CHN-05). Columns maps system field -> column header text as it
// appears in the file's header row (matched case-insensitively, trimmed).
type FormatConfig struct {
	Version   int    `json:"version"`
	SheetName string `json:"sheet_name,omitempty"` // empty = first sheet
	HeaderRow int    `json:"header_row"`           // 1-based; 0 means row 1
	// Layout selects the sheet shape; empty means LayoutLong.
	Layout          string            `json:"layout,omitempty"`
	Columns         map[string]string `json:"columns"`
	MandatoryFields []string          `json:"mandatory_fields"`
	// IgnoreColumns lists headers in a matrix sheet that are NOT stores —
	// totals, category, EAN, shelf life and so on. Everything in the header
	// row that is neither a mapped field nor ignored becomes a store column,
	// so forgetting a total column here would invent a "Total" store.
	IgnoreColumns []string `json:"ignore_columns,omitempty"`
}

// ParsedRow is one file row mapped to system fields, quantities and rates
// kept as raw strings for the import layer to validate into dec values.
type ParsedRow struct {
	RowNumber   int
	StoreCode   string
	ChannelCode string
	ItemName    string
	Qty         string
	UOM         string
	Rate        string
}

type RowError struct {
	RowNumber int
	Reason    string
}

// ImportReport feeds FR-IND-14 (rows read / parsed / rejected).
type ImportReport struct {
	RowsRead     int
	RowsParsed   int
	RejectedRows []RowError
}

// StructuralError means the file itself is unusable (wrong type, missing
// mandatory columns) — the import is rejected with a human-readable message
// naming what is missing (FR-IND-11).
type StructuralError struct {
	Reason string
}

func (e StructuralError) Error() string { return "import: " + e.Reason }

type ImportAdapter interface {
	Parse(r io.Reader, cfg FormatConfig) ([]ParsedRow, ImportReport, error)
}

var (
	mu       sync.RWMutex
	registry = map[string]ImportAdapter{}
)

func RegisterImport(key string, a ImportAdapter) {
	mu.Lock()
	defer mu.Unlock()
	if _, dup := registry[key]; dup {
		panic(fmt.Sprintf("adapters: duplicate import adapter %q", key))
	}
	registry[key] = a
}

func Import(key string) (ImportAdapter, error) {
	mu.RLock()
	defer mu.RUnlock()
	a, ok := registry[key]
	if !ok {
		return nil, fmt.Errorf("adapters: no import adapter registered for %q", key)
	}
	return a, nil
}

func Keys() []string {
	mu.RLock()
	defer mu.RUnlock()
	keys := make([]string, 0, len(registry))
	for k := range registry {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
