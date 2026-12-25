package httpapi

import (
	"context"
	"net/http"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// effectiveAppConfig resolves the live version-gate config: the admin-editable
// app_config row is the source of truth, but if the row is missing or the DB
// read fails we fall back to the env-seeded Deps values so the boot gate never
// breaks (fail-open). Returns the config and whether it came from the DB.
func (d *Deps) effectiveAppConfig(ctx context.Context) db.AppConfig {
	if cfg, err := d.St.Q.GetAppConfig(ctx); err == nil {
		return cfg
	}
	// Fallback mirrors the historical env-only behaviour.
	return db.AppConfig{
		ID:           1,
		ForceEnabled: true,
		Skippable:    false,
		MinBuild:     int32(d.AppMinBuild),
		LatestBuild:  int32(d.AppLatestBuild),
		LatestName:   d.AppLatestName,
		StoreUrl:     d.AppStoreURL,
		ForceMessage: d.AppUpdateMessage,
		SoftMessage:  d.AppUpdateMessage,
	}
}

// handleVersion serves the public mobile-app version gate. Clients call it at
// boot, compare their build number against min_build, and force an update when
// they're too old. Values come from the admin-editable app_config row (with an
// env fallback) so the minimum can be raised live without an app release.
//
// The legacy keys (min_build/latest_build/latest_name/store_url/message) are
// preserved for build-10 clients already in the wild; force_enabled/skippable/
// force_message/soft_message are additive for newer clients.
func (d *Deps) handleVersion(w http.ResponseWriter, r *http.Request) {
	cfg := d.effectiveAppConfig(r.Context())

	// force_enabled is the master switch: when off, never advertise a floor that
	// would hard-gate a client (min_build = 0 means "nothing is too old").
	minBuild := cfg.MinBuild
	if !cfg.ForceEnabled {
		minBuild = 0
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"min_build":     minBuild,
		"latest_build":  cfg.LatestBuild,
		"latest_name":   cfg.LatestName,
		"store_url":     cfg.StoreUrl,
		"message":       cfg.ForceMessage, // legacy single-message field
		"force_enabled": cfg.ForceEnabled,
		"skippable":     cfg.Skippable,
		"force_message": cfg.ForceMessage,
		"soft_message":  cfg.SoftMessage,
	})
}

// handleConfig serves public, cacheable client runtime config. Today it carries
// the ad knobs (kill-switch + frequency caps) read from the ads_config singleton
// via a raw query — no sqlc needed. Any DB blip falls back to defaults matching
// the client AdManager, so ads never break because config couldn't be read.
func (d *Deps) handleConfig(w http.ResponseWriter, r *http.Request) {
	adsEnabled, adsFreeOnly := true, true
	interstitialMin, appOpenMin := 75, 14400
	// Paywall kill-switch. Defaults FALSE so a build that ships before the
	// store catalog is verified cannot show a buy button; flip it in
	// ads_config to enable, no app release required.
	billingEnabled := false
	marketEnabled, coinsEnabled, earnEnabled := false, false, false
	_ = d.St.Pool.QueryRow(r.Context(),
		`SELECT ads_enabled, ads_free_only, ads_interstitial_min_sec, ads_appopen_min_sec,
		        billing_enabled, market_enabled, coins_enabled, earn_enabled
		   FROM ads_config WHERE id = 1`,
	).Scan(&adsEnabled, &adsFreeOnly, &interstitialMin, &appOpenMin, &billingEnabled,
		&marketEnabled, &coinsEnabled, &earnEnabled)

	// The flag alone is not enough to show a Buy button. Both grant rails must
	// actually be wired, or the paywall sits over a black hole: the webhook is
	// fail-closed on an empty token and /sync returns 503 billing_unconfigured,
	// so a purchase would be charged by Google and never granted. These are
	// deliberately not `required` config, so this state is reachable in prod.
	writeJSON(w, http.StatusOK, map[string]any{
		"ads_enabled":              adsEnabled,
		"ads_free_only":            adsFreeOnly,
		"ads_interstitial_min_sec": interstitialMin,
		"ads_appopen_min_sec":      appOpenMin,
		"billing_enabled":          billingEnabled && d.RC.Configured() && d.RCWebhookToken != "",
		// Marketplace kill-switches, same shape as billing_enabled. coins_enabled
		// is ANDed with the grant rails: a coin pack bought while the webhook is
		// unwired would be charged by Google and never credited.
		"market_enabled": marketEnabled,
		"coins_enabled":  coinsEnabled && d.RC.Configured() && d.RCWebhookToken != "",
		"earn_enabled":   earnEnabled,
	})
}
