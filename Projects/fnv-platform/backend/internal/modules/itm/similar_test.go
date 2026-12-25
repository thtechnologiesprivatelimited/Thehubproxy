package itm

import "testing"

// itm keeps its own copy of the tokenizer (it must not depend on ind), so the
// two are pinned to the same wordings here. If someone changes one rule and not
// the other, the duplicate warning and the mapping grid start disagreeing about
// what "the same product" means — and this fails.
func TestProductWordsOfMatchesTheGridRule(t *testing.T) {
	cases := map[string][]string{
		"Green Chilli":            {"green", "chilli"},
		"Yellaki Banana 6 pcs":    {"yellaki", "banana"},
		"Chilli Green 200 g":      {"chilli", "green"},
		"Avocado Hass - Tanzania": {"avocado", "hass", "tanzania"},
	}
	for name, want := range cases {
		got := productWordsOf(name)
		if len(got) != len(want) {
			t.Errorf("%q -> %v, want exactly %v", name, keys(got), want)
			continue
		}
		for _, w := range want {
			if !got[w] {
				t.Errorf("%q lost the word %q", name, w)
			}
		}
	}
}

func keys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
