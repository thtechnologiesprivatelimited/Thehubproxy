// Package obs holds logging setup.
package obs

import (
	"log/slog"
	"os"
)

// NewLogger returns JSON logs in production (Loki-friendly), text in dev.
func NewLogger(prod bool) *slog.Logger {
	if prod {
		return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	}
	return slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelDebug}))
}
