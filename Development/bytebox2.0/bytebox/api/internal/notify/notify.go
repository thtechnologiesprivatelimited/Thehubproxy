// Package notify delivers admin-composed notification campaigns: it resolves a
// campaign's audience (all / plan segment / explicit users), writes a durable
// inbox row per recipient, and fans the message out over FCM with an optional
// banner image and deep link. The same Dispatcher powers immediate sends (called
// inline from the HTTP handler) and scheduled sends (driven by an asynq task in
// the worker), so the delivery path is identical either way.
package notify

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/push"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/store"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// TypeCampaignSend is the asynq task type for delivering a campaign. Scheduled
// campaigns are enqueued with asynq.ProcessAt(scheduled_at); the worker runs the
// same Dispatcher the API uses for immediate sends.
const TypeCampaignSend = "notification:campaign_send"

type campaignPayload struct {
	CampaignID uuid.UUID `json:"campaign_id"`
}

// NewCampaignSendTask builds the asynq task that delivers a campaign at (or
// after) runAt. Pass the scheduled time via asynq.ProcessAt at enqueue time.
func NewCampaignSendTask(id uuid.UUID) (*asynq.Task, error) {
	b, err := json.Marshal(campaignPayload{CampaignID: id})
	if err != nil {
		return nil, err
	}
	return asynq.NewTask(TypeCampaignSend, b,
		asynq.Queue("default"),
		asynq.MaxRetry(3),
		asynq.Timeout(10*time.Minute),
	), nil
}

// Dispatcher owns campaign delivery. push may be nil (FCM unconfigured) — inbox
// rows are still written so the in-app feed remains the source of truth.
//
// publicAPI is the externally reachable API origin (PUBLIC_API_URL). It is only
// used to build notification thumbnail URLs, which have to be publicly fetchable
// because FCM downloads the image itself.
type Dispatcher struct {
	st        *store.Store
	push      *push.Sender
	log       *slog.Logger
	publicAPI string
}

func NewDispatcher(st *store.Store, sender *push.Sender, log *slog.Logger, publicAPI string) *Dispatcher {
	return &Dispatcher{st: st, push: sender, log: log, publicAPI: strings.TrimRight(publicAPI, "/")}
}

// pruneInvalid deletes the tokens FCM reported as permanently undeliverable.
//
// Every send path must call this. It used to live only in the retention sweep,
// which meant that when the sweep was off, nothing pruned at all and the
// campaign and channel fan-outs kept paying for uninstalled devices forever.
// Transient failures (quota, rate, unavailable) are deliberately NOT pruned —
// those tokens are still good.
func (d *Dispatcher) pruneInvalid(ctx context.Context, res push.SendResult, rail string) {
	if len(res.InvalidTokens) == 0 {
		return
	}
	if err := d.st.Q.DeleteDeviceTokens(ctx, res.InvalidTokens); err != nil {
		d.log.Warn("prune dead device tokens failed", "rail", rail, "err", err)
		return
	}
	d.log.Info("pruned dead device tokens", "rail", rail, "count", len(res.InvalidTokens))
}

// Handle is the asynq entrypoint for scheduled sends.
func (d *Dispatcher) Handle(ctx context.Context, task *asynq.Task) error {
	var p campaignPayload
	if err := json.Unmarshal(task.Payload(), &p); err != nil {
		return nil // unparseable — drop, retrying won't help
	}
	return d.DispatchCampaign(ctx, p.CampaignID)
}

// DispatchCampaign resolves the audience, persists inbox rows, fans out the push
// and records aggregate counts. It is idempotent against cancellation: a
// campaign that is no longer in a sendable state (canceled/sent) is a no-op, so
// a scheduled job that fires after the operator cancels does nothing.
func (d *Dispatcher) DispatchCampaign(ctx context.Context, id uuid.UUID) error {
	c, err := d.st.Q.GetCampaign(ctx, id)
	if err != nil {
		return nil // campaign deleted — nothing to do
	}
	switch c.Status {
	case "canceled", "sent", "sending":
		// canceled/sent: don't re-send. sending: another worker/goroutine owns it.
		return nil
	}

	if err := d.st.Q.UpdateCampaignStatus(ctx, db.UpdateCampaignStatusParams{ID: id, Status: "sending"}); err != nil {
		return err
	}

	userIDs, tokens := d.resolveAudience(ctx, c)

	// Durable inbox rows first (source of truth even when push is unconfigured).
	if len(userIDs) > 0 {
		if err := d.st.Q.CreateNotificationsForUsers(ctx, db.CreateNotificationsForUsersParams{
			UserIds: userIDs,
			Kind:    c.Kind,
			Title:   c.Title,
			Body:    c.Body,
			Link:    c.Link,
		}); err != nil {
			d.log.Warn("campaign: inbox write failed", "err", err, "campaign", id)
		}
	}

	var res push.SendResult
	var sendErr error
	if d.push != nil && len(tokens) > 0 {
		data := map[string]string{}
		if c.Link != nil && *c.Link != "" {
			data["link"] = *c.Link
		}
		var img string
		if c.ImageUrl != nil {
			img = *c.ImageUrl
		}
		res, sendErr = d.push.SendToAllRich(ctx, c.Title, c.Body, img, data, tokens)
		if sendErr != nil {
			d.log.Error("campaign: fcm send failed", "err", sendErr, "campaign", id)
		}
		d.pruneInvalid(ctx, res, "campaign")
	}

	status := "sent"
	if sendErr != nil {
		status = "failed"
	}
	if err := d.st.Q.SetCampaignResult(ctx, db.SetCampaignResultParams{
		ID:          id,
		Status:      status,
		Recipients:  int32(len(tokens)),
		SentCount:   int32(res.Success),
		FailedCount: int32(res.Failure),
	}); err != nil {
		d.log.Warn("campaign: result write failed", "err", err, "campaign", id)
	}
	d.log.Info("campaign dispatched", "campaign", id, "status", status,
		"recipients", len(tokens), "sent", res.Success, "failed", res.Failure)
	return nil
}

// resolveAudience returns the target user IDs (for inbox rows) and device tokens
// (for push) for a campaign's segment.
func (d *Dispatcher) resolveAudience(ctx context.Context, c db.NotificationCampaign) ([]uuid.UUID, []string) {
	var (
		userIDs []uuid.UUID
		rows    []db.DeviceToken
		err     error
	)
	switch c.Segment {
	case "plan:free":
		userIDs, _ = d.st.Q.ListActiveUserIDsByPlan(ctx, "free")
		rows, err = d.st.Q.ListDeviceTokensByPlan(ctx, "free")
	case "plan:premium":
		userIDs, _ = d.st.Q.ListActiveUserIDsByPlan(ctx, "premium")
		rows, err = d.st.Q.ListDeviceTokensByPlan(ctx, "premium")
	case "users":
		userIDs = c.TargetUserIds
		if len(userIDs) > 0 {
			rows, err = d.st.Q.ListDeviceTokensForUsers(ctx, userIDs)
		}
	default: // "all"
		userIDs, _ = d.st.Q.ListActiveUserIDs(ctx)
		rows, err = d.st.Q.ListAllDeviceTokens(ctx)
	}
	if err != nil {
		d.log.Warn("campaign: audience token load failed", "err", err, "segment", c.Segment)
	}
	tokens := make([]string, 0, len(rows))
	for _, r := range rows {
		tokens = append(tokens, r.Token)
	}
	return userIDs, tokens
}
