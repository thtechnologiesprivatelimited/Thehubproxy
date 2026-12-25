// Package media handles evidence uploads (wastage videos now; KYC and PDFs
// later). Bytes go to the storage backend; this module owns authorization
// and metadata.
//
// Uploading needs only a signed-in user: the bytes are inert until another
// endpoint attaches the returned id, and that endpoint carries the real
// permission. Reading stays under GRD:Read, since a stored file is evidence.
package media

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/storage"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// Register wires the evidence routes. dispatchOwner is the ownership check for
// the delivery-proof upload — passed in rather than imported so this package
// stays independent of dsp; see deliveryproof.go for why that upload is
// dispatch-scoped instead of sitting under GRD with the rest.
func Register(reg *httpapi.Registrar, d modules.Deps, store storage.Store, dispatchOwner rbac.OwnershipFn) {
	// Uploading is gated on being signed in, not on GRD.
	//
	// This route was written for the grading video, so it took GRD:Write — and
	// then packing evidence and damage-return photos started using it. A Packer
	// holds no GRD at all, nor does a Driver, so photographing a short pallet or
	// a damaged crate answered 403 Forbidden at the moment of evidence. The
	// delivery-proof route below was already carved out under DSP for exactly
	// this reason; the general case never followed.
	//
	// Widening this is safe because an upload is INERT: it stores bytes and
	// returns an id, and that id does nothing until some other endpoint attaches
	// it — packing evidence needs PCK, grading needs GRD, the gate needs STK.
	// Authorisation lives on the attachment, where the meaning is. The upload
	// still validates kind against a whitelist and is bounded by the form limit.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/media", Module: rbac.USR, Need: rbac.None, Handler: upload(d, store)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/media/{mediaID}", Module: rbac.GRD, Need: rbac.Read, Handler: download(d, store)})
	// Request #9: a driver may attach evidence to their OWN trip. WriteOwn +
	// the ownership check is what makes that possible without touching GRD.
	reg.Handle(httpapi.Route{
		Method: http.MethodPost, Pattern: "/dispatches/{dispatchID}/proof",
		Module: rbac.DSP, Need: rbac.Write, Owner: dispatchOwner,
		Handler: deliveryProofUpload(d, store),
	})
}

func upload(d modules.Deps, store storage.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(64 << 20); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "expected a multipart upload")
			return
		}
		kind := r.FormValue("kind")
		switch kind {
		case "wastage_video", "photo":
			// Evidence of work in progress. Any signed-in member of staff can
			// produce it, because they are the ones holding the phone.
		case "kyc":
			// Identity documents are a different thing wearing the same route.
			// GRD guards the driver master, so uploading under this kind keeps
			// the permission it always had — otherwise widening evidence uploads
			// would quietly let anyone file papers against a driver.
			caller, _ := httpapi.IdentityFromContext(r.Context())
			if d := rbac.Check(caller.Permissions[rbac.GRD], rbac.Write, false); !d.Allowed {
				httpapi.WriteError(w, http.StatusForbidden, "kyc uploads need grading access")
				return
			}
		default:
			httpapi.WriteError(w, http.StatusBadRequest, "kind must be wastage_video, photo, or kyc")
			return
		}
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

func download(d modules.Deps, store storage.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		mediaID, err := uuid.Parse(chi.URLParam(r, "mediaID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid media id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "download failed")
			return
		}
		var key, mime, filename string
		// No filter on kind.
		//
		// This used to list the three kinds that existed when it was written —
		// wastage_video, photo, kyc. Delivery proof and gate proof were added
		// later with their own kinds and nobody updated the list, so a driver's
		// door photo and a gatekeeper's dispute photo could be captured and then
		// never viewed: the admin got "media not found" for a file sitting on
		// disk. Five of twelve stored files were unreachable.
		//
		// A whitelist that must be edited every time a screen starts taking
		// photographs will go stale again. It was never the thing protecting
		// anything either: the tenant scope below is, plus GRD:Read on the
		// route. Kind decides where bytes are filed, not who may see them.
		err = tx.QueryRow(r.Context(), `
			SELECT storage_key, mime, filename FROM media_assets
			WHERE tenant_id = current_tenant() AND id = $1`,
			mediaID).Scan(&key, &mime, &filename)
		_ = tx.Rollback(r.Context())
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "media not found")
			return
		}
		rc, err := store.Get(r.Context(), key)
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "media bytes unavailable")
			return
		}
		defer rc.Close()
		w.Header().Set("Content-Type", mime)
		w.Header().Set("Content-Disposition", `inline; filename="`+filename+`"`)
		w.WriteHeader(http.StatusOK)
		_, _ = copyStream(w, rc)
	}
}
