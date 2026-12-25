package testsuites

// Ownership sweep — the companion to TestPermissionSweep (TC-USR-04).
//
// The permission sweep asks "did this role get 403 or not". It deliberately
// drives every route with a random UUID the caller does not own, so it can
// never see what a 200 CONTAINS. Three production leaks slipped through that
// blind spot, all the same shape: a route declares Need: Read, rbac.Check
// resolves a WriteOwn role to {Allowed: true, OwnOnly: true}, and the handler
// never reads OwnOnly — so a Packer read every packer's evidence and a Driver
// read every driver's phone, licence number, home address and KYC photo ids.
//
// TestOwnScopedReadsAreClassified closes the blind spot at the class level: any
// route a WriteOwn role can READ must be listed below with a deliberate
// verdict. A new route that forgets to filter fails the build until someone
// classifies it, rather than shipping and being found by audit.

import (
	"net/http"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// ownScopeVerdict records why a WriteOwn-readable route is safe.
type ownScopeVerdict int

const (
	// ownFiltered: the handler applies the OwnOnly decision, so the caller sees
	// only their own rows. The leak-assertion tests below prove the ones that
	// carry personal or per-worker data.
	ownFiltered ownScopeVerdict = iota
	// sharedByDesign: the rows are not owned by anyone — reference data or the
	// shared day's work every operator needs to do their job. Reading it is the
	// point of the route.
	sharedByDesign
	// ownedByPath: the row is identified by a path parameter and the route
	// declares an Owner func, so the middleware denies a non-owner before the
	// handler runs. Ownership is enforced by rbac, not by a query predicate.
	ownedByPath
)

// ownScopedReads classifies every GET route reachable by a WriteOwn role.
// Keyed by chi pattern. Adding a route without adding it here fails the test.
var ownScopedReads = map[string]ownScopeVerdict{
	// --- own-filtered: personal or per-worker data -------------------------
	// Each of these carries rows attributable to one person, so the handler
	// must honour OwnOnly. The leak assertions below prove the first two.
	"/packing/evidence": ownFiltered, // USR-04 leak: every packer's records
	"/drivers":          ownFiltered, // DSP-01 leak: phone, licence, address, KYC
	"/work-orders":      ownFiltered, // a packer sees only their own allotment

	// --- owned via a path parameter + Owner func ---------------------------
	// The row is named in the path and the route declares an Owner, so the
	// middleware denies a non-owner before the handler runs.
	"/work-order-lines/{lineID}/label":      ownedByPath,
	"/work-order-lines/{lineID}/print-jobs": ownedByPath,
	"/dispatches/{dispatchID}/trip":         ownedByPath,

	// --- shared by design --------------------------------------------------
	// The day's operational picture. None of these rows belong to a person,
	// and an operator cannot do the job without seeing them.
	"/dispatches":                  sharedByDesign, // the day's trips
	"/dispatches/{dispatchID}/rtv": sharedByDesign, // returns on a trip
	"/dispatches/report":           sharedByDesign, // ordered vs dispatched per store, no personal data
	"/loss":                        sharedByDesign, // day loss totals, no personal data
}

// TestOwnScopedReadsAreClassified fails when a GET route that a WriteOwn role
// can read has no deliberate verdict. It is a triage gate, not a proof: the
// point is that nobody can add such a route without deciding what a Packer or
// Driver is allowed to see through it.
func TestOwnScopedReadsAreClassified(t *testing.T) {
	e := newEnv(t)
	core := rbac.CoreRoles()

	// The two WriteOwn-holding core roles; these are the tokens that resolve to
	// {Allowed: true, OwnOnly: true} on a Read route.
	writeOwnRoles := []string{rbac.RolePacker, rbac.RoleDriver}

	checked, unclassified := 0, 0
	for _, rt := range e.manifest {
		if rt.Public || rt.Method != http.MethodGet {
			continue
		}
		ownScoped := false
		for _, role := range writeOwnRoles {
			have := core[role].Level(rt.Module)
			if have != rbac.WriteOwn {
				continue
			}
			if d := rbac.Check(have, rt.Need, false); d.Allowed && d.OwnOnly {
				ownScoped = true
			}
		}
		if !ownScoped {
			continue
		}
		checked++
		if _, ok := ownScopedReads[rt.Pattern]; !ok {
			unclassified++
			t.Errorf(`GET %s is readable by a WriteOwn role but is not classified in ownScopedReads.
	rbac.Check returns OwnOnly=true for it, which the handler must either honour
	(filter to the caller's rows) or the route must need more than WriteOwn.
	Decide which, then add it to ownScopedReads with the matching verdict.`, rt.Pattern)
		}
	}
	if checked == 0 {
		t.Fatal("sweep found no own-scoped read routes — the manifest or rbac wiring changed shape")
	}
	t.Logf("ownership sweep: %d WriteOwn-readable GET routes, %d unclassified", checked, unclassified)
}

// TestPackingEvidenceIsOwnScoped is the leak assertion for USR-04: a Packer
// must not read another packer's wastage/shortage records, reason codes or
// evidence media ids.
//
// Seeding two packers' evidence needs a full stock-in -> grade -> work-order ->
// pack chain, so this asserts over whatever the tenant holds and SKIPS when
// there is nothing to check, rather than passing vacuously and reading as
// proof. The classification gate above is what guarantees the route stays
// triaged; b4_midday exercises the packing chain end to end.
func TestPackingEvidenceIsOwnScoped(t *testing.T) {
	e := newEnv(t)

	rec, body := e.call(t, rbac.RolePacker, http.MethodGet, "/packing/evidence", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("packer reading own evidence: got %d, want 200", rec.Code)
	}

	// The rows carry the packer's NAME, so compare against the caller's own.
	_, me := e.call(t, rbac.RolePacker, http.MethodGet, "/me", nil, "")
	myName, _ := me["user"].(map[string]any)["name"].(string)
	if myName == "" {
		t.Fatal("/me returned no name for the packer")
	}

	rows, _ := body["records"].([]any)
	if rows == nil {
		rows, _ = body["evidence"].([]any)
	}
	if len(rows) == 0 {
		t.Skip("no packing evidence in this tenant — nothing to leak, so this assertion would be vacuous")
	}
	for _, r := range rows {
		row, ok := r.(map[string]any)
		if !ok {
			continue
		}
		if name, ok := row["packer"].(string); ok && name != "" && name != myName {
			t.Errorf("packer %q read an evidence row belonging to %q — own-scope filter not applied", myName, name)
		}
	}
}

// TestDriverListIsOwnScoped is the leak assertion for DSP-01: a Driver must not
// read another driver's phone, licence number, address or KYC media ids.
//
// It seeds TWO profiles first. Asserting over whatever happens to be in the
// tenant would pass vacuously on an empty list — the assertion must have
// something to catch, or it only tests itself. (Verified by re-introducing the
// bug: without the seed the test still passed.)
func TestDriverListIsOwnScoped(t *testing.T) {
	e := newEnv(t)

	driverID := e.userID(t, rbac.RoleDriver)
	otherID := e.userID(t, rbac.RoleSupervisor)
	for _, id := range []string{driverID, otherID} {
		rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/drivers", map[string]any{
			"userId":        id,
			"licenseNumber": "LIC-" + id[:8],
			"licenseExpiry": "2030-01-01",
			"address":       "12 Test Street",
		}, uuid.NewString())
		if rec.Code != http.StatusOK {
			t.Fatalf("seeding a driver profile for %s: got %d, want 200", id, rec.Code)
		}
	}

	// Admin must see both, or the leak has nothing to expose and a pass below
	// would be meaningless.
	_, adminBody := e.call(t, rbac.RoleAdmin, http.MethodGet, "/drivers", nil, "")
	adminRows, _ := adminBody["drivers"].([]any)
	if len(adminRows) < 2 {
		t.Fatalf("seed failed: admin sees %d driver profiles, need >= 2 for this test to mean anything", len(adminRows))
	}

	rec, body := e.call(t, rbac.RoleDriver, http.MethodGet, "/drivers", nil, "")
	if rec.Code == http.StatusForbidden {
		return // a stricter gate than own-scoping is also a correct answer
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("driver reading the driver list: got %d, want 200 or 403", rec.Code)
	}
	drivers, _ := body["drivers"].([]any)
	if len(drivers) == 0 {
		t.Fatal("driver saw no profiles at all, not even their own — the own-filter is too strict")
	}
	for _, d := range drivers {
		row, ok := d.(map[string]any)
		if !ok {
			continue
		}
		if id, _ := row["userId"].(string); id != driverID {
			t.Errorf("driver read another driver's profile (userId %s) — phone/licence/address/KYC leaked", id)
		}
	}
}

// TestExpiringDriversDeniesDriver is the leak assertion for the licence-expiry
// alert: it lists other people's phone and licence numbers, so it is a
// supervisor/admin surface and a Driver must be denied outright.
func TestExpiringDriversDeniesDriver(t *testing.T) {
	e := newEnv(t)

	rec, _ := e.call(t, rbac.RoleDriver, http.MethodGet, "/drivers/expiring", nil, "")
	if rec.Code != http.StatusForbidden {
		t.Errorf("driver reading /drivers/expiring: got %d, want 403 — the alert carries other drivers' phone and licence numbers", rec.Code)
	}
	// The people who act on the alert must still reach it.
	for _, role := range []string{rbac.RoleAdmin, rbac.RoleSupervisor} {
		rec, _ := e.call(t, role, http.MethodGet, "/drivers/expiring", nil, "")
		if rec.Code != http.StatusOK {
			t.Errorf("%s reading /drivers/expiring: got %d, want 200", role, rec.Code)
		}
	}
}
