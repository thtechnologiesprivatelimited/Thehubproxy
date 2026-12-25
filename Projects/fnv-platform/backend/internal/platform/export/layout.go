package export

import "strings"

// Column layout for the PDF tables.
//
// maroto wraps text on spaces only: getLinesBreakingLineFromSpace puts a word
// wider than the column on its own line UNCHANGED, and it then paints straight
// over the neighbouring cell. It also draws each wrapped line at a fixed offset
// from the top of the row regardless of the row's height, so a name that wraps
// to three lines spills down into the row below.
//
// Both were visible in the pricing PDF at once: Flipkart channel codes running
// through the item name, and wrapped names colliding vertically. Neither is
// fixable by nudging the font size — the layout has to know how wide the text
// actually is, so this file measures it.

// helvetica holds the AFM advance width of each printable ASCII character in
// 1/1000 em — the same metrics gofpdf uses for the built-in font, so these
// measurements agree with what actually gets drawn.
var helvetica = map[rune]float64{
	' ': 278, '!': 278, '"': 355, '#': 556, '$': 556, '%': 889, '&': 667, '\'': 191,
	'(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278,
	'0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556,
	'8': 556, '9': 556, ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556,
	'@': 1015, 'A': 667, 'B': 667, 'C': 722, 'D': 722, 'E': 667, 'F': 611, 'G': 778,
	'H': 722, 'I': 278, 'J': 500, 'K': 667, 'L': 556, 'M': 833, 'N': 722, 'O': 778,
	'P': 667, 'Q': 778, 'R': 722, 'S': 667, 'T': 611, 'U': 722, 'V': 667, 'W': 944,
	'X': 667, 'Y': 667, 'Z': 611, '[': 278, '\\': 278, ']': 278, '^': 469, '_': 556,
	'`': 333, 'a': 556, 'b': 556, 'c': 500, 'd': 556, 'e': 556, 'f': 278, 'g': 556,
	'h': 556, 'i': 222, 'j': 222, 'k': 500, 'l': 222, 'm': 833, 'n': 556, 'o': 556,
	'p': 556, 'q': 556, 'r': 333, 's': 500, 't': 278, 'u': 556, 'v': 500, 'w': 722,
	'x': 500, 'y': 500, 'z': 500, '{': 334, '|': 260, '}': 334, '~': 584,
}

// ptToMM converts points to millimetres, matching maroto's own scale factor.
const ptToMM = 25.4 / 72.0

// boldFactor approximates Helvetica-Bold from the regular metrics. Only the
// header row is bold, and it is deliberately an over- rather than
// under-estimate: a column judged slightly too wide wastes a millimetre, one
// judged too narrow overlaps its neighbour.
const boldFactor = 1.08

// textWidth measures a string in millimetres at the given point size.
//
// A rune with no entry in the table — the em dash used for "no value", a rupee
// sign — is charged the width of a digit. Unknown means "roughly average
// here", not "free": charging zero is how text silently outgrows its column.
func textWidth(s string, size float64, bold bool) float64 {
	units := 0.0
	for _, r := range s {
		w, ok := helvetica[r]
		if !ok {
			w = 556
		}
		units += w
	}
	mm := units / 1000 * size * ptToMM
	if bold {
		mm *= boldFactor
	}
	return mm
}

// wrapLines breaks a value into the lines it will occupy in a column of the
// given width, and reports the width of the widest one.
//
// Unlike maroto's wrapper this splits a token that is too long for the column
// on its own — a Flipkart channel code has no spaces in it, and left whole it
// is exactly what was overprinting the item name.
//
// bold matters: the header row is drawn bold and is measurably wider than the
// same string in the regular face, so measuring every row as regular would let
// a header overflow the column its own width helped size.
func wrapLines(s string, width, size float64, bold bool) []string {
	if width <= 0 || s == "" {
		return []string{s}
	}
	var out []string
	cur := ""
	flush := func() {
		if cur != "" {
			out = append(out, cur)
			cur = ""
		}
	}
	for _, word := range strings.Fields(s) {
		cand := word
		if cur != "" {
			cand = cur + " " + word
		}
		if textWidth(cand, size, bold) <= width {
			cur = cand
			continue
		}
		flush()
		// The word alone may still be wider than the column; break it.
		for textWidth(word, size, bold) > width {
			cut := 0
			acc := 0.0
			for i, r := range word {
				rw := textWidth(string(r), size, bold)
				if acc+rw > width {
					break
				}
				acc += rw
				cut = i + len(string(r))
			}
			if cut == 0 { // column narrower than one character
				cut = len(string([]rune(word)[0]))
			}
			out = append(out, word[:cut])
			word = word[cut:]
		}
		cur = word
	}
	flush()
	if len(out) == 0 {
		return []string{""}
	}
	return out
}

// atomicWidth is the width a column must have if nothing that should stay
// whole is to be broken apart.
//
// The first attempt sized columns purely in proportion to their widest content,
// and one 27-character Flipkart code swallowed the table: every other column
// was starved until headers broke mid-word ("U O M", "Gradin g") and the pack
// size 0.125 came out as "0. 12 5". A split number is not a cosmetic problem —
// it is a wrong number on a price list.
//
// So a column's floor is the widest thing in it that must never be split: each
// individual word of the header, and any value short enough to be a figure or a
// label rather than a code. Long codes and long product names are exactly the
// things that CAN wrap, so they are left out of the floor and allowed to.
func atomicWidth(header string, values []string, size float64) float64 {
	w := 0.0
	for _, word := range strings.Fields(header) {
		if x := textWidth(word, size, true); x > w {
			w = x
		}
	}
	for _, v := range values {
		if len([]rune(v)) > atomicMaxRunes {
			continue
		}
		if x := textWidth(v, size, false); x > w {
			w = x
		}
	}
	return w
}

// atomicMaxRunes is where "a figure or a short label" ends and "a code or a
// product name" begins. Flipkart codes are 16+ and product names longer still;
// prices, percentages, pack sizes and channel names all sit well under it.
const atomicMaxRunes = 12

// spans divides the grid between the columns.
//
// Two demands, in order of precedence. Every column first gets its atomic
// width — enough that no header word and no figure is ever broken. Whatever
// grid is left over is then shared in proportion to how much text each column
// still wants, which is what gives "Item name" room while "Labour" stays thin.
//
// The pricing table has twelve columns, and on maroto's default twelve-unit
// grid that forces every column to exactly one unit: an item name and a "0%"
// get the same 23mm. Widening the grid is what makes any of this possible.
//
// Every column keeps at least one unit — a zero-width column would not render.
func spans(natural, atomic []float64, grid int, usable float64) []int {
	n := len(natural)
	out := make([]int, n)
	if n == 0 {
		return out
	}
	perUnit := usable / float64(grid)

	// Floor: the units each column needs to keep its atomic content intact.
	used := 0
	for i := range out {
		u := int(atomic[i]/perUnit) + 1
		if u < 1 {
			u = 1
		}
		out[i] = u
		used += u
	}

	// If the floors alone overflow the grid there is not enough paper for this
	// table. Fall back to proportional-to-floor so the result is at least
	// balanced rather than arbitrarily truncated at the right-hand edge.
	if used > grid {
		return proportional(atomic, grid)
	}

	// Share the surplus in proportion to what each column still wants.
	residual := make([]float64, n)
	totalResidual := 0.0
	for i := range natural {
		if r := natural[i] - atomic[i]; r > 0 {
			residual[i] = r
			totalResidual += r
		}
	}
	surplus := grid - used
	if totalResidual > 0 {
		for i := range residual {
			add := int(residual[i] / totalResidual * float64(surplus))
			out[i] += add
			used += add
		}
	}
	// Hand any rounding remainder to the column that wants it most.
	for used < grid {
		best, bestN := 0, -1.0
		for i := range residual {
			if residual[i] > bestN {
				best, bestN = i, residual[i]
			}
		}
		out[best]++
		used++
		residual[best] /= 2 // spread leftovers rather than piling them on one column
	}
	return out
}

// proportional is the last-resort split used when the table cannot fit even its
// unbreakable content: share the grid by weight, one unit minimum.
func proportional(weight []float64, grid int) []int {
	out := make([]int, len(weight))
	total := 0.0
	for _, x := range weight {
		total += x
	}
	if total <= 0 {
		for i := range out {
			out[i] = 1
		}
		return out
	}
	used := 0
	for i, x := range weight {
		s := int(x / total * float64(grid))
		if s < 1 {
			s = 1
		}
		out[i] = s
		used += s
	}
	for used > grid {
		best, bestS := -1, 1
		for i := range out {
			if out[i] > bestS {
				best, bestS = i, out[i]
			}
		}
		if best < 0 {
			break
		}
		out[best]--
		used--
	}
	return out
}
