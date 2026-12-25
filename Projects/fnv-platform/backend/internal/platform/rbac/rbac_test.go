package rbac

import (
	"encoding/json"
	"testing"
)

func TestCheckMatrixHeadlines(t *testing.T) {
	roles := CoreRoles()

	// Packer calling khata API: denied (VND absent -> None).
	if d := Check(roles[RolePacker].Level(VND), Read, false); d.Allowed {
		t.Fatal("packer must not read khata")
	}
	// Driver calling imports API: denied.
	if d := Check(roles[RoleDriver].Level(IND), Read, false); d.Allowed {
		t.Fatal("driver must not read imports")
	}
	// Supervisor calling user management: denied.
	if d := Check(roles[RoleSupervisor].Level(USR), Read, false); d.Allowed {
		t.Fatal("supervisor must not access user management")
	}
	// Supervisor writing a purchase entry: allowed.
	if d := Check(roles[RoleSupervisor].Level(PUR), Write, false); !d.Allowed {
		t.Fatal("supervisor must write purchases")
	}
	// Admin full everywhere, including CRM.
	for _, m := range AllModules() {
		if d := Check(roles[RoleAdmin].Level(m), Full, false); !d.Allowed {
			t.Fatalf("admin must be full on %s", m)
		}
	}
}

func TestWriteOwnSemantics(t *testing.T) {
	packer := CoreRoles()[RolePacker]

	// Packer writing own work order: allowed, own-scoped.
	d := Check(packer.Level(PCK), Write, true)
	if !d.Allowed || !d.OwnOnly {
		t.Fatalf("packer on own work order: got %+v", d)
	}
	// Packer writing another packer's work order: denied (FR-PCK-11).
	if d := Check(packer.Level(PCK), Write, false); d.Allowed {
		t.Fatal("packer must not write another packer's work order")
	}
	// Packer reading work orders: allowed but own-only.
	d = Check(packer.Level(PCK), Read, false)
	if !d.Allowed || !d.OwnOnly {
		t.Fatalf("packer read must be own-scoped: got %+v", d)
	}
}

func TestLevelJSONRoundTrip(t *testing.T) {
	perms := Permissions{PCK: WriteOwn, VND: Full}
	raw, err := json.Marshal(perms)
	if err != nil {
		t.Fatal(err)
	}
	var back Permissions
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	if back[PCK] != WriteOwn || back[VND] != Full {
		t.Fatalf("round trip mismatch: %+v", back)
	}
	var bad Permissions
	if err := json.Unmarshal([]byte(`{"PCK":"root"}`), &bad); err == nil {
		t.Fatal("unknown level must fail to parse")
	}
}
