// Package rbac implements the permission engine: five ordered levels per
// module (FR-USR-03), four immutable core roles seeded from the SRS Section
// 4.2 matrix (FR-USR-02), enforced server-side on every route (FR-USR-04,
// FR-NFR-08) via the httpapi registrar's route manifest.
package rbac

import (
	"context"
	"encoding/json"
	"fmt"
)

type Level int

const (
	None Level = iota
	Read
	WriteOwn
	Write
	Full
)

var levelNames = map[Level]string{
	None: "none", Read: "read", WriteOwn: "write_own", Write: "write", Full: "full",
}

var levelValues = map[string]Level{
	"none": None, "read": Read, "write_own": WriteOwn, "write": Write, "full": Full,
}

func (l Level) String() string { return levelNames[l] }

func (l Level) MarshalJSON() ([]byte, error) { return json.Marshal(l.String()) }

func (l *Level) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return err
	}
	v, ok := levelValues[s]
	if !ok {
		return fmt.Errorf("rbac: unknown permission level %q", s)
	}
	*l = v
	return nil
}

// Module codes. These match the SRS module identifiers and are the keys of
// every role's permission map.
const (
	ITM = "ITM" // M1  Item and Catalog Master
	CHN = "CHN" // M2  Channel and Store Master
	VND = "VND" // M3  Vendor Management and Khata
	IND = "IND" // M4  Indent and PO Import
	PUR = "PUR" // M5  Purchase Planning and Procurement
	STK = "STK" // M6  Stock-In and Inventory
	GRD = "GRD" // M7  Grading and Quality
	CRT = "CRT" // M8  Crate and Asset Management
	PCK = "PCK" // M9  Work Orders, Packing and Wastage
	BAR = "BAR" // M10 Barcode and Label Printing
	SEG = "SEG" // M11 Store-wise Segregation
	DSP = "DSP" // M12 Dispatch and Drivers
	RTV = "RTV" // M13 Receivings, Returns and Loss
	INV = "INV" // M14 Invoicing
	ANL = "ANL" // M15 Analytics and Reports
	USR = "USR" // M16 Users, Roles and Permissions
	TEN = "TEN" // M17 Multi-tenant and White-label
	CRM = "CRM" // M18 Contacts, Notes and Reminders
)

func AllModules() []string {
	return []string{ITM, CHN, VND, IND, PUR, STK, GRD, CRT, PCK, BAR, SEG, DSP, RTV, INV, ANL, USR, TEN, CRM}
}

// Permissions maps module code -> level. Missing modules mean None.
type Permissions map[string]Level

func (p Permissions) Level(module string) Level { return p[module] }

// Core role names. Their permission sets are fixed (FR-USR-02).
const (
	RoleAdmin      = "Admin"
	RoleSupervisor = "Supervisor"
	RolePacker     = "Packer"
	RoleDriver     = "Driver"
	// The person at goods-in. Deliberately narrow: receive deliveries, and see
	// what was ordered and from whom. It cannot grade, pack, dispatch, or decide
	// the tickets it raises — deciding is STK Full, which only the Admin holds.
	RoleGatekeeper = "Gatekeeper"
)

// CoreRoles transcribes the SRS Section 4.2 matrix. The automated permission
// sweep (testsuites.TestPermissionSweep) drives every registered route as each
// core role and diffs the live 403/allow outcome against this table, so any
// edit here is deliberately visible in review.
func CoreRoles() map[string]Permissions {
	admin := Permissions{}
	for _, m := range AllModules() {
		admin[m] = Full
	}
	return map[string]Permissions{
		RoleAdmin: admin,
		RoleSupervisor: {
			ITM: Read, CHN: Read, VND: Read, IND: Read,
			PUR: Write, STK: Write, GRD: Write, CRT: Write,
			PCK: Full, BAR: Write, SEG: Full, DSP: Write, RTV: Write,
			INV: Read, ANL: Read,
			// USR, TEN, CRM: none
		},
		RolePacker: {
			ITM: Read, STK: Read,
			PCK: WriteOwn, BAR: WriteOwn, SEG: Read,
		},
		RoleDriver: {
			CHN: Read, CRT: Write, SEG: Read,
			DSP: WriteOwn, RTV: WriteOwn,
		},
		RoleGatekeeper: {
			ITM: Read, VND: Read, PUR: Read,
			STK: Write,
			// Goods come back through the same gate they left by. When a van
			// returns carrying stock a store rejected, the gatekeeper is the
			// person standing there — so re-inspecting it, good against waste,
			// belongs to them. Migration 0042 grants the same on tenants that
			// already exist, since this map only seeds new ones.
			RTV: Write,
		},
	}
}

// OwnershipFn reports whether the requesting user owns the target resource
// (Packer on their work order, Driver on their trip). Routes requiring Write
// declare one so WriteOwn roles can pass on their own records.
type OwnershipFn func(ctx context.Context) (bool, error)

// Decision is the outcome of a permission check. OwnOnly tells list handlers
// to filter to the caller's own records (a WriteOwn/read-own role reading a
// collection sees only its slice).
type Decision struct {
	Allowed bool
	OwnOnly bool
}

// Check evaluates a role's level for a module against a route's requirement.
//   - need Read:  any level >= Read passes; WriteOwn passes with OwnOnly set.
//   - need Write: Write or Full passes; WriteOwn passes only when the caller
//     owns the resource (isOwner), and stays scoped to own records.
//   - need Full:  only Full passes.
func Check(have Level, need Level, isOwner bool) Decision {
	switch need {
	case Read:
		if have == WriteOwn {
			return Decision{Allowed: true, OwnOnly: true}
		}
		return Decision{Allowed: have >= Read}
	case Write:
		if have >= Write {
			return Decision{Allowed: true}
		}
		if have == WriteOwn {
			return Decision{Allowed: isOwner, OwnOnly: true}
		}
		return Decision{}
	case Full:
		return Decision{Allowed: have == Full}
	case None:
		return Decision{Allowed: true}
	default:
		return Decision{}
	}
}
