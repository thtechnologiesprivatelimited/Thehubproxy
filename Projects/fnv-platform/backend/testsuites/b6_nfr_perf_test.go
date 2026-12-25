package testsuites

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestNFR01ImportPerf — TC-NFR-01 (FR-NFR-01).
//
// Target: import the 5000-line performance file; parse-and-map completes in
// under 60 seconds. (The "progress visible within 2s" half of the target is a
// mobile/UI concern verified on-device; the backend's contribution — the
// synchronous parse+map+persist that the progress bar waits on — is what this
// test bounds.)
//
// We build a 5000-row indent workbook in-memory (the harness's importIndent
// mirrors how a real .xlsx upload is parsed) and drive it through the real
// POST /api/v1/imports code path: channel-adapter parse → item-code match
// (incl. alias + UOM conversion) → store auto-create → row persist →
// consolidated day requirement. The rows are ALL-MATCHED against a seeded
// catalog across ~50 stores, which is the realistic hot path (not the trivial
// all-quarantine path), so the timing reflects genuine matching + insert work.
//
// It is guarded by -short (skipped in `go test -short`) so it never bloats a
// fast unit loop, but runs by default in the DB suite and stays runnable
// standalone: go test ./testsuites -run TestNFR01ImportPerf
func TestNFR01ImportPerf(t *testing.T) {
	if testing.Short() {
		t.Skip("NFR-01 5000-line import perf: skipped under -short")
	}
	e := newEnv(t)
	blinkit := e.channelID(t, "BLINKIT")

	// Seed a small catalog of real, matchable items with Blinkit channel codes.
	// 20 distinct items keeps per-row matching non-trivial while all rows match.
	const nItems = 20
	codes := make([]string, 0, nItems)
	for i := 0; i < nItems; i++ {
		pc := fmt.Sprintf("P%03d", i)
		rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
			"productCode": pc, "nameEn": fmt.Sprintf("Item %03d", i), "nameHi": "vastu",
		}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("seed item %s: %d %s", pc, rec.Code, rec.Body.String())
		}
		itemID := body["id"].(string)
		chCode := fmt.Sprintf("BLK-%03d", i)
		if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemID+"/channel-links",
			map[string]any{"channelId": blinkit, "channelCode": chCode}, ""); rec.Code != http.StatusCreated {
			t.Fatalf("channel-link %s: %d", chCode, rec.Code)
		}
		codes = append(codes, chCode)
	}

	// Build 5000 data rows cycling over items and ~50 store codes.
	const nRows = 5000
	const nStores = 50
	rows := make([][]any, 0, nRows+1)
	rows = append(rows, indentHeader)
	for i := 0; i < nRows; i++ {
		store := fmt.Sprintf("JBP-%02d", i%nStores)
		code := codes[i%nItems]
		qty := 1 + (i % 40) // 1..40 kg, all valid
		rate := 20 + (i % 60)
		rows = append(rows, []any{store, code, "Item", qty, "kg", rate})
	}

	// Time only the upload→response (parse + map + persist), which is exactly
	// what the FR-NFR-01 budget covers.
	start := time.Now()
	rec, body := e.importIndent(t, blinkit, "2026-07-16", "", false, rows)
	elapsed := time.Since(start)

	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	summary, ok := body["summary"].(map[string]any)
	if !ok {
		t.Fatalf("no summary in response: %v", body)
	}
	matched := int(summary["matched"].(float64))
	quarantined := int(summary["quarantined"].(float64))
	rejected := len(summary["rejected"].([]any))

	t.Logf("TC-NFR-01: imported %d rows in %s (matched=%d quarantined=%d rejected=%d) — target <60s",
		nRows, elapsed.Round(time.Millisecond), matched, quarantined, rejected)

	// Every row must be a clean match (proves we timed real matching work).
	if matched != nRows || quarantined != 0 || rejected != 0 {
		t.Fatalf("expected all %d rows matched, got matched=%d quarantined=%d rejected=%d",
			nRows, matched, quarantined, rejected)
	}

	// Hard target from the test plan: under 60 seconds. We assert against the
	// documented budget; local runs finish with very large margin.
	const budget = 60 * time.Second
	if elapsed >= budget {
		t.Fatalf("TC-NFR-01 FAIL: 5000-line import took %s, budget %s", elapsed, budget)
	}
}
