package testsuites

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/idem"

	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// backdateDispatchConfirm moves a dispatch's confirmed_at into the past so its
// RTV window can be tested as elapsed (no API sets this).
func (e *env) backdateDispatchConfirm(t *testing.T, dispatchID string, days int) {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := context.Background()
	tx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
		UPDATE dispatches SET confirmed_at = now() - make_interval(days => $2)
		WHERE tenant_id = $1 AND id = $3`, e.tenantID, days, uuid.MustParse(dispatchID)); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

// TestLossProvisionalFinal covers FR-RTV-12/14 (TC-RTV-12): the day's loss is
// provisional while any confirmed dispatch's RTV window is still open, and
// final once every window has elapsed.
func TestLossProvisionalFinal(t *testing.T) {
	e := newEnv(t)
	day := "2026-09-20"
	dispatchID, _, _, _ := e.confirmedDispatch(t, day)

	// The dispatch was just confirmed, so its 7-day window is open → provisional.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/loss?date="+day, nil, "")
	if rec.Code != http.StatusOK || body["status"] != "provisional" {
		t.Fatalf("loss status = %v (want provisional)", body["status"])
	}

	// Move the confirmation 10 days back — past the window → final.
	e.backdateDispatchConfirm(t, dispatchID, 10)
	_, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/loss?date="+day, nil, "")
	if body["status"] != "final" {
		t.Fatalf("loss status after window = %v (want final)", body["status"])
	}
}

// uploadDeliveryProof posts a photo against a trip through the dispatch-scoped
// route and returns the status plus the media id (empty when refused).
func (e *env) uploadDeliveryProof(t *testing.T, role, dispatchID string) (int, string) {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, _ := mw.CreateFormFile("file", "door.jpg")
	_, _ = part.Write([]byte("jpeg-bytes"))
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/v1/dispatches/"+dispatchID+"/proof", &body)
	req.Header.Set("Authorization", "Bearer "+e.tokens[role])
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set(idem.Header, uuid.NewString())
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		return rec.Code, ""
	}
	var parsed map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	id, _ := parsed["id"].(string)
	return rec.Code, id
}

// uploadDeliveryProofViaMedia drives the GENERAL evidence upload — the one that
// also carries KYC — so a test can assert a driver still cannot reach it.
func (e *env) uploadDeliveryProofViaMedia(t *testing.T, role string) (int, string) {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, _ := mw.CreateFormFile("file", "door.jpg")
	_, _ = part.Write([]byte("jpeg-bytes"))
	_ = mw.WriteField("kind", "photo")
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/v1/media", &body)
	req.Header.Set("Authorization", "Bearer "+e.tokens[role])
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set(idem.Header, uuid.NewString())
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	return rec.Code, rec.Body.String()
}

// Developer request #9: the driver photographs the door, and the Admin sees it.
//
// The point of the test is the permission shape, not the upload. GRD guards
// driver KYC as well as evidence, so this must never buy a driver read access
// to another driver's licence images.
//
// It used to assert a driver got 403 on POST /media outright. That turned out
// to block the job elsewhere: the same endpoint carries packing waste photos
// and damage-return photos, and neither a Packer nor a Driver holds GRD — so
// the camera answered "forbidden" at the moment the evidence existed. Uploading
// evidence is now open to any signed-in user. The two things that actually
// protect KYC are asserted instead, and are what stop a later "just widen it"
// from passing quietly.
func TestDriverAttachesDeliveryProofWithoutGrdAccess(t *testing.T) {
	e := newEnv(t)
	day := "2026-12-18"
	dispatchID, _, storeID, _ := e.confirmedDispatch(t, day)

	// Photographing the job is fine — that is the whole feature.
	if code, _ := e.uploadDeliveryProofViaMedia(t, rbac.RoleDriver); code != http.StatusCreated {
		t.Fatalf("driver photographing a delivery: want 201, got %d", code)
	}
	// Filing identity papers is not: kind=kyc still needs GRD.
	if code, _ := e.callMultipart(t, rbac.RoleDriver, "/media", map[string]string{"kind": "kyc"}); code != http.StatusForbidden {
		t.Errorf("driver uploaded under kind=kyc: want 403, got %d", code)
	}
	// And reading the evidence store back is still refused, which is what keeps
	// every other driver's licence images out of reach.
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodGet, "/media/"+uuid.NewString(), nil, ""); rec.Code != http.StatusForbidden {
		t.Errorf("driver reading the evidence store: want 403, got %d", rec.Code)
	}

	// But they may attach proof to the trip they are on.
	code, mediaID := e.uploadDeliveryProof(t, rbac.RoleDriver, dispatchID)
	if code != http.StatusCreated {
		t.Fatalf("driver attaching proof to their own trip: want 201, got %d", code)
	}
	if mediaID == "" {
		t.Fatal("no media id returned")
	}

	// And it reaches the receiving, which is what the Admin reads.
	_, before := e.call(t, rbac.RoleDriver, http.MethodGet, "/dispatches/"+dispatchID+"/rtv", nil, "")
	deliveries, _ := before["deliveries"].([]any)
	if len(deliveries) == 0 {
		t.Fatal("no deliverable lines")
	}
	first := deliveries[0].(map[string]any)
	lineID := first["dispatchLineId"].(string)
	// Accept the whole line: the quantities have to reconcile, and this test is
	// about the proof, not about a shortage.
	dispatchedQty := first["dispatchedQty"].(string)
	rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/receivings", map[string]any{
		"storeId":      storeID,
		"proofMediaId": mediaID,
		"driverNote":   "Left at the back door; two crates showed bruising.",
		"lines":        []map[string]any{{"dispatchLineId": lineID, "acceptedQty": dispatchedQty}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("receiving with proof: %d %s", rec.Code, rec.Body.String())
	}

	_, after := e.call(t, rbac.RoleAdmin, http.MethodGet, "/dispatches/"+dispatchID+"/rtv", nil, "")
	found := false
	for _, r := range after["deliveries"].([]any) {
		m := r.(map[string]any)
		if m["proofMediaId"] == mediaID {
			found = true
			if note, _ := m["driverNote"].(string); note == "" {
				t.Error("the driver's note did not survive")
			}
		}
	}
	if !found {
		t.Errorf("the Admin cannot see the proof: %v", after["deliveries"])
	}
}

// reassignDispatchDriver points a trip at somebody else, so an ownership check
// can be tested without standing up a second full trip.
func (e *env) reassignDispatchDriver(t *testing.T, dispatchID, userID string) {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := context.Background()
	tx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
		UPDATE dispatches SET driver_user_id = $2
		WHERE tenant_id = $1 AND id = $3`,
		e.tenantID, uuid.MustParse(userID), uuid.MustParse(dispatchID)); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

// The other half of request #9's permission shape: the trip scope has to
// actually scope. A driver who can attach evidence to any trip is a driver who
// can file a photo against a delivery they never made, which is worse than no
// evidence at all — it looks authoritative.
func TestDeliveryProofIsScopedToTheDriversOwnTrip(t *testing.T) {
	e := newEnv(t)
	dispatchID, _, _, _ := e.confirmedDispatch(t, "2026-12-19")

	if code, _ := e.uploadDeliveryProof(t, rbac.RoleDriver, dispatchID); code != http.StatusCreated {
		t.Fatalf("own trip: want 201, got %d", code)
	}

	// Same trip, now somebody else's.
	e.reassignDispatchDriver(t, dispatchID, e.userID(t, rbac.RoleSupervisor))
	if code, _ := e.uploadDeliveryProof(t, rbac.RoleDriver, dispatchID); code != http.StatusForbidden {
		t.Fatalf("another driver's trip: want 403, got %d", code)
	}

	// A Supervisor holds DSP:Write outright, so they are not owner-scoped and
	// can attach evidence to any trip they are running.
	if code, _ := e.uploadDeliveryProof(t, rbac.RoleSupervisor, dispatchID); code != http.StatusCreated {
		t.Fatalf("supervisor: want 201, got %d", code)
	}

	// But not to a trip that does not exist. Ownership does not catch this —
	// a role with DSP:Write outright is never owner-scoped — so an unchecked
	// id would let a Supervisor or Admin store a blob nothing references.
	if code, _ := e.uploadDeliveryProof(t, rbac.RoleSupervisor, uuid.NewString()); code != http.StatusNotFound {
		t.Errorf("proof for a nonexistent trip: want 404, got %d", code)
	}
}
