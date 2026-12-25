package httpapi

import (
	"context"
	"regexp"
	"strings"

	"github.com/google/uuid"
)

// Identity emission — the single answer to "what name may someone else see?"
//
// Background: phone signup used to seed display_name with the raw E.164
// number, so the number travelled inside the `name` field to every surface,
// including unauthenticated share pages and public storefronts. Migration 0051
// repaired the stored data and installed a trigger, but data-layer invariants
// can be dropped, bypassed by an admin edit, or reintroduced by a bad import —
// so nothing is emitted without passing through here first.
//
// This deliberately REPLACES the old maskPhoneish approach. Masking to
// "+91•••••10" still leaked the country code, the length, and the last two
// digits — for an Indian mobile that narrows ~10^9 candidates to ~10^7, and it
// returned the RAW name to anyone who had you as a contact.

// phoneShapedRe matches a string that is nothing but a phone number once
// separators are stripped. Kept deliberately identical to the SQL predicate in
// migrations/0051_identity_backfill.sql so the storage invariant and the emit
// guard can never drift apart.
var phoneShapedRe = regexp.MustCompile(`^[0-9]{7,15}$`)

// phoneSeparators are the characters humans put inside written phone numbers.
var phoneSeparators = strings.NewReplacer(" ", "", "\t", "", "(", "", ")", "", "+", "", ".", "", "-", "")

// looksLikePhone reports whether s is a bare phone number.
//
// It matches only strings that are ENTIRELY digits after separator stripping.
// Names that merely contain digits ("ahadkhan6363195") are NOT phone numbers —
// on prod every such row had no phone on file, i.e. the user typed that name
// themselves, and rewriting it would be damage with no privacy gain.
func looksLikePhone(s string) bool {
	return phoneShapedRe.MatchString(phoneSeparators.Replace(strings.TrimSpace(s)))
}

// looksLikeEmail matches a display name that is really an email address —
// the same leak rails carrying a different class of PII.
func looksLikeEmail(s string) bool {
	return emailRe.MatchString(strings.TrimSpace(s))
}

// safeName is the last line of defence before any name reaches another user.
// A phone- or email-shaped display name is discarded in favour of the @handle.
func safeName(displayName string, username *string) string {
	n := strings.TrimSpace(displayName)
	if n != "" && !looksLikePhone(n) && !looksLikeEmail(n) {
		return n
	}
	if username != nil && strings.TrimSpace(*username) != "" {
		return strings.TrimSpace(*username)
	}
	return "ByteBox user"
}

// viewerName resolves the name [viewer] may see for [target]:
// yourself → your own name; a saved contact → your alias for them; everyone
// else → the safe name. [contacts] is preloaded by contactNames so callers
// rendering a list stay O(1) per row.
func viewerName(viewer, target uuid.UUID, displayName string, username *string,
	contacts map[uuid.UUID]*string) string {
	if viewer == target {
		return safeName(displayName, username)
	}
	if alias, isContact := contacts[target]; isContact && alias != nil && strings.TrimSpace(*alias) != "" {
		return strings.TrimSpace(*alias)
	}
	return safeName(displayName, username)
}

// publicName is the unauthenticated variant, for surfaces with no viewer at
// all: public share pages and public storefronts.
func publicName(displayName string, username *string) string {
	return safeName(displayName, username)
}

// nameOf resolves a user's safe name by id, for notification and push text.
// Replaces displayNameOf, which put raw display names — i.e. phone numbers —
// into lock-screen banners and into notification bodies sent to strangers.
func (d *Deps) nameOf(ctx context.Context, id uuid.UUID) string {
	u, err := d.St.Q.GetUserByID(ctx, id)
	if err != nil {
		return "ByteBox user"
	}
	return safeName(u.DisplayName, u.Username)
}
