package testsuites

import (
	"bytes"
	"encoding/json"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/idem"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// A matched item to seed so the reconciliation can show a real cost and profit
// for it. code is the marketplace item code (== our channel_code).
type seedRecon struct {
	code, name, category, baseUom             string
	basePrice, packaging, labour, transit string
}

// TestReconcileProvidedGRN runs the real Blinkit GRN the user supplied through
// the reconciliation endpoint end to end: it seeds a handful of matching items
// with pricing so cost and profit are exercised, uploads the file, checks the
// day totals against the file's own Total row, and dumps the report as JSON so
// it can be rendered.
func TestReconcileProvidedGRN(t *testing.T) {
	grnPath := filepath.Join(os.Getenv("HOME"), "Downloads", "GRN_Report_21265209450000630.xlsx")
	if _, err := os.Stat(grnPath); err != nil {
		t.Skipf("provided GRN not found at %s — skipping", grnPath)
	}
	e := newEnv(t)

	// Blinkit channel id, so the seeded links live on the same channel the GRN
	// codes belong to.
	_, chBody := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/channels", nil, "")
	var blinkit string
	for _, c := range chBody["channels"].([]any) {
		m := c.(map[string]any)
		if m["name"] == "Blinkit" {
			blinkit = m["id"].(string)
		}
	}
	if blinkit == "" {
		t.Fatal("no Blinkit channel seeded")
	}

	// Five real lines from the file — one fully unfulfilled (Broccoli), one
	// short (Mixed Sprouts), three fully accepted. Costs are set below the
	// landing rate so the margin is real.
	seeds := []seedRecon{
		{"10098529", "Carrot Cut 250g", "Cut Vegetable", "piece", "12", "1.5", "1", "0.5"},
		{"10125442", "Peeled Garlic 100g", "Cut Vegetable", "piece", "30", "2", "1", "1"},
		{"10107483", "Pineapple Cut 200g", "Cut Fruit", "piece", "40", "3", "2", "1"},
		{"10002262", "Mixed Sprouts 200g", "Sprouts", "piece", "18", "1", "0.5", "0.5"},
		{"10013428", "Broccoli Florets 200g", "Cut Vegetable", "piece", "55", "3", "1", "1"},
	}
	for _, s := range seeds {
		rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
			"productCode": "GRN-" + s.code, "nameEn": s.name, "baseUom": s.baseUom, "category": s.category,
			"channelLinks": []map[string]any{{"channelId": blinkit, "channelCode": s.code}},
		}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("seed item %s: %d %s", s.code, rec.Code, rec.Body.String())
		}
		itemID := body["id"].(string)
		_, links := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/channel-links", nil, "")
		linkID := links["links"].([]any)[0].(map[string]any)["id"].(string)
		if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPut, "/pricing/"+linkID, map[string]any{
			"basePrice": s.basePrice, "packagingCost": s.packaging, "labourCost": s.labour, "transitCost": s.transit,
		}, ""); rec.Code != http.StatusOK && rec.Code != http.StatusNoContent {
			t.Fatalf("seed pricing %s: %d %s", s.code, rec.Code, rec.Body.String())
		}
	}

	// Upload the real file as multipart to the reconcile endpoint.
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("grn", filepath.Base(grnPath))
	if err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(grnPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(fw, f); err != nil {
		t.Fatal(err)
	}
	f.Close()
	mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/v1/reports/reconcile", &buf)
	req.Header.Set("Authorization", "Bearer "+e.tokens[rbac.RoleAdmin])
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set(idem.Header, uuid.NewString())
	rr := httptest.NewRecorder()
	e.handler.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("reconcile: %d %s", rr.Code, rr.Body.String())
	}

	var out struct {
		Totals struct {
			Ordered, Accepted, Unfulfilled, Returned, FillRate, Revenue, Cost, Profit, GmvLoss float64
		} `json:"totals"`
		ByCategory []struct {
			Label                                        string
			Ordered, Accepted, Returned, Revenue, Cost, Profit, GmvLoss float64
		} `json:"byCategory"`
		Items []struct {
			Code, ItemName, Category                                                        string
			Ordered, Sent, Accepted, Unfulfilled, Returned, FillRate, LandingRate, Revenue, Cost, Profit, GmvLoss float64
			Matched                                                                         bool
		} `json:"items"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}

	// The file's own Total row: PO 486, GRN 428, fill 88.07%, GMV loss 2593.
	assertF(t, "ordered", out.Totals.Ordered, 486)
	assertF(t, "accepted", out.Totals.Accepted, 428)
	assertF(t, "unfulfilled", out.Totals.Unfulfilled, 58)
	assertF(t, "gmvLoss", out.Totals.GmvLoss, 2593)
	if math.Abs(out.Totals.FillRate-88.07) > 0.02 {
		t.Fatalf("fillRate = %.2f, want ~88.07", out.Totals.FillRate)
	}
	if len(out.Items) != 22 {
		t.Fatalf("want 22 item rows, got %d", len(out.Items))
	}
	// The five seeded lines must be matched (cost/profit computed).
	matched := 0
	for _, it := range out.Items {
		if it.Matched {
			matched++
		}
	}
	if matched != 5 {
		t.Fatalf("want 5 matched items, got %d", matched)
	}

	// Dump the full report so it can be rendered into a visual page.
	pretty, _ := json.MarshalIndent(out, "", "  ")
	_ = os.WriteFile("/tmp/reconcile_report.json", pretty, 0o644)

	// And log a readable summary in the test output.
	t.Logf("\n=== RECONCILIATION — provided Blinkit GRN ===\n"+
		"Ordered %.0f · Accepted %.0f · Unfulfilled %.0f · Returned %.0f · Fill %.2f%%\n"+
		"Revenue ₹%.0f · Cost ₹%.0f · Profit ₹%.0f · GMV loss ₹%.0f\n",
		out.Totals.Ordered, out.Totals.Accepted, out.Totals.Unfulfilled, out.Totals.Returned,
		out.Totals.FillRate, out.Totals.Revenue, out.Totals.Cost, out.Totals.Profit, out.Totals.GmvLoss)
	sort.Slice(out.ByCategory, func(i, j int) bool { return out.ByCategory[i].Profit > out.ByCategory[j].Profit })
	for _, b := range out.ByCategory {
		t.Logf("  [%-14s] ordered %.0f accepted %.0f profit ₹%.0f gmvLoss ₹%.0f",
			b.Label, b.Ordered, b.Accepted, b.Profit, b.GmvLoss)
	}
}

func assertF(t *testing.T, name string, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 0.001 {
		t.Fatalf("%s = %v, want %v", name, got, want)
	}
}
