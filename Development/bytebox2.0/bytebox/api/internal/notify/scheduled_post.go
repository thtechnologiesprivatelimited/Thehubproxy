package notify

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/push"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// TypePublishPost fires a scheduled channel post at its scheduled_at time.
const TypePublishPost = "channel:publish_post"

type publishPostPayload struct {
	ID uuid.UUID `json:"id"`
}

// NewPublishPostTask builds the asynq task that publishes scheduled post [id] at
// [runAt]. Enqueue with the returned task (ProcessAt is baked in).
func NewPublishPostTask(id uuid.UUID, runAt time.Time) (*asynq.Task, error) {
	b, err := json.Marshal(publishPostPayload{ID: id})
	if err != nil {
		return nil, err
	}
	return asynq.NewTask(TypePublishPost, b, asynq.ProcessAt(runAt), asynq.MaxRetry(5)), nil
}

// postPreview is the notification body for a post. Delegates to push.Preview so
// the fan-out and the retention sweep phrase content identically.
func postPreview(body string) string {
	return push.Preview(body, 120)
}

// NotifyChannelPost fans a newly published channel post out to the channel's
// subscribers as durable notifications + push (best-effort), mirroring the
// scheduled-publish path. Used by the TeraBox ingester, which runs in the worker
// process and so can't reach the API's realtime hub — this closes the gap so
// followers are told about new auto-posted content instead of only seeing it on
// their next manual refresh. authorID (if any) is skipped.
//
// deepLink rides the push's data payload as data["link"] — the client's tap
// convention. For content posts pass the public watch URL (/s/<token>): the
// shipped app routes that straight into the player. Empty falls back to the
// in-app channel path.
//
// postID is what lets the push carry the post's own thumbnail. Pass uuid.Nil if
// it isn't known; the notification then goes out as plain text.
func (d *Dispatcher) NotifyChannelPost(ctx context.Context, channelID, postID uuid.UUID, authorID *uuid.UUID, body, deepLink string) {
	d.fanOutChannelPost(ctx, channelID, postID, authorID, body, deepLink)
}

// postPosterURL builds the public thumbnail URL for a post, or "" when there
// isn't one. Resolved ONCE per fan-out rather than per device: a channel now
// holds the whole user base, so a URL that 404s would send several thousand
// pointless image fetches at Google's fetcher for every post.
//
// The endpoint is public-by-necessity (FCM cannot send an auth header) and the
// query behind it only resolves for public channels, so a private channel
// correctly yields no image instead of leaking one.
func (d *Dispatcher) postPosterURL(ctx context.Context, channelID, postID uuid.UUID) string {
	if d.publicAPI == "" || postID == uuid.Nil {
		return ""
	}
	fileID, err := d.st.Q.PublicChannelPostPosterFile(ctx, db.PublicChannelPostPosterFileParams{
		PostID: postID, ChannelID: channelID,
	})
	if err != nil || fileID == nil {
		return ""
	}
	// still=1 because Android will not render the animated preview.webp as a big
	// picture; the frozen frame is what shows up in the tray.
	return d.publicAPI + "/v1/channels/" + channelID.String() + "/posts/" + postID.String() + "/poster?still=1"
}

// fanOutChannelPost is the one channel-post notification path (ingest + the
// scheduled publisher). The channel now holds the whole user base, so this is
// built to fan out to thousands without N-per-user queries: one bulk INSERT for
// the inbox rows, one JOIN for the device tokens, one batched FCM send. Members
// who muted the channel are skipped everywhere. Best-effort by design — content
// is already posted; a notify failure must never unwind it.
func (d *Dispatcher) fanOutChannelPost(ctx context.Context, channelID, postID uuid.UUID, authorID *uuid.UUID, body, deepLink string) {
	ch, err := d.st.Q.GetChannel(ctx, channelID)
	if err != nil {
		return
	}
	inboxLink := "/channels/" + channelID.String()
	if deepLink == "" {
		deepLink = inboxLink
	}
	preview := postPreview(body)

	// Author-exclusion works with a nil author: NULLIF collapses the zero UUID to
	// NULL and the <> comparison then never matches (NULL-safe via IS DISTINCT FROM).
	author := uuid.Nil
	if authorID != nil {
		author = *authorID
	}

	// Durable inbox rows for every unmuted member, one statement.
	if _, err := d.st.Pool.Exec(ctx, `
		INSERT INTO notifications (user_id, kind, title, body, link)
		SELECT cm.user_id, 'system', $2, $3, $4
		FROM channel_members cm
		WHERE cm.channel_id = $1
		  AND NOT cm.muted
		  AND cm.user_id IS DISTINCT FROM NULLIF($5::uuid, '00000000-0000-0000-0000-000000000000')`,
		channelID, ch.Title, preview, inboxLink, author); err != nil {
		d.log.Warn("channel post inbox fan-out failed", "channel", channelID, "err", err)
	}

	if d.push == nil {
		return
	}
	rows, err := d.st.Pool.Query(ctx, `
		SELECT dt.token
		FROM device_tokens dt
		JOIN channel_members cm ON cm.user_id = dt.user_id
		WHERE cm.channel_id = $1
		  AND NOT cm.muted
		  AND cm.user_id IS DISTINCT FROM NULLIF($2::uuid, '00000000-0000-0000-0000-000000000000')`,
		channelID, author)
	if err != nil {
		d.log.Warn("channel post token query failed", "channel", channelID, "err", err)
		return
	}
	defer rows.Close()
	var tokens []string
	for rows.Next() {
		var t string
		if rows.Scan(&t) == nil {
			tokens = append(tokens, t)
		}
	}
	if len(tokens) == 0 {
		return
	}
	imageURL := d.postPosterURL(ctx, channelID, postID)
	data := map[string]string{
		"link":       deepLink,
		"channel_id": channelID.String(),
		// The route, as a display string. The FCM-drawn tray already shows it
		// (it IS the title), but a client rendering its own notification (the
		// foreground path) had only the bare channel UUID to work with.
		"channel_title": ch.Title,
	}
	if postID != uuid.Nil {
		data["post_id"] = postID.String()
	}
	res, err := d.push.SendChannelPost(ctx, ch.Title, preview, imageURL, data, tokens)
	if err != nil {
		d.log.Warn("channel post push failed", "channel", channelID, "err", err)
		return
	}
	// Prune here too, not just in the retention sweep. This is the highest-volume
	// fan-out in the product, so leaving dead tokens in place means every later
	// send re-pays for devices that uninstalled, and every "sent" count overstates
	// what actually landed.
	d.pruneInvalid(ctx, res, "channel_post")
	d.log.Info("channel post fan-out", "channel", channelID,
		"tokens", len(tokens), "sent", res.Success, "failed", res.Failure,
		"pruned", len(res.InvalidTokens), "image", imageURL != "", "reasons", res.ErrCounts)
}

// HandlePublishPost turns a still-pending scheduled post into a real channel
// post and notifies subscribers. Idempotent: a canceled/published row is a no-op.

func (d *Dispatcher) HandlePublishPost(ctx context.Context, task *asynq.Task) error {
	var p publishPostPayload
	if err := json.Unmarshal(task.Payload(), &p); err != nil {
		return err
	}
	sp, err := d.st.Q.GetScheduledPost(ctx, p.ID)
	if err != nil {
		return nil // gone
	}
	if sp.Status != "pending" {
		return nil // canceled or already published
	}
	seq, err := d.st.Q.NextChannelSeq(ctx, sp.ChannelID)
	if err != nil {
		return err
	}
	post, err := d.st.Q.CreateChannelPost(ctx, db.CreateChannelPostParams{
		ChannelID: sp.ChannelID, AuthorID: sp.AuthorID, Seq: seq, Body: sp.Body, FileID: sp.FileID,
	})
	if err != nil {
		return err
	}
	_ = d.st.Q.SetScheduledPostStatus(ctx, db.SetScheduledPostStatusParams{ID: sp.ID, Status: "published"})

	d.fanOutChannelPost(ctx, sp.ChannelID, post.ID, sp.AuthorID, sp.Body, "")
	return nil
}
