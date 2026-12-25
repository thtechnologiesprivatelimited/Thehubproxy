package media

// The driver's photo at the door (developer request #9).
//
// The evidence pipeline already existed, but its upload route sits under GRD —
// the same permission that guards driver KYC, because licence images travel the
// same path. Drivers have no GRD at all, so the request as written could not be
// satisfied, and the obvious unblock (give drivers GRD:Write) would let every
// driver read every other driver's identity documents. That trade is not worth
// a delivery photo.
//
// So the upload is scoped to the thing it is evidence OF: a driver may attach a
// photo to a trip they are on, and to no other. Same shape as the depart/return
// stamps — DSP:Write with an ownership check, which a driver's WriteOwn
// satisfies for their own trip and nobody else's. No permission widens, and
// nothing about KYC changes.
//
// Reading it back is deliberately NOT opened up: /media/{id} still needs
// GRD:Read, so the Admin sees the photo (which is the request) and the driver
// cannot browse the evidence store.

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/storage"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// deliveryProofUpload stores one photo or short video against the caller's trip
// and returns its media id, which the receiving POST then carries as
// proofMediaId.
func deliveryProofUpload(d modules.Deps, store storage.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(64 << 20); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "expected a multipart upload")
			return
		}
		// The kind is fixed by the route rather than read from the form: this
		// endpoint exists to be narrower than /media, and letting the caller
		// name the kind would hand a driver a way to write a 'kyc' asset.
		const kind = "delivery_proof"

		file, header, err := r.FormFile("file")
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "file field is missing")
			return
		}
		defer file.Close()

		scope, err := tenancy.FromContext(r.Context())
		if err != nil {
			httpapi.WriteError(w, http.StatusUnauthorized, "unauthenticated")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())

		// The trip has to exist. The ownership check does not cover this: a
		// role holding DSP:Write outright is never owner-scoped, so without
		// this an Admin or Supervisor could post evidence against any id at all
		// and leave a blob nothing will ever reference.
		dispatchID, err := uuid.Parse(chi.URLParam(r, "dispatchID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid dispatch id")
			return
		}
		{
			tx, err := tenancy.Begin(r.Context(), d.Pool)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "upload failed")
				return
			}
			var exists bool
			err = tx.QueryRow(r.Context(), `
				SELECT EXISTS (SELECT 1 FROM dispatches
				               WHERE tenant_id = current_tenant() AND id = $1)`, dispatchID).Scan(&exists)
			tx.Rollback(r.Context())
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "upload failed")
				return
			}
			if !exists {
				httpapi.WriteError(w, http.StatusNotFound, "trip not found")
				return
			}
		}

		id := uuid.New()
		key := storage.Key(scope.TenantID, kind, id, timeNow())
		if err := store.Put(r.Context(), key, file); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "upload failed")
			return
		}

		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "upload failed")
			return
		}
		defer tx.Rollback(r.Context())
		mime := header.Header.Get("Content-Type")
		if mime == "" {
			mime = "application/octet-stream"
		}
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO media_assets (tenant_id, id, kind, filename, mime, size_bytes, storage_key, created_by)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
			id, kind, header.Filename, mime, header.Size, key, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "upload failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "upload failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": id})
	}
}
