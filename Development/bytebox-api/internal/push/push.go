// Package push sends Firebase Cloud Messaging (FCM) notifications to registered
// devices. The Sender holds a long-lived firebase-admin messaging client built
// from a service-account JSON supplied via env (FIREBASE_CREDENTIALS_JSON), so
// no key file ever has to touch disk.
package push

import (
	"context"
	"errors"
	"fmt"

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
type SendResult struct {
	Success int
	Failure int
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
			m := &messaging.Message{
				Token: tok,
				Data:  data,
				Notification: &messaging.Notification{
					Title:    title,
					Body:     body,
					ImageURL: imageURL,
				},
			}
			// Android only renders a big-picture image when it's set on the
			// platform-specific AndroidNotification — the generic Notification.ImageURL
			// alone is unreliable across launchers/OS versions.
			if imageURL != "" {
				m.Android = &messaging.AndroidConfig{
					Notification: &messaging.AndroidNotification{ImageURL: imageURL},
				}
			}
			msgs = append(msgs, m)
		}

		br, err := s.client.SendEach(ctx, msgs)
		if err != nil {
			return res, fmt.Errorf("push: send batch [%d:%d]: %w", start, end, err)
		}
		res.Success += br.SuccessCount
		res.Failure += br.FailureCount
	}
	return res, nil
}
