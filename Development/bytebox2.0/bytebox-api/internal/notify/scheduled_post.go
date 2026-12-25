package notify

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"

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

func postPreview(body string) string {
	if body == "" {
		return "New post"
	}
	if len(body) > 140 {
		return body[:140]
	}
	return body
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
	if _, err := d.st.Q.CreateChannelPost(ctx, db.CreateChannelPostParams{
		ChannelID: sp.ChannelID, AuthorID: sp.AuthorID, Seq: seq, Body: sp.Body, FileID: sp.FileID,
	}); err != nil {
		return err
	}
	_ = d.st.Q.SetScheduledPostStatus(ctx, db.SetScheduledPostStatusParams{ID: sp.ID, Status: "published"})

	ch, _ := d.st.Q.GetChannel(ctx, sp.ChannelID)
	subs, _ := d.st.Q.ListChannelSubscriberIDs(ctx, sp.ChannelID)
	link := "/channels/" + sp.ChannelID.String()
	for _, uid := range subs {
		if sp.AuthorID != nil && uid == *sp.AuthorID {
			continue
		}
		_, _ = d.st.Q.CreateNotification(ctx, db.CreateNotificationParams{
			UserID: uid, Kind: "system", Title: ch.Title, Body: postPreview(sp.Body), Link: &link,
		})
		if d.push != nil {
			rows, _ := d.st.Q.ListUserDeviceTokens(ctx, uid)
			tokens := make([]string, 0, len(rows))
			for _, t := range rows {
				tokens = append(tokens, t.Token)
			}
			if len(tokens) > 0 {
				_, _ = d.push.SendToAll(ctx, ch.Title, postPreview(sp.Body), tokens)
			}
		}
	}
	return nil
}
