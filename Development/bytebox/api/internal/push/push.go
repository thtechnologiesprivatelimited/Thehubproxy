// Package push sends Firebase Cloud Messaging (FCM) notifications to registered
// devices. The Sender holds a long-lived firebase-admin messaging client built
// from a service-account JSON supplied via env (FIREBASE_CREDENTIALS_JSON), so
// no key file ever has to touch disk.
package push

import (
	"context"
	"errors"
	"fmt"
	"strings"

	firebase "firebase.google.com/go/v4"
	"firebase.google.com/go/v4/messaging"
	"google.golang.org/api/option"
)

// fcmBatchLimit is the maximum number of messages the FCM SendEach API accepts
// in a single call.
const fcmBatchLimit = 500

// Sender wraps an initialized FCM messaging client.
type Sender struct {
	client *messaging.Client
}

// New builds a Sender from a service-account JSON string (the full contents of
// the downloaded Firebase service-account key). projectID is optional; when set
// it is passed through to the firebase config (FCM can infer it from the creds,
// but pinning it avoids ambiguity across multi-project credentials).
func New(ctx context.Context, credentialsJSON, projectID string) (*Sender, error) {
	if credentialsJSON == "" {
		return nil, errors.New("push: FIREBASE_CREDENTIALS_JSON is empty")
	}
	cfg := &firebase.Config{}
	if projectID != "" {
		cfg.ProjectID = projectID
	}
	app, err := firebase.NewApp(ctx, cfg, option.WithCredentialsJSON([]byte(credentialsJSON)))
	if err != nil {
		return nil, fmt.Errorf("push: init firebase app: %w", err)
	}
	client, err := app.Messaging(ctx)
	if err != nil {
		return nil, fmt.Errorf("push: init messaging client: %w", err)
	}
	return &Sender{client: client}, nil
}

// SendResult summarizes a fan-out send.
//
// InvalidTokens carries the tokens FCM rejected as permanently undeliverable
// (the device uninstalled, or the token belongs to another sender). Callers are
// expected to delete these: FCM never expires them on its own, so without
// pruning, device_tokens accumulates dead rows forever and every later fan-out
// wastes most of its quota on them.
//
// ErrCounts tallies failures by reason, which is the only way to tell a normal
// churn-driven failure rate apart from a real misconfiguration — the per-message
// errors are otherwise discarded inside the batch response.
type SendResult struct {
	Success       int
	Failure       int
	InvalidTokens []string
	ErrCounts     map[string]int
}

// permanentlyInvalid reports whether an FCM per-message error is a verdict on
// the TOKEN, as opposed to a transient condition (rate limit, server
// unavailable) or a problem with the message we sent.
//
// ⚠️ IsInvalidArgument is deliberately NOT here, and must not be added back.
// INVALID_ARGUMENT is FCM rejecting the *payload*, not the device: a malformed
// image URL, an oversized data map, a bad field. Because every message in a
// fan-out shares one payload, a single bad notification returns INVALID_ARGUMENT
// for every token in the batch — and treating that as "these devices are dead"
// would delete the entire live token table in one sweep. Tokens only come back
// when each app re-registers, so that is not recoverable. This matters more now
// that pushes carry a caller-supplied ImageURL.
//
// UNREGISTERED (app uninstalled) and SENDER_ID_MISMATCH (token belongs to
// another Firebase project) are the only two that genuinely indict the token.
func permanentlyInvalid(err error) bool {
	return messaging.IsRegistrationTokenNotRegistered(err) ||
		messaging.IsSenderIDMismatch(err)
}

// maxPruneRatio is a circuit breaker on top of permanentlyInvalid.
//
// Real uninstall churn shows up as a minority of any batch (prod runs ~20%). If
// a batch comes back with more than this share of "dead" tokens, the likelier
// explanation is something systemically wrong on our side than 90% of a random
// sample of devices uninstalling in the same two-minute window. Pruning is
// irreversible; skipping a prune only costs a little quota, so the asymmetry
// says refuse.
const maxPruneRatio = 0.5

// minPruneBatch is the smallest batch a ratio is allowed to judge.
//
// This exists because the content-aware retention sweep groups users by the
// notification they are about to receive, which makes most batches tiny — often
// a single token. One ordinary uninstall in a one-token batch is a 100% failure
// rate, so a bare ratio rule tripped on nearly every sweep and dead tokens
// stopped being pruned entirely (visible in the logs as a steady
// `prune_skipped_ratio`). A ratio only carries information once there are enough
// samples for it to mean something.
//
// Nothing is lost by exempting small batches: the failure this guards against is
// a malformed payload, which fails EVERY message it touches, so on a real
// fan-out it still trips.
const minPruneBatch = 10

// shouldSkipPrune applies the breaker. Split out from collect so it is directly
// testable: the firebase Is* classifiers cannot be constructed from outside
// their package, which makes the decision unreachable through a fake batch.
func shouldSkipPrune(dead, total int) bool {
	if total == 0 {
		return true
	}
	if total < minPruneBatch {
		return false
	}
	return float64(dead)/float64(total) > maxPruneRatio
}

// errReason maps an error to a short stable label for ErrCounts.
func errReason(err error) string {
	switch {
	case messaging.IsRegistrationTokenNotRegistered(err):
		return "unregistered"
	case messaging.IsInvalidArgument(err):
		return "invalid_argument"
	case messaging.IsSenderIDMismatch(err):
		return "sender_id_mismatch"
	case messaging.IsQuotaExceeded(err):
		return "quota_exceeded"
	case messaging.IsMessageRateExceeded(err):
		return "rate_exceeded"
	case messaging.IsUnavailable(err), messaging.IsServerUnavailable(err):
		return "unavailable"
	case messaging.IsThirdPartyAuthError(err):
		return "third_party_auth"
	case messaging.IsMismatchedCredential(err):
		return "mismatched_credential"
	case messaging.IsInternal(err):
		return "internal"
	default:
		return "other"
	}
}

// collect mines a batch response for the per-token failure reasons and the
// tokens worth deleting. SendEach returns responses positionally, so index i
// corresponds to chunk[i]; the length guard keeps a short response from
// mis-attributing a failure to the wrong device.
func (r *SendResult) collect(br *messaging.BatchResponse, chunk []string) {
	if br == nil {
		return
	}
	var dead []string
	for i, resp := range br.Responses {
		if resp == nil || resp.Success || resp.Error == nil || i >= len(chunk) {
			continue
		}
		if r.ErrCounts == nil {
			r.ErrCounts = map[string]int{}
		}
		r.ErrCounts[errReason(resp.Error)]++
		if permanentlyInvalid(resp.Error) {
			dead = append(dead, chunk[i])
		}
	}
	// Circuit breaker: an implausible share of one batch reading as dead means
	// something is wrong with the send, not with the devices. Count the reasons
	// (so the problem stays visible in the logs) but hand back no tokens to
	// delete.
	if len(dead) > 0 && shouldSkipPrune(len(dead), len(chunk)) {
		if r.ErrCounts == nil {
			r.ErrCounts = map[string]int{}
		}
		r.ErrCounts["prune_skipped_ratio"] += len(dead)
		return
	}
	r.InvalidTokens = append(r.InvalidTokens, dead...)
}

// SendToAll delivers a simple title/body notification to every token. It is a
// thin wrapper over SendToAllRich kept for the existing inbox/chat callers.
func (s *Sender) SendToAll(ctx context.Context, title, body string, tokens []string) (SendResult, error) {
	return s.SendToAllRich(ctx, title, body, "", nil, tokens)
}

// SendToAllRich delivers a notification with an optional banner image and an
// optional data payload (e.g. a deep link) to every token, chunking into
// batches of 500 (the FCM SendEach ceiling). Per-token failures (e.g. a
// stale/unregistered token) do not abort the run; they are tallied in the
// returned SendResult. An error is only returned when a whole batch call fails.
//
// data values are surfaced to the app's message handler; a "link" key is the
// convention the client uses to deep-link on tap. imageURL must be a public
// HTTPS URL — Android renders it natively in the system tray.
func (s *Sender) SendToAllRich(ctx context.Context, title, body, imageURL string, data map[string]string, tokens []string) (SendResult, error) {
	var res SendResult
	if s == nil || s.client == nil {
		return res, errors.New("push: sender not configured")
	}
	for start := 0; start < len(tokens); start += fcmBatchLimit {
		end := start + fcmBatchLimit
		if end > len(tokens) {
			end = len(tokens)
		}
		chunk := tokens[start:end]

		msgs := make([]*messaging.Message, 0, len(chunk))
		for _, tok := range chunk {
			// Route to the Android notification channel that matches what this
			// notification is ABOUT, derived from the deep link every rail
			// already carries. Without this the message carries no channel id,
			// FCM falls back to the manifest default ("posts"), and a chat
			// message, a reward and a storage warning all land in "New videos
			// and posts" — so a user who mutes the noisy content category loses
			// their messages too. That is the exact opposite of why the app
			// declares four channels.
			channel := androidChannelForLink(data["link"])
			msgs = append(msgs, &messaging.Message{
				Token: tok,
				Data:  data,
				Notification: &messaging.Notification{
					Title:    title,
					Body:     body,
					ImageURL: imageURL,
				},
				// Android only renders a big-picture image when it's set on the
				// platform-specific AndroidNotification — the generic
				// Notification.ImageURL alone is unreliable across launchers.
				Android: &messaging.AndroidConfig{
					Priority: androidPriorityFor(channel),
					Notification: &messaging.AndroidNotification{
						ChannelID: channel,
						ImageURL:  imageURL,
					},
				},
			})
		}

		br, err := s.client.SendEach(ctx, msgs)
		if err != nil {
			return res, fmt.Errorf("push: send batch [%d:%d]: %w", start, end, err)
		}
		res.Success += br.SuccessCount
		res.Failure += br.FailureCount
		res.collect(br, chunk)
	}
	return res, nil
}

// postsChannelID is the Android notification channel new-content pushes target.
//
// ⚠️ No shipped build actually declares this channel — the only channel the app
// creates is "bytebox_uploads" (UploadService.kt), and the manifest carries no
// default_notification_channel_id — so FCM currently drops these into its
// auto-generated "Miscellaneous" fallback channel and the Priority "high" below
// never produces a heads-up banner. Sending it is still correct and harmless:
// the moment a build declares the channel, every push already targets it.
const postsChannelID = "posts"

// The other three channels MainActivity declares. Ids are the contract between
// the app and this package: changing one here silently drops those
// notifications into the fallback category on every already-installed build.
const (
	chatChannelID    = "chat"
	socialChannelID  = "social"
	accountChannelID = "account"
)

// androidChannelForLink mirrors NotificationChannels.channelForLink in the app
// (lib/services/notification_channels.dart), which does the same mapping for
// notifications drawn while the app is foregrounded. The two must agree, or the
// same event files itself under different categories depending on whether the
// app happened to be open — keep them in step.
//
// Builds older than 1.6.0(69) declare none of these channels; for them FCM falls
// back exactly as it does today, so this is a no-op there rather than a
// regression.
func androidChannelForLink(link string) string {
	l := strings.ToLower(link)
	switch {
	case strings.Contains(l, "/chat"):
		return chatChannelID
	case strings.Contains(l, "/channel"):
		return postsChannelID
	case strings.Contains(l, "/wallet"), strings.Contains(l, "/market"),
		strings.Contains(l, "/earn"), strings.Contains(l, "/requests"),
		strings.Contains(l, "/contacts"), strings.Contains(l, "referral"):
		return socialChannelID
	case strings.Contains(l, "/account"):
		return accountChannelID
	}
	return postsChannelID
}

// androidPriorityFor matches FCM delivery priority to the channel's declared
// importance. "high" wakes the device to deliver promptly and is right for the
// two channels the app declares IMPORTANCE_HIGH; social and account are DEFAULT
// and LOW, so normal delivery is correct and cheaper on battery.
func androidPriorityFor(channel string) string {
	switch channel {
	case postsChannelID, chatChannelID:
		return "high"
	}
	return "normal"
}

// SendChannelPost delivers a new-content notification to every token: high
// priority + default sound so it peeks on devices that have the posts channel,
// with the deep-link data payload the app's tap handler routes on.
//
// imageURL is the post's thumbnail and must be a PUBLIC https URL that needs no
// auth header: FCM fetches the image server-side, not the device. Passing "" is
// fine and yields a plain text notification. It has to be a static image — an
// animated WebP does not render as a big picture across Android launchers, so
// callers should ask the poster endpoint for the still variant.
func (s *Sender) SendChannelPost(ctx context.Context, title, body, imageURL string, data map[string]string, tokens []string) (SendResult, error) {
	var res SendResult
	if s == nil || s.client == nil {
		return res, errors.New("push: sender not configured")
	}
	for start := 0; start < len(tokens); start += fcmBatchLimit {
		end := start + fcmBatchLimit
		if end > len(tokens) {
			end = len(tokens)
		}
		chunk := tokens[start:end]

		msgs := make([]*messaging.Message, 0, len(chunk))
		for _, tok := range chunk {
			// The image goes on BOTH the generic Notification and the
			// platform-specific AndroidNotification for the same reason as
			// SendToAllRich: Android only reliably renders the big picture from
			// the platform block.
			msgs = append(msgs, &messaging.Message{
				Token: tok,
				Data:  data,
				Notification: &messaging.Notification{
					Title:    title,
					Body:     body,
					ImageURL: imageURL,
				},
				Android: &messaging.AndroidConfig{
					Priority: "high",
					Notification: &messaging.AndroidNotification{
						ChannelID: postsChannelID,
						Sound:     "default",
						ImageURL:  imageURL,
					},
				},
			})
		}

		br, err := s.client.SendEach(ctx, msgs)
		if err != nil {
			return res, fmt.Errorf("push: send batch [%d:%d]: %w", start, end, err)
		}
		res.Success += br.SuccessCount
		res.Failure += br.FailureCount
		res.collect(br, chunk)
	}
	return res, nil
}
