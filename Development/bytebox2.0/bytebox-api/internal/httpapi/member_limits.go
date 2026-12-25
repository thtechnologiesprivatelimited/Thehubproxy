package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// errAtCapacity is returned by the join helpers when a group/channel has reached
// its configured member limit.
var errAtCapacity = errors.New("at_capacity")

// joinChannelLimited atomically subscribes uid to a channel, enforcing the
// configured member cap. It is the single write-path for channel membership so
// the denormalised subscriber_count stays exact.
//
// Race-safety: the channel row is locked FOR UPDATE, so concurrent joins on the
// same channel serialize — the limit can never be exceeded, even under a burst
// of simultaneous requests. Idempotent: an existing member returns (false, nil)
// and never double-counts.
func (d *Deps) joinChannelLimited(ctx context.Context, channelID, uid uuid.UUID, role string) (added bool, err error) {
	err = d.St.WithTx(ctx, func(q *db.Queries) error {
		count, e := q.LockChannelForCount(ctx, channelID)
		if e != nil {
			return e
		}
		if _, e := q.GetChannelMember(ctx, db.GetChannelMemberParams{ChannelID: channelID, UserID: uid}); e == nil {
			return nil // already subscribed — no-op, no count change
		}
		if d.MaxChannelMembers > 0 && count >= int64(d.MaxChannelMembers) {
			return errAtCapacity
		}
		if e := q.AddChannelMember(ctx, db.AddChannelMemberParams{ChannelID: channelID, UserID: uid, Role: role}); e != nil {
			return e
		}
		if e := q.IncChannelSubscribers(ctx, db.IncChannelSubscribersParams{ID: channelID, SubscriberCount: 1}); e != nil {
			return e
		}
		added = true
		return nil
	})
	if err != nil {
		added = false
	}
	return added, err
}

// joinGroupLimited atomically adds uid to a group conversation, enforcing the
// configured member cap.
//
// Race-safety: the conversation row is locked FOR UPDATE before the member count
// is read, so concurrent joins serialize against the capacity check. Groups have
// no denormalised counter, so the authoritative COUNT(*) is taken under the lock.
// Idempotent: an existing member returns (false, nil).
func (d *Deps) joinGroupLimited(ctx context.Context, convID, uid uuid.UUID, role string) (added bool, err error) {
	err = d.St.WithTx(ctx, func(q *db.Queries) error {
		if _, e := q.LockConversationForJoin(ctx, convID); e != nil {
			return e
		}
		if _, e := q.GetConversationMember(ctx, db.GetConversationMemberParams{ConversationID: convID, UserID: uid}); e == nil {
			return nil // already a member
		}
		if d.MaxGroupMembers > 0 {
			n, e := q.CountConversationMembers(ctx, convID)
			if e != nil {
				return e
			}
			if n >= int64(d.MaxGroupMembers) {
				return errAtCapacity
			}
		}
		if e := q.AddConversationMember(ctx, db.AddConversationMemberParams{ConversationID: convID, UserID: uid, Role: role}); e != nil {
			return e
		}
		added = true
		return nil
	})
	if err != nil {
		added = false
	}
	return added, err
}

// writeCapacityErr renders the "group/channel is full" response. noun is
// "group" or "channel"; the error code is "<noun>_full" so the client can react.
func writeCapacityErr(w http.ResponseWriter, noun string, limit int) {
	writeErr(w, http.StatusConflict, noun+"_full",
		fmt.Sprintf("This %s is full — it has reached its limit of %d members.", noun, limit))
}
