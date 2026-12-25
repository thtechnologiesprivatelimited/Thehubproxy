package httpapi

import (
	"net/http"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// pushBonusBytes is the one-time reward for turning on notifications: 5 GB.
//
// Storage, not ByteCoins, on purpose — the marketplace is still dark on prod,
// so coins have nowhere to be spent, while the storage number is on the Home
// card every session. 5 GB matches the referral reward, so the two incentives
// read as one system.
const pushBonusBytes int64 = 5 << 30

// handleClaimPushBonus grants the one-time notification opt-in bonus.
//
// The client calls this after the user actually GRANTS the permission (the
// server cannot observe OS notification state — a registered FCM token exists
// permission-or-not, so the client is necessarily the reporter). Idempotent by
// construction: the insert's PRIMARY KEY makes the second and every later call
// a no-op that reports already_claimed.
//
// Trust model, stated honestly: a tampered client could claim without
// granting. The stake is 5 GB of quota on a product whose free tier is 1 TB —
// the reward is psychological, not scarce — so the token-exists check below is
// deliberately the only gate. Do not bolt more verification onto this; there
// is nothing server-side that could verify it anyway.
//
// The grant notification doubles as the payoff: the user just enabled
// notifications, and the FIRST push they receive is the reward landing. That
// is the feature proving itself.
func (d *Deps) handleClaimPushBonus(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)

	// Minimum plausibility: an account claiming "notifications are on" must at
	// least have a registered device.
	rows, err := d.St.Q.ListUserDeviceTokens(r.Context(), uid)
	if err != nil || len(rows) == 0 {
		writeErr(w, http.StatusConflict, "no_device", "register this device for notifications first")
		return
	}

	tag, err := d.St.Pool.Exec(r.Context(), `
		INSERT INTO push_optin_bonus (user_id, bytes_granted)
		VALUES ($1, $2)
		ON CONFLICT (user_id) DO NOTHING`, uid, pushBonusBytes)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not claim the bonus")
		return
	}
	if tag.RowsAffected() == 0 {
		writeJSON(w, http.StatusOK, map[string]any{
			"granted": false, "already_claimed": true, "bytes": pushBonusBytes,
		})
		return
	}

	// AddQuotaBytes skips unlimited (-1) accounts by design; the bonus row
	// still records the claim so a later downgrade cannot re-claim.
	if err := d.St.Q.AddQuotaBytes(r.Context(), db.AddQuotaBytesParams{
		ID: uid, QuotaBytes: pushBonusBytes,
	}); err != nil {
		d.Log.Warn("push bonus: quota bump failed", "user", uid, "err", err)
	}

	// The reward arrives AS a notification — see the doc comment. Links to
	// /account, where the storage number it changed lives.
	d.notify(r.Context(), uid, "system", "+5 GB added",
		"Thanks for turning on notifications. 5 GB of extra storage is yours.", "/account")

	d.Log.Info("push bonus granted", "user", uid, "bytes", pushBonusBytes)
	writeJSON(w, http.StatusOK, map[string]any{
		"granted": true, "already_claimed": false, "bytes": pushBonusBytes,
	})
}
