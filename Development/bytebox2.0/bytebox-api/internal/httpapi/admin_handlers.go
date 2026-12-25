package httpapi

import (
	"net/http"
	"strings"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// handleAdminPing is a trivial authed health check. The admin SPA calls it after
// the operator pastes the internal token to confirm the token is valid before
// showing the dashboard.
func (d *Deps) handleAdminPing(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func appConfigJSON(c db.AppConfig) map[string]any {
	return map[string]any{
		"force_enabled": c.ForceEnabled,
		"skippable":     c.Skippable,
		"min_build":     c.MinBuild,
		"latest_build":  c.LatestBuild,
		"latest_name":   c.LatestName,
		"store_url":     c.StoreUrl,
		"force_message": c.ForceMessage,
		"soft_message":  c.SoftMessage,
		"updated_at":    c.UpdatedAt,
	}
}

// handleGetAppConfig returns the current force-update / version-gate config.
func (d *Deps) handleGetAppConfig(w http.ResponseWriter, r *http.Request) {
	cfg := d.effectiveAppConfig(r.Context())
	writeJSON(w, http.StatusOK, appConfigJSON(cfg))
}

// handleUpdateAppConfig updates the singleton version-gate config. Takes effect
// immediately on the next /v1/version call — no redeploy.
func (d *Deps) handleUpdateAppConfig(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ForceEnabled bool   `json:"force_enabled"`
		Skippable    bool   `json:"skippable"`
		MinBuild     int32  `json:"min_build"`
		LatestBuild  int32  `json:"latest_build"`
		LatestName   string `json:"latest_name"`
		StoreURL     string `json:"store_url"`
		ForceMessage string `json:"force_message"`
		SoftMessage  string `json:"soft_message"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.LatestName = strings.TrimSpace(body.LatestName)
	body.StoreURL = strings.TrimSpace(body.StoreURL)
	body.ForceMessage = strings.TrimSpace(body.ForceMessage)
	body.SoftMessage = strings.TrimSpace(body.SoftMessage)

	if body.MinBuild < 0 || body.LatestBuild < 0 {
		writeErr(w, http.StatusBadRequest, "invalid_request", "build numbers must be non-negative")
		return
	}
	if body.StoreURL == "" {
		writeErr(w, http.StatusBadRequest, "invalid_request", "store_url is required")
		return
	}

	cfg, err := d.St.Q.UpdateAppConfig(r.Context(), db.UpdateAppConfigParams{
		ForceEnabled: body.ForceEnabled,
		Skippable:    body.Skippable,
		MinBuild:     body.MinBuild,
		LatestBuild:  body.LatestBuild,
		LatestName:   body.LatestName,
		StoreUrl:     body.StoreURL,
		ForceMessage: body.ForceMessage,
		SoftMessage:  body.SoftMessage,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update app config")
		return
	}
	writeJSON(w, http.StatusOK, appConfigJSON(cfg))
}
