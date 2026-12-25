package pur

import "testing"

func row(name, group, unit, required, ordered, purchased, onHand, onHandUom string) progressRow {
	return progressRow{
		NameEn: name, NameHi: name, BuyGroup: group, BaseUom: unit,
		Required: required, Ordered: ordered, Purchased: purchased,
		OnHand: onHand, OnHandUom: onHandUom,
	}
}

// The reported problem: one sack of baby potatoes appearing as two errands.
func TestSkusOfOneProductBecomeOneLineToBuy(t *testing.T) {
	out := mergeBuyGroups([]progressRow{
		row("Baby Potato 300 gm", "Baby Potato", "kg", "6", "6", "1", "2", "kg"),
		row("Baby Potato 500 gm", "Baby Potato", "kg", "4", "4", "0", "3", "kg"),
	})
	if len(out) != 1 {
		t.Fatalf("expected one line to buy, got %d", len(out))
	}
	g := out[0]
	if g.NameEn != "Baby Potato" {
		t.Errorf("a merged line must carry the group's name, got %q", g.NameEn)
	}
	if g.Required != "10" || g.Ordered != "10" || g.Purchased != "1" || g.OnHand != "5" {
		t.Errorf("figures should be summed across the SKUs: required=%s ordered=%s purchased=%s onHand=%s",
			g.Required, g.Ordered, g.Purchased, g.OnHand)
	}
	if g.MemberCount != 2 {
		t.Errorf("the line stands for 2 SKUs, reported %d", g.MemberCount)
	}
}

// Ungrouped items are the overwhelming majority and must be untouched.
func TestUngroupedItemsPassThrough(t *testing.T) {
	in := []progressRow{
		row("Okra", "", "kg", "5", "5", "0", "0", "kg"),
		row("Tomato", "", "kg", "8", "8", "2", "1", "kg"),
	}
	out := mergeBuyGroups(in)
	if len(out) != 2 {
		t.Fatalf("ungrouped rows must not merge, got %d", len(out))
	}
	if out[0].NameEn != "Okra" || out[1].NameEn != "Tomato" {
		t.Errorf("order and names must survive: %q, %q", out[0].NameEn, out[1].NameEn)
	}
	if out[0].MemberCount != 0 {
		t.Errorf("a plain item stands for no group, got MemberCount=%d", out[0].MemberCount)
	}
}

// Kilos and pieces cannot be added. A group whose members are bought in
// different units must stay as separate lines, or the buyer is handed a total
// that means nothing — the same rule the per-unit buying list already follows.
func TestUnitsAreNeverAddedTogether(t *testing.T) {
	out := mergeBuyGroups([]progressRow{
		row("Lemon 3.0Units", "Lemon", "piece", "30", "30", "0", "0", "piece"),
		row("Lemon 6 pcs", "Lemon", "piece", "12", "12", "0", "0", "piece"),
		row("Lemon loose", "Lemon", "kg", "4", "4", "0", "0", "kg"),
	})
	if len(out) != 2 {
		t.Fatalf("expected one line per unit, got %d", len(out))
	}
	var piece, kg *progressRow
	for i := range out {
		if out[i].BaseUom == "piece" {
			piece = &out[i]
		} else {
			kg = &out[i]
		}
	}
	if piece == nil || kg == nil {
		t.Fatal("both units should survive as their own line")
	}
	if piece.Required != "42" {
		t.Errorf("the two piece SKUs should sum to 42, got %s", piece.Required)
	}
	if kg.Required != "4" {
		t.Errorf("the kg line must be untouched, got %s", kg.Required)
	}
}

// On-hand is a quantity like any other: it may only be summed when both rows
// agree what unit it is in.
func TestOnHandIsNotSummedAcrossDifferentUnits(t *testing.T) {
	out := mergeBuyGroups([]progressRow{
		row("Pack A", "Thing", "kg", "1", "1", "0", "5", "kg"),
		row("Pack B", "Thing", "kg", "1", "1", "0", "9", "piece"),
	})
	if len(out) != 1 {
		t.Fatalf("same unit bought, so one line: got %d", len(out))
	}
	if out[0].OnHand != "5" {
		t.Errorf("on-hand held in another unit must not be added in, got %s", out[0].OnHand)
	}
}

// A single-member group is still worth labelling with the group's name, and
// must not corrupt the figures.
func TestSingleMemberGroupIsHarmless(t *testing.T) {
	out := mergeBuyGroups([]progressRow{
		row("Beetroot 300 gm", "Beetroot", "kg", "7", "7", "2", "1", "kg"),
	})
	if len(out) != 1 || out[0].Required != "7" || out[0].Purchased != "2" {
		t.Fatalf("figures changed for a lone member: %+v", out)
	}
	if out[0].MemberCount != 1 {
		t.Errorf("MemberCount should be 1, got %d", out[0].MemberCount)
	}
}
