package ingest

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

// telegramNotifier posts completion/failure messages back to the user. It uses
// the BotFather token directly so the worker can close the loop without the bot
// process polling. No-ops when unconfigured (bot can poll job status instead).
type telegramNotifier struct {
	token string
	http  *http.Client
}

func newTelegramNotifier(token string) *telegramNotifier {
	return &telegramNotifier{token: token, http: &http.Client{Timeout: 15 * time.Second}}
}

// Notify edits the bot's "Resolving…" message in place when msgID is known,
// otherwise sends a fresh message. Best-effort: errors are returned for logging
// but never fail the ingest (the file is already stored either way).
func (t *telegramNotifier) Notify(ctx context.Context, chatID int64, msgID *int64, text string) error {
	if t.token == "" || chatID == 0 {
		return nil
	}
	// Deliberately NO parse_mode. Every message we send interpolates a filename
	// straight off TeraBox, and under HTML mode a name containing & or < makes
	// Telegram reject the whole edit — leaving the user staring at "Resolving…"
	// forever for a job that actually succeeded. Nothing here needs markup.
	method := "sendMessage"
	body := map[string]any{
		"chat_id":                  chatID,
		"text":                     text,
		"disable_web_page_preview": false,
	}
	if msgID != nil && *msgID != 0 {
		method = "editMessageText"
		body["message_id"] = *msgID
	}
	buf, _ := json.Marshal(body)
	url := fmt.Sprintf("https://api.telegram.org/bot%s/%s", t.token, method)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(buf))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := t.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return fmt.Errorf("telegram: %s -> http %d", method, res.StatusCode)
	}
	return nil
}
