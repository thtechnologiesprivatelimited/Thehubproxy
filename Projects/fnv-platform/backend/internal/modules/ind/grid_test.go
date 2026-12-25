package ind

import "testing"

// The pairing rule decides whether two channels' wordings are one product. It
// has to be tight enough not to join different produce and loose enough to see
// past word order, which is how every duplicate in this estate was born.
func TestSameProductPairsRealWordingsAndRefusesNearMisses(t *testing.T) {
	same := [][2]string{
		{"Green Chilli", "Chilli Green"},
		{"Peeled Garlic", "Garlic Peeled"},
		{"Langra Mango", "Mango Langra"},
		{"Red Globe Grapes", "Grapes Red Globe"},
		{"English Cucumber", "Cucumber English"},
		{"Banana Robusta", "Robusta Banana"},
		{"Kiran Watermelon", "Watermelon Kiran"},
		// Packaging noise must not stop a match.
		{"Yellaki Banana 6 pcs", "Yellaki Banana"},
		{"Chilli Green 200 g", "Green Chilli"},
	}
	for _, p := range same {
		if !sameProduct(productWords(p[0]), productWords(p[1])) {
			t.Errorf("%q and %q should pair", p[0], p[1])
		}
	}

	different := [][2]string{
		{"Sweet Lime", "Sweet Potato"},     // one shared word, coincidence
		{"Green Chilli", "Green Capsicum"}, // ditto
		{"Dhatura for Pooja", "Parwal"},    // nothing in common
		{"Red Globe Grapes", "Red Delicious Apple"},
	}
	for _, p := range different {
		if sameProduct(productWords(p[0]), productWords(p[1])) {
			t.Errorf("%q and %q must NOT pair", p[0], p[1])
		}
	}

	// A judgement call the rule deliberately gets "wrong" in the safe
	// direction: it proposes, a human confirms. Documented so a future change
	// that silently auto-applies pairings knows what it would be applying.
	if !sameProduct(productWords("French Beans"), productWords("French Beans Cut")) {
		t.Log("note: French Beans/French Beans Cut pair — this is why pairings are proposals")
	}
}

// Packaging words carry no product identity; without stripping them "6 pcs" and
// "500 g" would pair two unrelated products on the strength of "pcs" alone.
func TestProductWordsDropsPackagingNoise(t *testing.T) {
	got := productWords("Yellaki Banana 6 pcs (500 g pack)")
	for _, w := range []string{"pcs", "g", "pack"} {
		if got[w] {
			t.Errorf("%q survived as a product word", w)
		}
	}
	for _, w := range []string{"yellaki", "banana"} {
		if !got[w] {
			t.Errorf("%q was dropped but identifies the product", w)
		}
	}
}
