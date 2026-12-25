// Package dsp implements M12: the driver master (FR-DSP-01/02), dispatch
// trips over segregation-complete stores only (FR-DSP-04, honoring the
// FR-SEG-06 gate), per-store container counts posting to the channel-side
// crate ledger (FR-DSP-05/FR-CRT-02), confirmation writing dispatch
// movements from the packed bucket (FR-DSP-07), and the driver's own-only
// trip view (FR-DSP-08).
package dsp

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/export"
	"github.com/netsphere/fnv-platform/backend/internal/platform/jobs"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/drivers", Module: rbac.DSP, Need: rbac.Read, Handler: listDrivers(d)})
	// The expiry alert lists other people's phone and licence numbers, so it is
	// a supervisor/admin surface: Need: Write denies a Driver's WriteOwn (which
	// only passes Write for a row they own, and this route has no owner).
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/drivers/expiring", Module: rbac.DSP, Need: rbac.Write, Handler: expiringDrivers(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/drivers", Module: rbac.DSP, Need: rbac.Full, Handler: upsertDriver(d)})
	// A dispatcher at the warehouse meets a driver who is not yet in the master
	// and cannot reach the admin. This adds a MINIMAL driver (name + phone) from
	// the dispatch flow, gated on DSP write — the dispatcher's own permission —
	// not the Full that upsertDriver needs. Licence/KYC are left blank for the
	// admin to complete; the point is only to let the trip be recorded against a
	// real driver instead of blocking the dispatch.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/dispatches/quick-driver", Module: rbac.DSP, Need: rbac.Write, Handler: quickCreateDriver(d)})
	reg.Handle(httpapi.Route{Method: http.MethodDelete, Pattern: "/drivers/{userID}", Module: rbac.DSP, Need: rbac.Full, Handler: deleteDriver(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/dispatches", Module: rbac.DSP, Need: rbac.Write, Handler: createDispatch(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/dispatches/{dispatchID}/confirm", Module: rbac.DSP, Need: rbac.Write, Handler: confirmDispatch(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/dispatches/{dispatchID}/trip", Module: rbac.DSP, Need: rbac.Read, Handler: tripView(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/dispatches", Module: rbac.DSP, Need: rbac.Read, Handler: listDispatches(d)})
	// The day's dispatch report: ordered vs dispatched vs shortage per item and
	// store, filterable by channel/category and downloadable as Excel or PDF.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/dispatches/report", Module: rbac.DSP, Need: rbac.Read, Handler: dispatchReport(d)})
	// Save a manual dispatched/shortage figure against one item+store for the day.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/dispatches/report/entry", Module: rbac.DSP, Need: rbac.Write, Handler: saveTransportEntry(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/dispatch-lines/{lineID}/scan", Module: rbac.DSP, Need: rbac.Write, Owner: DispatchLineOwner(d, "lineID"), Handler: gateScan(d)})
	// Request #10. WriteOwn with an owner check: the driver stamps their own
	// trip — nobody else's — and a supervisor with Write can stamp any.
	// Request #8: the supervisor ticks each line off against what is loaded.
	// Needs Write, not WriteOwn — this is the supervisor's check on the
	// driver's trip, so the driver must not be able to sign off their own.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/dispatch-lines/{lineID}/verify", Module: rbac.DSP, Need: rbac.Write, Handler: verifyDispatchLine(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/dispatches/{dispatchID}/depart", Module: rbac.DSP, Need: rbac.Write, Owner: DispatchOwner(d, "dispatchID"), Handler: markTripTime(d, "departed_at")})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/dispatches/{dispatchID}/return", Module: rbac.DSP, Need: rbac.Write, Owner: DispatchOwner(d, "dispatchID"), Handler: markTripTime(d, "returned_at")})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/dispatches/{dispatchID}/admin-correct", Module: rbac.DSP, Need: rbac.Full, Handler: adminCorrectDispatch(d)})
	// FR-DSP-10 is a scheduled alert, but "run the job and check the alert
	// fired" has to be performable on demand and the result has to be visible
	// as an EVENT — the standing /drivers/expiring list reads identically
	// whether or not the job ever ran. Both mirror /jobs/wastage-learn.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/jobs/licence-expiry", Module: rbac.DSP, Need: rbac.Full, Handler: triggerLicenceExpiry(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/jobs/licence-expiry/runs", Module: rbac.DSP, Need: rbac.Write, Handler: licenceExpiryRuns(d)})
}

// triggerLicenceExpiry runs the FR-DSP-10 scan now and records it in job_runs,
// exactly as the nightly worker does — so an admin can exercise the alert
// (TC-DSP-09) without waiting for 02:00 UTC or advancing a clock.
func triggerLicenceExpiry(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		run, err := jobs.StartRun(r.Context(), d.Pool, jobs.TypeLicenceExpiry)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "licence check failed")
			return
		}
		expiring, err := ScanExpiringLicences(r.Context(), d.Pool)
		if err != nil {
			_ = run.Fail(r.Context(), err)
			httpapi.WriteError(w, http.StatusInternalServerError, "licence check failed")
			return
		}
		summary := map[string]any{"expiringCount": len(expiring), "drivers": expiring}
		if err := run.Succeed(r.Context(), summary); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "licence check failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"runId": run.ID, "expiringCount": len(expiring), "drivers": expiring})
	}
}

// licenceExpiryRuns is the alert history: each run is one firing of the check,
// with what it found. An empty summary at 31 days and a named driver at 30 is
// the observable difference the test case asks for.
func licenceExpiryRuns(d modules.Deps) http.HandlerFunc {
	type run struct {
		ID      uuid.UUID       `json:"id"`
		State   string          `json:"state"`
		RanAt   time.Time       `json:"ranAt"`
		Summary json.RawMessage `json:"summary"`
		Error   *string         `json:"error"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		limit := 20
		if v, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && v > 0 && v <= 100 {
			limit = v
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "runs failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT id, state, updated_at, summary, error
			FROM job_runs
			WHERE tenant_id = current_tenant() AND job_type = $1
			ORDER BY updated_at DESC LIMIT $2`, jobs.TypeLicenceExpiry, limit)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "runs failed")
			return
		}
		defer rows.Close()
		out := []run{}
		for rows.Next() {
			var x run
			if err := rows.Scan(&x.ID, &x.State, &x.RanAt, &x.Summary, &x.Error); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "runs failed")
				return
			}
			out = append(out, x)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"runs": out})
	}
}

// TripOwner reports whether the caller is the trip's driver (used by rtv for
// write_own receivings as well).
func TripOwner(d modules.Deps, param string) rbac.OwnershipFn {
	return func(ctx context.Context) (bool, error) {
		id, ok := httpapi.IdentityFromContext(ctx)
		if !ok {
			return false, nil
		}
		dispatchID, err := uuid.Parse(chi.URLParamFromCtx(ctx, param))
		if err != nil {
			return false, nil
		}
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			return false, err
		}
		defer tx.Rollback(ctx)
		var owns bool
		err = tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM dispatches
			WHERE tenant_id = current_tenant() AND id = $1 AND driver_user_id = $2)`,
			dispatchID, id.UserID).Scan(&owns)
		return owns && err == nil, err
	}
}

// DispatchLineOwner is TripOwner for routes keyed on a dispatch LINE rather
// than the dispatch: it resolves the line's parent trip and checks the driver.
// Gate scan needs this — a Driver holds DSP:WriteOwn, and without an Owner the
// registrar leaves isOwner false, so every driver scan was denied.
func DispatchLineOwner(d modules.Deps, param string) rbac.OwnershipFn {
	return func(ctx context.Context) (bool, error) {
		id, ok := httpapi.IdentityFromContext(ctx)
		if !ok {
			return false, nil
		}
		lineID, err := uuid.Parse(chi.URLParamFromCtx(ctx, param))
		if err != nil {
			return false, nil
		}
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			return false, err
		}
		defer tx.Rollback(ctx)
		var owns bool
		err = tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM dispatch_lines dl
				JOIN dispatches ds ON ds.tenant_id = dl.tenant_id AND ds.id = dl.dispatch_id
				WHERE dl.tenant_id = current_tenant() AND dl.id = $1 AND ds.driver_user_id = $2)`,
			lineID, id.UserID).Scan(&owns)
		return owns && err == nil, err
	}
}

// upsertDriver maintains the driver master: an existing Driver-role user gets
// a profile with license and KYC media (FR-DSP-01).
func upsertDriver(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			UserID        uuid.UUID   `json:"userId"`
			LicenseNumber string      `json:"licenseNumber"`
			LicenseExpiry string      `json:"licenseExpiry"`
			Address       string      `json:"address"`
			KYCMediaIDs   []uuid.UUID `json:"kycMediaIds"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.UserID == uuid.Nil || req.LicenseNumber == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "userId and licenseNumber are required")
			return
		}
		expiry, err := time.Parse("2006-01-02", req.LicenseExpiry)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "licenseExpiry must be yyyy-mm-dd")
			return
		}
		if req.KYCMediaIDs == nil {
			req.KYCMediaIDs = []uuid.UUID{}
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver save failed")
			return
		}
		defer tx.Rollback(r.Context())
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO driver_profiles (tenant_id, user_id, license_number, license_expiry, address, kyc_media_ids)
			VALUES (current_tenant(), $1, $2, $3, $4, $5)
			ON CONFLICT (tenant_id, user_id) DO UPDATE SET
				license_number = $2, license_expiry = $3, address = $4, kyc_media_ids = $5, updated_at = now()`,
			req.UserID, req.LicenseNumber, expiry, req.Address, req.KYCMediaIDs); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "driver save failed; check the user")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver save failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// quickCreateDriver adds a minimal driver from the dispatch flow: a user with
// the Driver role plus a driver_profile with licence/KYC left blank for the
// admin to complete. Returns the driver in the same shape listDrivers uses so
// the app can select it into the dispatch at once.
func quickCreateDriver(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Name  string `json:"name"`
			Phone string `json:"phone"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "name and phone are required")
			return
		}
		req.Name, req.Phone = strings.TrimSpace(req.Name), strings.TrimSpace(req.Phone)
		if req.Name == "" || req.Phone == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "name and phone are required")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver create failed")
			return
		}
		defer tx.Rollback(ctx)

		var roleID uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT id FROM roles WHERE tenant_id = current_tenant() AND name = $1`,
			rbac.RoleDriver).Scan(&roleID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver role not found")
			return
		}

		userID := uuid.New()
		tag, err := tx.Exec(ctx, `
			INSERT INTO users (tenant_id, id, name, phone, password_hash, role_id, details)
			VALUES (current_tenant(), $1, $2, $3, NULL, $4, '{}')
			ON CONFLICT (tenant_id, phone) DO NOTHING`,
			userID, req.Name, req.Phone, roleID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver create failed")
			return
		}
		if tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusConflict, "a user with this phone already exists")
			return
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO user_roles (tenant_id, user_id, role_id) VALUES (current_tenant(), $1, $2)
			ON CONFLICT DO NOTHING`, userID, roleID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver create failed")
			return
		}
		// Licence blank and expiry today, so the driver shows up in the admin's
		// "expiring" list as one to complete — real, but flagged as incomplete.
		if _, err := tx.Exec(ctx, `
			INSERT INTO driver_profiles (tenant_id, user_id, license_number, license_expiry, address)
			VALUES (current_tenant(), $1, '', CURRENT_DATE, '')`, userID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver create failed")
			return
		}
		_ = audit.Record(ctx, tx, caller.UserID, "driver.quick_created", "user", userID.String(),
			nil, map[string]any{"name": req.Name, "phone": req.Phone})
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{
			"userId": userID, "name": req.Name, "phone": req.Phone,
		})
	}
}

func listDrivers(d modules.Deps) http.HandlerFunc {
	type driver struct {
		UserID        uuid.UUID   `json:"userId"`
		Name          string      `json:"name"`
		Phone         string      `json:"phone"`
		LicenseNumber string      `json:"licenseNumber"`
		LicenseExpiry string      `json:"licenseExpiry"`
		Address       string      `json:"address"`
		ExpiringSoon  bool        `json:"expiringSoon"` // FR-DSP-10 surface
		KYCMediaIDs   []uuid.UUID `json:"kycMediaIds"`  // licence/ID photos on file
	}
	return func(w http.ResponseWriter, r *http.Request) {
		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver list failed")
			return
		}
		defer tx.Rollback(r.Context())
		// This row is a person's phone, licence number, home address and ID
		// photos. A Driver holds DSP:WriteOwn, which a Read route resolves to
		// OwnOnly — without this predicate any driver token returned every
		// other driver's PII. Supervisors and Admin (DSP:Write/Full) see all.
		ownFilter := uuid.Nil
		if httpapi.OwnOnly(r.Context()) {
			ownFilter = caller.UserID
		}
		rows, err := tx.Query(r.Context(), `
			SELECT p.user_id, u.name, u.phone, p.license_number, p.license_expiry::text, p.address,
			       p.license_expiry <= (now() + interval '30 days')::date, p.kyc_media_ids
			FROM driver_profiles p
			JOIN users u ON u.tenant_id = p.tenant_id AND u.id = p.user_id
			WHERE p.tenant_id = current_tenant() AND u.status = 'active'
			  AND ($1 = '00000000-0000-0000-0000-000000000000'::uuid OR p.user_id = $1)
			ORDER BY u.name`, ownFilter)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver list failed")
			return
		}
		defer rows.Close()
		out := []driver{}
		for rows.Next() {
			var dr driver
			if err := rows.Scan(&dr.UserID, &dr.Name, &dr.Phone, &dr.LicenseNumber, &dr.LicenseExpiry, &dr.Address, &dr.ExpiringSoon, &dr.KYCMediaIDs); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "driver list failed")
				return
			}
			out = append(out, dr)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"drivers": out})
	}
}

// ExpiringLicence is one active driver whose licence falls due within the
// warning window (FR-DSP-10). It is what the nightly licence.expiry scan
// records and logs so an expiring licence is caught before the trip, not at
// the gate.
type ExpiringLicence struct {
	UserID        uuid.UUID `json:"userId"`
	Name          string    `json:"name"`
	Phone         string    `json:"phone"`
	LicenseNumber string    `json:"licenseNumber"`
	LicenseExpiry string    `json:"licenseExpiry"`
	DaysLeft      int       `json:"daysLeft"`
}

// ScanExpiringLicences returns the active drivers whose licence expires within
// 30 days — the same window the driver-list badge uses. It runs inside a
// tenant-scoped context so both an API handler and the nightly worker can call
// it against a raw pool (mirrors grd.Learn).
func ScanExpiringLicences(ctx context.Context, pool *pgxpool.Pool) ([]ExpiringLicence, error) {
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx, `
		SELECT p.user_id, u.name, u.phone, p.license_number, p.license_expiry::text,
		       (p.license_expiry - CURRENT_DATE)::int
		FROM driver_profiles p
		JOIN users u ON u.tenant_id = p.tenant_id AND u.id = p.user_id
		WHERE p.tenant_id = current_tenant() AND u.status = 'active'
		  AND p.license_expiry <= (now() + interval '30 days')::date
		ORDER BY p.license_expiry`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ExpiringLicence{}
	for rows.Next() {
		var e ExpiringLicence
		if err := rows.Scan(&e.UserID, &e.Name, &e.Phone, &e.LicenseNumber, &e.LicenseExpiry, &e.DaysLeft); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// expiringDrivers is the on-demand read behind the dashboard alert and a
// "check now" for the nightly licence.expiry scan — same window, same query.
func expiringDrivers(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		expiring, err := ScanExpiringLicences(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "expiring licences lookup failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"drivers": expiring, "count": len(expiring)})
	}
}

// createDispatch builds a trip over segregation-complete stores, deriving
// lines from confirmed segregation (grade carried), and posts per-store
// container counts to the channel-side crate ledger.
func createDispatch(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			FulfilmentDate string    `json:"fulfilmentDate"`
			DriverUserID   uuid.UUID `json:"driverUserId"`
			VehicleNumber  string    `json:"vehicleNumber"`
			Gate           string    `json:"gate"`
			Stores         []struct {
				StoreID uuid.UUID `json:"storeId"`
				Crates  int       `json:"crates"`
				Boxes   int       `json:"boxes"`
			} `json:"stores"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.DriverUserID == uuid.Nil || len(req.Stores) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "driverUserId and stores are required")
			return
		}
		// Free-text driver names cannot exist: the driver must be a profiled
		// user (FR-DSP-02); the vehicle number is mandatory (FR-DSP-03).
		// Trimmed, or a whitespace-only plate satisfies the check without
		// identifying a vehicle.
		req.VehicleNumber = strings.TrimSpace(req.VehicleNumber)
		if req.VehicleNumber == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "vehicleNumber is required on every dispatch")
			return
		}
		// Every gate scan is stamped with the trip's gate (FR-DSP-06 wants a
		// gate identifier on each scan), so an empty gate here silently makes
		// every later scan unattributable.
		req.Gate = strings.TrimSpace(req.Gate)
		if req.Gate == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "gate is required — every gate scan is stamped with it")
			return
		}
		if _, err := time.Parse("2006-01-02", req.FulfilmentDate); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "fulfilmentDate must be yyyy-mm-dd")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "dispatch failed")
			return
		}
		defer tx.Rollback(ctx)

		var isDriver bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM driver_profiles
			WHERE tenant_id = current_tenant() AND user_id = $1)`, req.DriverUserID).Scan(&isDriver); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "dispatch failed")
			return
		}
		if !isDriver {
			httpapi.WriteError(w, http.StatusBadRequest, "the driver must exist in the driver master (no free-text drivers)")
			return
		}

		dispatchID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO dispatches (tenant_id, id, fulfilment_date, driver_user_id, vehicle_number, gate, created_by)
			VALUES (current_tenant(), $1, $2::date, $3, $4, $5, $6)`,
			dispatchID, req.FulfilmentDate, req.DriverUserID, req.VehicleNumber, req.Gate, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "dispatch failed")
			return
		}

		totalLines := 0
		for _, s := range req.Stores {
			// Only segregation-complete stores are loadable (FR-DSP-04).
			var complete bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM segregation_completions
				WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date AND store_id = $2)`,
				req.FulfilmentDate, s.StoreID).Scan(&complete); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "dispatch failed")
				return
			}
			if !complete {
				httpapi.WriteError(w, http.StatusConflict, "store is not segregation-complete; complete it (or override there) first")
				return
			}

			tag, err := tx.Exec(ctx, `
				INSERT INTO dispatch_lines (tenant_id, id, dispatch_id, store_id, item_id, grade, qty, segregation_line_id)
				SELECT current_tenant(), gen_random_uuid(), $1, sl.store_id, sl.item_id, sl.grade,
				       COALESCE(sl.confirmed_qty, sl.packed_qty), sl.id
				FROM segregation_lines sl
				WHERE sl.tenant_id = current_tenant() AND sl.fulfilment_date = $2::date
				  AND sl.store_id = $3 AND sl.status = 'confirmed'
				  AND COALESCE(sl.confirmed_qty, sl.packed_qty) > 0
				  AND NOT EXISTS (SELECT 1 FROM dispatch_lines dl
				                  JOIN dispatches d2 ON d2.tenant_id = dl.tenant_id AND d2.id = dl.dispatch_id
				                  WHERE dl.tenant_id = sl.tenant_id AND dl.segregation_line_id = sl.id
				                    AND d2.status <> 'corrected')`,
				dispatchID, req.FulfilmentDate, s.StoreID)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "dispatch failed")
				return
			}
			totalLines += int(tag.RowsAffected())

			// Container counts per store to the channel-side ledger
			// (FR-DSP-05; only crates and insulated boxes exist, FR-CRT-08).
			for asset, count := range map[string]int{"crate": s.Crates, "insulated_box": s.Boxes} {
				if count <= 0 {
					continue
				}
				if err := ledger.Post(ctx, tx, ledger.Posting{
					Account: ledger.Account{Kind: ledger.CrateStore, Key: s.StoreID.String() + "/" + asset},
					Delta:   dec.FromInt(int64(count)),
					RefType: "dispatch", RefID: dispatchID.String(), CreatedBy: caller.UserID,
				}); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "dispatch failed")
					return
				}
			}
		}
		if totalLines == 0 {
			httpapi.WriteError(w, http.StatusConflict, "no undispatched confirmed segregation lines for the selected stores")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "dispatch failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": dispatchID, "lines": totalLines})
	}
}

// confirmDispatch writes dispatch movements out of the packed bucket at
// confirmation, not before (FR-DSP-07); confirmed dispatches are immutable
// except by audit-logged Admin correction (FR-DSP-09, B6 polish).
func confirmDispatch(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		dispatchID, err := uuid.Parse(chi.URLParam(r, "dispatchID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid dispatch id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		defer tx.Rollback(ctx)

		var status, ddate string
		if err := tx.QueryRow(ctx, `
			SELECT status, fulfilment_date::text FROM dispatches
			WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`, dispatchID).Scan(&status, &ddate); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "dispatch not found")
			return
		}
		if status != "draft" {
			httpapi.WriteError(w, http.StatusConflict, "dispatch is already confirmed")
			return
		}
		if closed, err := modules.DayClosed(ctx, tx, ddate); err != nil || closed {
			httpapi.WriteError(w, http.StatusConflict, "the day is closed; dispatches are locked (Admin may reopen)")
			return
		}

		// Every line is checked before the van leaves. Confirmation debits the
		// packed stock and is the point of no return, so a line nobody looked at
		// is the one thing that must not pass here.
		//
		// WHAT COUNTS AS CHECKED HAS CHANGED. It used to mean an admin ticking
		// each line in the office — while the driver was separately scanning the
		// same line at the gate, and the scan gated nothing at all. Two people
		// checking the same crate, only one of them holding it, and that was the
		// one who did not count. The gate scan is now the check: it happens with
		// the goods in hand, which is the only place a check means anything.
		//
		// A line with no scan can still go, but somebody has to say why — that
		// is what verified_at records now (see verify.go). A torn barcode must
		// not strand a van, and refusing outright would teach people to stop
		// scanning rather than to scan.
		var unchecked int
		if err := tx.QueryRow(ctx, `
			SELECT COUNT(*) FROM dispatch_lines
			WHERE tenant_id = current_tenant() AND dispatch_id = $1
			  AND jsonb_array_length(scans) = 0 AND verified_at IS NULL`,
			dispatchID).Scan(&unchecked); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		if unchecked > 0 {
			httpapi.WriteError(w, http.StatusConflict,
				itoa(unchecked)+" item(s) were never scanned at the gate — scan them, or send them unscanned with a reason")
			return
		}

		// base_uom rides along so a shortfall can be reported in the item's own
		// unit — a count-ordered item is short N pieces, not N kg, and the
		// caller has no other way to know which.
		rows, err := tx.Query(ctx, `
			SELECT dl.item_id, i.name_en, i.base_uom, trim_scale(SUM(dl.qty))::text
			FROM dispatch_lines dl
			JOIN items i ON i.tenant_id = dl.tenant_id AND i.id = dl.item_id
			WHERE dl.tenant_id = current_tenant() AND dl.dispatch_id = $1
			GROUP BY dl.item_id, i.name_en, i.base_uom`, dispatchID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		type mv struct {
			item uuid.UUID
			name string
			uom  string
			qty  dec.D
		}
		var moves []mv
		for rows.Next() {
			var m mv
			var qty string
			// 4 columns selected, 4 Scan targets — keep in lockstep.
			if err := rows.Scan(&m.item, &m.name, &m.uom, &qty); err != nil {
				rows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
				return
			}
			m.qty = dec.MustNew(qty)
			moves = append(moves, m)
		}
		rows.Close()

		// Ship what is packed, short the rest — a van is not grounded because
		// one item is a little short. For each item we cap the packed-stock
		// debit at what is actually on hand; when that is less than the trip
		// claims, the trip's lines for that item are reduced PROPORTIONALLY so
		// every store shares the shortfall, and the gap is reported back rather
		// than silently swallowed (the store's ordered-vs-delivered fill rate
		// then reflects it). The append-only ledger stays honest: nothing is
		// ever posted below zero.
		type shortfall struct {
			ItemID string `json:"itemId"`
			NameEn string `json:"nameEn"`
			// The item's base unit ('kg', 'piece', ...). The quantities below
			// are all in it, so the caller labels them rather than guessing.
			BaseUOM string `json:"baseUom"`
			Ordered string `json:"ordered"`
			Shipped string `json:"shipped"`
			Short   string `json:"short"`
		}
		shortfalls := []shortfall{}
		for _, m := range moves {
			avail, err := ledger.Balance(ctx, tx, ledger.Account{Kind: ledger.StockItem, Key: m.item.String() + "/P"})
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
				return
			}
			if avail.IsNegative() {
				avail = dec.Zero
			}
			ship := m.qty
			if avail.Cmp(m.qty) < 0 { // packed stock cannot cover the claim
				ship = dec.Qty(avail)
				if err := reduceDispatchLines(ctx, tx, dispatchID, m.item, m.qty, ship); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
					return
				}
				shortfalls = append(shortfalls, shortfall{
					ItemID: m.item.String(), NameEn: m.name, BaseUOM: m.uom,
					Ordered: m.qty.String(), Shipped: ship.String(),
					Short: dec.Qty(m.qty.Sub(ship)).String(),
				})
			}
			if ship.IsPositive() {
				if err := ledger.Post(ctx, tx, ledger.Posting{
					Account: ledger.Account{Kind: ledger.StockItem, Key: m.item.String() + "/P"},
					Delta:   ship.Neg(), RefType: "dispatch", RefID: dispatchID.String(), CreatedBy: caller.UserID,
				}); err != nil {
					// ship <= avail by construction, so a negative balance here
					// is a real fault, not the ordinary shortfall case.
					httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
					return
				}
			}
		}
		if _, err := tx.Exec(ctx, `
			UPDATE dispatches SET status = 'confirmed', confirmed_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`, dispatchID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "dispatch.confirmed", "dispatch", dispatchID.String(), nil, map[string]any{"status": "confirmed"}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "shortfalls": shortfalls})
	}
}

// proportionalSplit reduces each quantity by the same fraction ship/claimed so
// the parts sum to exactly `ship`. Rounding residue lands on the largest entry
// (the slice is expected ordered DESC), never taking any entry below zero. Kept
// pure so the fair-share arithmetic — the part that is easy to get subtly wrong
// — is tested without a database.
func proportionalSplit(qtys []dec.D, claimed, ship dec.D) []dec.D {
	out := make([]dec.D, len(qtys))
	if len(qtys) == 0 || claimed.IsZero() {
		return out
	}
	factor := ship.Div(claimed)
	running := dec.Zero
	for i, q := range qtys {
		out[i] = dec.Qty(q.Mul(factor))
		running = running.Add(out[i])
	}
	if diff := ship.Sub(running); !diff.IsZero() {
		out[0] = dec.Qty(out[0].Add(diff))
		if out[0].IsNegative() {
			out[0] = dec.Zero
		}
	}
	return out
}

// reduceDispatchLines scales an item's lines on a dispatch down to `ship`,
// splitting the shortfall proportionally across the stores so no single store
// is silently zeroed. Rounding residue is absorbed by the largest line, so the
// parts sum to exactly `ship` and the ledger debit matches what leaves.
func reduceDispatchLines(ctx context.Context, tx pgx.Tx, dispatchID, itemID uuid.UUID, claimed, ship dec.D) error {
	rows, err := tx.Query(ctx, `
		SELECT id, qty::text FROM dispatch_lines
		WHERE tenant_id = current_tenant() AND dispatch_id = $1 AND item_id = $2
		ORDER BY qty DESC, id`, dispatchID, itemID)
	if err != nil {
		return err
	}
	type line struct {
		id  uuid.UUID
		qty dec.D
	}
	var lines []line
	for rows.Next() {
		var l line
		var q string
		if err := rows.Scan(&l.id, &q); err != nil {
			rows.Close()
			return err
		}
		l.qty = dec.MustNew(q)
		lines = append(lines, l)
	}
	rows.Close()
	if claimed.IsZero() || len(lines) == 0 {
		return nil
	}

	qtys := make([]dec.D, len(lines))
	for i, l := range lines {
		qtys[i] = l.qty
	}
	newQty := proportionalSplit(qtys, claimed, ship)
	for i, l := range lines {
		if _, err := tx.Exec(ctx, `
			UPDATE dispatch_lines SET qty = $3
			WHERE tenant_id = current_tenant() AND id = $1 AND dispatch_id = $2`,
			l.id, dispatchID, newQty[i]); err != nil {
			return err
		}
	}
	return nil
}

type tripLine struct {
	ID        uuid.UUID `json:"id"`
	StoreID   uuid.UUID `json:"storeId"`
	StoreCode string    `json:"storeCode"`
	NameEn    string    `json:"nameEn"`
	NameHi    string    `json:"nameHi"`
	// The unit qty is in. Without it the trip and receiving screens printed a
	// hardcoded "kg" against counted produce.
	BaseUOM string `json:"baseUom"`
	Grade   string `json:"grade"`
	// What is on the truck for this store — the packed/dispatched quantity.
	Qty string `json:"qty"`
	// What the store ORDERED for the day (the indent/PO quantity, in the item's
	// own unit), and how much of it is short — ordered minus dispatched, never
	// below zero. Both let the trip screen show ordered vs sent at a glance.
	OrderedQty string `json:"orderedQty"`
	Shortage   string `json:"shortage"`
	// The item's category and the store's channel — the trip screen filters on
	// these, the same way the packing screens do.
	Category    string          `json:"category"`
	ChannelName *string         `json:"channelName"`
	Scans       json.RawMessage `json:"scans"` // gate scans captured on this line (FR-DSP-06)
	// True once a receiving has covered this line. Without it the app cannot
	// tell a delivered store from a pending one after the screen is reopened,
	// and offers "Record receiving" on goods already signed for.
	Received bool `json:"received"`
	// Set only when the line went WITHOUT a gate scan. Confirmation refuses a
	// trip holding a line that was neither scanned nor excused, so the reviewer
	// has to be able to see which ones those are — a gate whose unmet condition
	// is invisible is a dead end, not a check.
	VerifiedAt   *string `json:"verifiedAt"`
	VerifiedByID *string `json:"verifiedById"`
	// Why it travelled unscanned, in the words of whoever decided.
	VerifyReason *string `json:"verifyReason"`
}

// tripView is the driver's own trip (FR-DSP-08); OwnOnly restricts drivers to
// their own dispatches.
// dispatchReport is the day's ordered-vs-dispatched table, per item and store:
// what the store ordered (the indent, in the item's own unit), what went out on
// the trucks, and the shortage between them. Filterable by channel/category and
// sortable, and downloadable as Excel or PDF — the download carries whatever the
// filters are showing, so the sheet cannot disagree with the screen.
// saveTransportEntry records the manually-entered dispatched quantity and
// shortage for one item at one store on one day. An empty figure clears it back
// to blank rather than storing a zero.
func saveTransportEntry(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Date       string    `json:"date"`
			StoreID    uuid.UUID `json:"storeId"`
			ItemID     uuid.UUID `json:"itemId"`
			Dispatched string    `json:"dispatched"`
			Shortage   string    `json:"shortage"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil ||
			req.StoreID == uuid.Nil || req.ItemID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date, storeId and itemId are required")
			return
		}
		if _, err := time.Parse("2006-01-02", req.Date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
			return
		}
		// A quantity is never negative — a shortage is entered as a positive number.
		for name, v := range map[string]string{"dispatched": req.Dispatched, "shortage": req.Shortage} {
			if v == "" {
				continue
			}
			n, err := dec.New(v)
			if err != nil || n.IsNegative() {
				httpapi.WriteError(w, http.StatusBadRequest, name+" must be zero or more")
				return
			}
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "save failed")
			return
		}
		defer tx.Rollback(ctx)
		if _, err := tx.Exec(ctx, `
			INSERT INTO transport_entries (tenant_id, fulfilment_date, store_id, item_id, dispatched, shortage, updated_by, updated_at)
			VALUES (current_tenant(), $1::date, $2, $3, NULLIF($4, '')::numeric, NULLIF($5, '')::numeric, $6, now())
			ON CONFLICT (tenant_id, fulfilment_date, store_id, item_id) DO UPDATE SET
				dispatched = EXCLUDED.dispatched,
				shortage = EXCLUDED.shortage,
				updated_by = EXCLUDED.updated_by,
				updated_at = now()`,
			req.Date, req.StoreID, req.ItemID, req.Dispatched, req.Shortage, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "save failed; check the store and item")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "save failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

func dispatchReport(d modules.Deps) http.HandlerFunc {
	type reportRow struct {
		StoreID   uuid.UUID `json:"storeId"`
		ItemID    uuid.UUID `json:"itemId"`
		StoreCode string    `json:"storeCode"`
		ItemName  string    `json:"itemName"`
		Category  string    `json:"category"`
		Channel   string    `json:"channel"`
		BaseUOM   string    `json:"baseUom"`
		// What the store ordered (from the indent). Dispatched and shortage are
		// entered by hand on the Transport screen; blank until someone fills them.
		Ordered    string `json:"ordered"`
		Dispatched string `json:"dispatched"`
		Shortage   string `json:"shortage"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if _, err := time.Parse("2006-01-02", date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
			return
		}
		category := strings.TrimSpace(r.URL.Query().Get("category"))
		channel := strings.TrimSpace(r.URL.Query().Get("channel"))
		// Whitelisted so a sort key can never reach the SQL as untrusted text.
		order := "s.store_code, i.name_en"
		switch r.URL.Query().Get("sort") {
		case "az":
			order = "i.name_en"
		case "qty":
			order = "ordered DESC NULLS LAST, i.name_en"
		case "category":
			order = "i.category, i.name_en"
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "report failed")
			return
		}
		defer tx.Rollback(r.Context())
		// Base is the day's INDENT — every item each store ordered — so the
		// screen lists what should go out. Ordered comes from the PO (converted to
		// the item's unit). Dispatched pre-fills from what segregation confirmed
		// for that store+item (the quantities checked and edited on the
		// Segregation screen), and a manual Transport entry, when present, wins
		// over it. Shortage stays a manual figure, blank until typed.
		rows, err := tx.Query(r.Context(), `
			SELECT p.store_id, pl.item_id, s.store_code, i.name_en, i.category, COALESCE(ch.name, ''), i.base_uom,
			       trim_scale(SUM(to_item_unit(pl.base_qty, pl.purchase_uom, i.base_uom, i.uom_conversions)))::text AS ordered,
			       COALESCE(trim_scale(te.dispatched)::text, trim_scale(seg.qty)::text, ''),
			       COALESCE(trim_scale(te.shortage)::text, '')
			FROM po_lines pl
			JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
			JOIN indents ind ON ind.tenant_id = pl.tenant_id AND ind.id = p.indent_id
			                AND ind.status = 'active' AND ind.fulfilment_date = $1::date
			JOIN items i ON i.tenant_id = pl.tenant_id AND i.id = pl.item_id AND i.status = 'active'
			JOIN stores s ON s.tenant_id = pl.tenant_id AND s.id = p.store_id
			LEFT JOIN channels ch ON ch.tenant_id = s.tenant_id AND ch.id = s.channel_id
			LEFT JOIN transport_entries te ON te.tenant_id = pl.tenant_id AND te.fulfilment_date = $1::date
			                              AND te.store_id = p.store_id AND te.item_id = pl.item_id
			LEFT JOIN (
				SELECT sl.store_id, sl.item_id, SUM(COALESCE(sl.confirmed_qty, sl.packed_qty)) AS qty
				FROM segregation_lines sl
				WHERE sl.tenant_id = current_tenant() AND sl.fulfilment_date = $1::date
				GROUP BY sl.store_id, sl.item_id
			) seg ON seg.store_id = p.store_id AND seg.item_id = pl.item_id
			WHERE pl.tenant_id = current_tenant()
			  AND ($2 = '' OR i.category = $2)
			  AND ($3 = '' OR ch.name = $3)
			GROUP BY p.store_id, pl.item_id, s.store_code, i.name_en, i.category, ch.name, i.base_uom,
			         te.dispatched, te.shortage, seg.qty
			ORDER BY `+order, date, category, channel)
		if err != nil {
			log.Printf("dispatch report: %v", err)
			httpapi.WriteError(w, http.StatusInternalServerError, "report failed")
			return
		}
		defer rows.Close()
		out := []reportRow{}
		for rows.Next() {
			var x reportRow
			if err := rows.Scan(&x.StoreID, &x.ItemID, &x.StoreCode, &x.ItemName, &x.Category, &x.Channel, &x.BaseUOM,
				&x.Ordered, &x.Dispatched, &x.Shortage); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "report failed")
				return
			}
			out = append(out, x)
		}
		if err := rows.Err(); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "report failed")
			return
		}

		headers := []string{"Store", "Item", "Category", "Channel", "Ordered", "Dispatched", "Shortage"}
		xrows := make([][]string, 0, len(out))
		for _, x := range out {
			xrows = append(xrows, []string{
				x.StoreCode, x.ItemName, x.Category, x.Channel,
				x.Ordered + " " + x.BaseUOM, x.Dispatched + " " + x.BaseUOM, x.Shortage + " " + x.BaseUOM,
			})
		}
		switch export.Wanted(r) {
		case export.XLSX:
			export.WriteXLSX(w, "dispatch", export.Label(), headers, xrows)
			return
		case export.PDF:
			export.WritePDF(w, "Dispatch — ordered vs sent", export.Label(), headers, xrows)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"rows": out})
	}
}

func tripView(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		dispatchID, err := uuid.Parse(chi.URLParam(r, "dispatchID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid dispatch id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ownFilter := uuid.Nil
		if httpapi.OwnOnly(r.Context()) {
			ownFilter = caller.UserID
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "trip failed")
			return
		}
		defer tx.Rollback(r.Context())

		var vehicle, status string
		// NOT ::text — a Postgres timestamp literal ("2026-08-06 14:29:04.22466+00")
		// has a space where RFC3339 wants a T, and JS Date cannot parse it. The
		// phone's formatClock fell back to printing it verbatim, so a driver saw
		// the raw column value where the time of day should be. Scanning into
		// time.Time makes Go marshal RFC3339, which every client can read.
		var departedAt, returnedAt *time.Time
		if err := tx.QueryRow(r.Context(), `
			SELECT vehicle_number, status, departed_at, returned_at FROM dispatches
			WHERE tenant_id = current_tenant() AND id = $1
			  AND ($2 = '00000000-0000-0000-0000-000000000000'::uuid OR driver_user_id = $2)`,
			dispatchID, ownFilter).Scan(&vehicle, &status, &departedAt, &returnedAt); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "trip not found")
			return
		}
		rows, err := tx.Query(r.Context(), `
			SELECT l.id, l.store_id, s.store_code, i.name_en, i.name_hi, i.base_uom, l.grade, trim_scale(l.qty)::text, l.scans,
			       EXISTS (SELECT 1 FROM receiving_lines rl
			               WHERE rl.tenant_id = l.tenant_id AND rl.dispatch_line_id = l.id) AS received,
			       l.verified_at::text, l.verified_by::text, l.verify_reason,
			       i.category, ch.name,
			       -- What the store ordered for the day, in the item's own unit.
			       -- to_item_unit converts each PO line's purchase_uom to base_uom;
			       -- an unconvertible unit drops out rather than being miscounted.
			       trim_scale(COALESCE((
			           SELECT SUM(to_item_unit(pl.base_qty, pl.purchase_uom, i.base_uom, i.uom_conversions))
			           FROM po_lines pl
			           JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
			           JOIN indents ind ON ind.tenant_id = pl.tenant_id AND ind.id = p.indent_id AND ind.status = 'active'
			           JOIN dispatches d ON d.tenant_id = l.tenant_id AND d.id = l.dispatch_id
			           WHERE pl.tenant_id = l.tenant_id AND pl.item_id = l.item_id
			             AND p.store_id = l.store_id AND ind.fulfilment_date = d.fulfilment_date
			       ), 0))::text AS ordered_qty
			FROM dispatch_lines l
			JOIN stores s ON s.tenant_id = l.tenant_id AND s.id = l.store_id
			JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			LEFT JOIN channels ch ON ch.tenant_id = s.tenant_id AND ch.id = s.channel_id
			WHERE l.tenant_id = current_tenant() AND l.dispatch_id = $1
			ORDER BY s.store_code, i.name_en`, dispatchID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "trip failed")
			return
		}
		defer rows.Close()
		lines := []tripLine{}
		for rows.Next() {
			var l tripLine
			// 16 cols / 16 scans.
			if err := rows.Scan(&l.ID, &l.StoreID, &l.StoreCode, &l.NameEn, &l.NameHi, &l.BaseUOM, &l.Grade, &l.Qty,
				&l.Scans, &l.Received, &l.VerifiedAt, &l.VerifiedByID, &l.VerifyReason,
				&l.Category, &l.ChannelName, &l.OrderedQty); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "trip failed")
				return
			}
			// Shortage = ordered − dispatched, never negative (sending more than
			// ordered is not a shortage). Both are already in the item's own unit.
			ordered, e1 := dec.New(l.OrderedQty)
			sent, e2 := dec.New(l.Qty)
			if e1 == nil && e2 == nil {
				if short := ordered.Sub(sent); short.IsPositive() {
					l.Shortage = dec.Qty(short).String()
				} else {
					l.Shortage = "0"
				}
			} else {
				l.Shortage = "0"
			}
			lines = append(lines, l)
		}
		// FR-DSP-06: a gate scan stores driverId/scannedBy as user ids, which are
		// unreadable in a review screen. Resolve every id the scans mention to a
		// name once, here, rather than making the client fetch users it may not
		// be allowed to list.
		people := map[string]string{}
		prows, err := tx.Query(r.Context(), `
			SELECT u.id::text, u.name FROM users u
			WHERE u.tenant_id = current_tenant() AND u.id::text IN (
				SELECT DISTINCT v
				FROM dispatch_lines dl,
				     LATERAL jsonb_array_elements(dl.scans) sc,
				     LATERAL (VALUES (sc->>'driverId'), (sc->>'scannedBy')) AS t(v)
				WHERE dl.tenant_id = current_tenant() AND dl.dispatch_id = $1
				  AND v IS NOT NULL AND v <> ''
				UNION
				-- Request #8: who ticked each line, for the same reason the scan
				-- ids are resolved here — "verified by 4f3a-…" is not a review.
				SELECT dl.verified_by::text
				FROM dispatch_lines dl
				WHERE dl.tenant_id = current_tenant() AND dl.dispatch_id = $1
				  AND dl.verified_by IS NOT NULL
			)`, dispatchID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "trip failed")
			return
		}
		for prows.Next() {
			var id, name string
			if err := prows.Scan(&id, &name); err != nil {
				prows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "trip failed")
				return
			}
			people[id] = name
		}
		prows.Close()

		// FR-DSP-08: the driver's trip must show container counts per store, and
		// must do so OFFLINE — so they have to travel with the trip payload
		// rather than be fetched separately. createDispatch posts them to the
		// channel-side crate ledger, so read them back from this dispatch's own
		// postings; nothing else records them per store.
		type container struct {
			StoreID   uuid.UUID `json:"storeId"`
			StoreCode string    `json:"storeCode"`
			AssetType string    `json:"assetType"`
			Count     int       `json:"count"`
		}
		containers := []container{}
		crows, err := tx.Query(r.Context(), `
			SELECT split_part(e.key, '/', 1)::uuid, st.store_code,
			       split_part(e.key, '/', 2), SUM(e.delta)::int
			FROM ledger_entries e
			JOIN stores st ON st.tenant_id = e.tenant_id
			              AND st.id::text = split_part(e.key, '/', 1)
			WHERE e.tenant_id = current_tenant() AND e.kind = 'crate_store'
			  AND e.ref_type = 'dispatch' AND e.ref_id = $1
			GROUP BY 1, 2, 3
			HAVING SUM(e.delta) <> 0
			ORDER BY st.store_code, 3`, dispatchID.String())
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "trip failed")
			return
		}
		defer crows.Close()
		for crows.Next() {
			var c container
			// Swallowing this would hand the driver an empty container list,
			// which reads as "nothing to carry back" rather than as an error.
			if err := crows.Scan(&c.StoreID, &c.StoreCode, &c.AssetType, &c.Count); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "trip failed")
				return
			}
			containers = append(containers, c)
		}

		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"vehicleNumber": vehicle, "status": status, "lines": lines,
			"containers": containers, "people": people,
			"departedAt": departedAt, "returnedAt": returnedAt,
		})
	}
}

func listDispatches(d modules.Deps) http.HandlerFunc {
	type dispatch struct {
		ID         uuid.UUID `json:"id"`
		Date       string    `json:"fulfilmentDate"`
		DriverName string    `json:"driverName"`
		DriverID   uuid.UUID `json:"driverUserId"`
		// The trips view needs the driver reachable and the load quantified:
		// phone, the stores on the trip, the total quantity and the containers.
		DriverPhone string   `json:"driverPhone"`
		Vehicle     string   `json:"vehicleNumber"`
		Status      string   `json:"status"`
		Lines       int      `json:"lines"`
		Stores      []string `json:"stores"`
		TotalQty    string   `json:"totalQty"`
		Crates      int      `json:"crates"`
		Boxes       int      `json:"boxes"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		f := modules.ParseDateFilter(r)
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ownFilter := uuid.Nil
		if httpapi.OwnOnly(r.Context()) {
			ownFilter = caller.UserID
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
			return
		}
		defer tx.Rollback(r.Context())
		// Crates and insulated boxes are posted to the crate ledger at dispatch
		// time (see createDispatch), keyed by store+asset and tagged with the
		// dispatch as ref — so they are summed back from there per trip.
		rows, err := tx.Query(r.Context(), `
			SELECT dsp.id, dsp.fulfilment_date::text, u.name, dsp.driver_user_id, COALESCE(u.phone, ''),
			       dsp.vehicle_number, dsp.status,
			       (SELECT COUNT(*) FROM dispatch_lines l
			        WHERE l.tenant_id = dsp.tenant_id AND l.dispatch_id = dsp.id),
			       COALESCE((SELECT trim_scale(SUM(l.qty))::text FROM dispatch_lines l
			                 WHERE l.tenant_id = dsp.tenant_id AND l.dispatch_id = dsp.id), '0'),
			       COALESCE((SELECT array_agg(DISTINCT s.store_code ORDER BY s.store_code)
			                 FROM dispatch_lines l
			                 JOIN stores s ON s.tenant_id = l.tenant_id AND s.id = l.store_id
			                 WHERE l.tenant_id = dsp.tenant_id AND l.dispatch_id = dsp.id), '{}'::text[]),
			       COALESCE((SELECT SUM(le.delta)::int FROM ledger_entries le
			                 WHERE le.tenant_id = dsp.tenant_id AND le.ref_type = 'dispatch'
			                   AND le.ref_id = dsp.id::text AND le.kind = 'crate_store'
			                   AND le.key LIKE '%/crate'), 0),
			       COALESCE((SELECT SUM(le.delta)::int FROM ledger_entries le
			                 WHERE le.tenant_id = dsp.tenant_id AND le.ref_type = 'dispatch'
			                   AND le.ref_id = dsp.id::text AND le.kind = 'crate_store'
			                   AND le.key LIKE '%/insulated_box'), 0)
			FROM dispatches dsp
			JOIN users u ON u.tenant_id = dsp.tenant_id AND u.id = dsp.driver_user_id
			WHERE dsp.tenant_id = current_tenant()
			  AND ($1 = '' OR dsp.fulfilment_date >= $1::date)
			  AND ($2 = '' OR dsp.fulfilment_date <= $2::date)
			  AND ($3 = '00000000-0000-0000-0000-000000000000'::uuid OR dsp.driver_user_id = $3)
			ORDER BY dsp.fulfilment_date DESC, dsp.created_at`, f.From, f.To, ownFilter)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
			return
		}
		defer rows.Close()
		out := []dispatch{}
		for rows.Next() {
			var dp dispatch
			if err := rows.Scan(&dp.ID, &dp.Date, &dp.DriverName, &dp.DriverID, &dp.DriverPhone,
				&dp.Vehicle, &dp.Status, &dp.Lines, &dp.TotalQty, &dp.Stores, &dp.Crates, &dp.Boxes); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
				return
			}
			out = append(out, dp)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"dispatches": out})
	}
}

// deleteDriver removes a driver's profile — the licence, address and KYC media
// that make them assignable to a trip. It does NOT touch the user account:
// employment is managed in M16, and a driver who has driven for us must remain
// on their past dispatches.
//
// Mirrors the vendor rule (FR-VND-10): a profile with history cannot be
// deleted, because the trips reference the driver and the audit trail has to
// stay legible. In that case the caller is told to deactivate the user
// instead, which removes them from the picker while preserving history.
func deleteDriver(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		userID, err := uuid.Parse(chi.URLParam(r, "userID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid driver id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver removal failed")
			return
		}
		defer tx.Rollback(ctx)

		var name string
		if err := tx.QueryRow(ctx, `
			SELECT u.name FROM driver_profiles p
			JOIN users u ON u.tenant_id = p.tenant_id AND u.id = p.user_id
			WHERE p.tenant_id = current_tenant() AND p.user_id = $1`, userID).Scan(&name); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "driver profile not found")
			return
		}

		var trips int
		if err := tx.QueryRow(ctx, `
			SELECT COUNT(*) FROM dispatches
			WHERE tenant_id = current_tenant() AND driver_user_id = $1`, userID).Scan(&trips); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver removal failed")
			return
		}
		if trips > 0 {
			httpapi.WriteError(w, http.StatusConflict,
				name+" has driven "+strconv.Itoa(trips)+" trip(s); the licence stays on file for those records. "+
					"Deactivate the user under Users & roles to stop assigning them.")
			return
		}

		if _, err := tx.Exec(ctx, `
			DELETE FROM driver_profiles WHERE tenant_id = current_tenant() AND user_id = $1`,
			userID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver removal failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "driver.profile_removed", "driver", userID.String(),
			map[string]any{"name": name}, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver removal failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "driver removal failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}
