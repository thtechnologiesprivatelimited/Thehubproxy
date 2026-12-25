package testsuites

// Who may photograph what they are doing.
//
// The /media upload was written for the grading video and took GRD:Write with
// it. Packing evidence and damage-return photos then reused the same endpoint —
// and a Packer holds no GRD, nor does a Driver. So the packer photographing a
// short pallet, and the driver photographing a damaged crate, both got 403
// Forbidden at the exact moment the evidence existed. Neither could do the job
// the screen asked them to do.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestEveryEvidenceRoleCanUpload. The roles listed here are the ones with a
// camera button in the app; each must be able to use it.
func TestEveryEvidenceRoleCanUpload(t *testing.T) {
	e := newEnv(t)
	for _, role := range []string{
		rbac.RoleSupervisor, // grading video — worked before, must keep working
		rbac.RolePacker,     // packing waste / shortage photo
		rbac.RoleDriver,     // damage return photo
		rbac.RoleGatekeeper, // goods-in dispute photo
		rbac.RoleAdmin,
	} {
		if _, ok := e.tokens[role]; !ok {
			t.Fatalf("no token for %s — the fixture no longer covers every core role", role)
		}
		id := e.uploadMedia(t, role, "photo", []byte("fake-jpeg-bytes"))
		if id == "" {
			t.Errorf("%s could not upload evidence", role)
		}
	}
}

// TestUploadStillNeedsASignedInUser. Widening the gate to "any role" must not
// have widened it to "anyone".
func TestUploadStillNeedsASignedInUser(t *testing.T) {
	e := newEnv(t)
	rec := e.callWithToken(t, "not-a-real-token", http.MethodPost, "/media", nil)
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("an unauthenticated upload returned %d, want 401", rec.Code)
	}
}

// TestUploadStillRejectsAnUnknownKind — the whitelist is the remaining guard on
// what may be stored, so it has to survive the permission change.
func TestUploadStillRejectsAnUnknownKind(t *testing.T) {
	e := newEnv(t)
	code, body := e.callMultipart(t, rbac.RolePacker, "/media", map[string]string{
		"kind": "anything_at_all",
	})
	if code != http.StatusBadRequest {
		t.Fatalf("unknown kind accepted: %d %v", code, body)
	}
}

// TestReadingEvidenceStaysRestricted. Only the upload was widened; a stored
// file is evidence, and the app never downloads one — only the admin does.
func TestReadingEvidenceStaysRestricted(t *testing.T) {
	e := newEnv(t)
	id := e.uploadMedia(t, rbac.RoleSupervisor, "photo", []byte("fake-jpeg-bytes"))

	if rec, _ := e.call(t, rbac.RolePacker, http.MethodGet, "/media/"+id, nil, ""); rec.Code != http.StatusForbidden {
		t.Errorf("a Packer read stored evidence: %d", rec.Code)
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodGet, "/media/"+id, nil, ""); rec.Code != http.StatusOK {
		t.Errorf("an Admin could not read evidence: %d", rec.Code)
	}
}

// TestEveryStoredKindCanBeViewed. The download used to whitelist the three
// kinds that existed when it was written, so delivery proof and gate proof —
// added later, each with its own kind — could be captured and never viewed. The
// admin got "media not found" for a file sitting on disk, which is the worst
// possible answer: it reads as lost evidence.
func TestEveryStoredKindCanBeViewed(t *testing.T) {
	e := newEnv(t)
	day := "2026-12-19"

	// A delivery proof, stored under its own kind by the trip-scoped route.
	dispatchID, _, _, _ := e.confirmedDispatch(t, day)
	code, proofID := e.uploadDeliveryProof(t, rbac.RoleDriver, dispatchID)
	if code != http.StatusCreated || proofID == "" {
		t.Fatalf("uploading delivery proof: %d", code)
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodGet, "/media/"+proofID, nil, ""); rec.Code != http.StatusOK {
		t.Errorf("delivery proof unviewable: %d — the admin sees 'media not found'", rec.Code)
	}

	// And the kinds that always worked still do.
	for _, kind := range []string{"photo", "wastage_video"} {
		id := e.uploadMedia(t, rbac.RoleSupervisor, kind, []byte("bytes"))
		if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodGet, "/media/"+id, nil, ""); rec.Code != http.StatusOK {
			t.Errorf("%s unviewable: %d", kind, rec.Code)
		}
	}
}
