package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/revenuecat"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// Store billing (Google Play via RevenueCat).
//
// Grant model: the RevenueCat webhook is the sole grant authority. It writes a
// row per (user, product) into `subscriptions`, then recomputes `users.plan`
// from whether ANY live row remains -- so cancelling one product while another
// is live never drops the plan, and a refund cuts access immediately.
//
// Razorpay handlers below remain stubs; the web rail was never built.

const webhookBodyLimit = 1 << 20 // 1 MiB

func (d *Deps) handleRazorpaySubscribe(w http.ResponseWriter, r *http.Request) {
	writeErr(w, http.StatusNotImplemented, "not_implemented", "web billing is not enabled")
}

func (d *Deps) handleRazorpayWebhook(w http.ResponseWriter, r *http.Request) {
	// Always 200 so Razorpay stops retrying; the rail is not implemented.
	writeJSON(w, http.StatusOK, map[string]any{"received": true})
}

// handleRevenueCatWebhook is the grant authority. Public route, bearer-authed.
func (d *Deps) handleRevenueCatWebhook(w http.ResponseWriter, r *http.Request) {
	if !revenuecat.ValidBearer(r.Header.Get("Authorization"), d.RCWebhookToken) {
		// Fail-closed: an unset token rejects everything rather than accepting
		// everything. Logged at warn so a token drift is diagnosable without
		// having to guess (RevenueCat never shows the header back).
		d.Log.Warn("revenuecat webhook: bad token", "has_token", d.RCWebhookToken != "")
		writeErr(w, http.StatusUnauthorized, "unauthorized", "bad webhook token")
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, webhookBodyLimit))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_body", "could not read body")
		return
	}
	ev, err := revenuecat.Parse(body)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_json", "could not parse event")
		return
	}

	// Idempotency key: RevenueCat's event id, else a content hash.
	externalID := ev.ID
	if externalID == "" {
		sum := sha256.Sum256(body)
		externalID = hex.EncodeToString(sum[:])
	}

	// Loud, unconditional alarm for the failure that shipped in 1.2.0/1.2.1: the
	// app configured RevenueCat anonymously, so every app_user_id was
	// "$RCAnonymousID:..." and no purchase could ever be matched to an account.
	//
	// This check lives HERE, before Classify, on purpose. Down in
	// writeRCSubscription it is unreachable for TEST and SUBSCRIBER_ALIAS events
	// (Classify sends them to ActionIgnore first), so the one delivery an
	// operator actually triggers during setup — the dashboard's "send test
	// event" — never tripped it. That is why the bug went out unnoticed.
	if ev.AppUserID != "" {
		if _, err := uuid.Parse(ev.AppUserID); err != nil {
			d.Log.Error("revenuecat: app_user_id is not our user UUID — purchases from this client CANNOT be granted",
				"app_user_id", ev.AppUserID, "event", ev.ID, "type", ev.Type, "product", ev.ProductID)
		}
	}

	ctx := r.Context()
	claimed, err := d.St.Q.WebhookClaim(ctx, db.WebhookClaimParams{
		Provider: "revenuecat", ExternalID: externalID, Payload: body,
	})
	if err != nil {
		d.Log.Error("revenuecat webhook: claim failed", "err", err)
		writeErr(w, http.StatusInternalServerError, "db_error", "could not claim delivery")
		return
	}
	if claimed == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"status": "duplicate"})
		return
	}

	status, err := d.applyRCEvent(ctx, ev)
	if err != nil {
		// Leave processed_at NULL so RevenueCat's retry re-claims the work.
		d.Log.Error("revenuecat webhook: apply failed",
			"err", err, "type", ev.Type, "user", ev.AppUserID, "product", ev.ProductID)
		writeErr(w, http.StatusInternalServerError, "apply_failed", "could not apply event")
		return
	}
	if err := d.St.Q.WebhookMarkProcessed(ctx, db.WebhookMarkProcessedParams{
		Provider: "revenuecat", ExternalID: externalID,
	}); err != nil {
		d.Log.Error("revenuecat webhook: mark processed failed", "err", err)
	}

	d.Log.Info("revenuecat webhook applied",
		"type", ev.Type, "status", status, "product", ev.ProductID,
		"sandbox", ev.Sandbox(), "user", ev.AppUserID)
	writeJSON(w, http.StatusOK, map[string]any{"status": status})
}

// applyRCEvent routes one event onto the ledger. Returns a short status word.
func (d *Deps) applyRCEvent(ctx context.Context, ev revenuecat.Event) (string, error) {
	// Coin packs first: a product id lives in coinProducts OR premiumProducts,
	// never both, and Classify() ignores coin ids anyway (PlanFor == ""), so
	// the two rails cannot double-apply one event.
	if act := revenuecat.ClassifyCoin(ev); act != revenuecat.CoinIgnore {
		return d.applyCoinEvent(ctx, ev, act)
	}
	switch revenuecat.Classify(ev) {
	case revenuecat.ActionActive:
		if err := d.writeRCSubscription(ctx, ev, "active"); err != nil {
			return "", err
		}
		return "ok", nil

	case revenuecat.ActionExpire:
		if err := d.writeRCSubscription(ctx, ev, "expired"); err != nil {
			return "", err
		}
		return "revoked", nil

	case revenuecat.ActionTransfer:
		// Play's default behaviour moves a purchase between app_user_ids. If
		// this were ack'd and ignored, the LOSING account would keep premium
		// while the gaining one also got it.
		//
		// The recipient grant needs the RevenueCat REST client. Refuse the whole
		// delivery when it isn't configured rather than running the revoke half:
		// otherwise a missing RC_SECRET_API_KEY turns a transfer into a pure
		// revocation — sender stripped, recipient never granted.
		if !d.RC.Configured() {
			return "", errors.New("transfer: revenuecat client not configured")
		}
		// Grant the RECIPIENT before stripping the sender. syncUserFromRC's
		// lenient contract ("not active" == nil) is wrong here: RC's read model
		// can lag its own webhook, and acking on a stale read leaves the sender
		// revoked with the recipient granted nothing, permanently. So require a
		// confirmed active entitlement — anything else errors, processed_at
		// stays NULL, and RC's retry hits a caught-up read model.
		for _, to := range ev.TransferredTo {
			uid, err := uuid.Parse(to)
			if err != nil {
				continue
			}
			st, err := d.RC.Fetch(ctx, uid.String())
			if err != nil {
				return "", fmt.Errorf("transfer: fetch recipient %s: %w", uid, err)
			}
			if !st.Active || st.ProductID == "" {
				return "", fmt.Errorf("transfer: recipient %s not yet active in RC read model (active=%v product=%q)",
					uid, st.Active, st.ProductID)
			}
			if err := d.syncUserFromRC(ctx, uid); err != nil {
				return "", fmt.Errorf("transfer: grant recipient %s: %w", uid, err)
			}
		}
		for _, from := range ev.TransferredFrom {
			if uid, err := uuid.Parse(from); err == nil {
				if err := d.expireUserRCRows(ctx, uid); err != nil {
					return "", err
				}
				if err := d.recomputePlan(ctx, uid); err != nil {
					return "", err
				}
				// The losing side never asked for this — Play moves the purchase
				// automatically when the same Google account restores on another
				// ByteBox login. Silence here reads as "my Premium vanished".
				d.notify(ctx, uid, "system", "Premium moved to another account",
					"Your Premium now belongs to a different ByteBox account signed in with the same Google account. If this wasn't you, open ByteBox there and tap Restore purchases.",
					"/account")
			}
		}
		return "transferred", nil

	default:
		return "ignored", nil
	}
}

// writeRCSubscription upserts the ledger row then recomputes the user's plan.
func (d *Deps) writeRCSubscription(ctx context.Context, ev revenuecat.Event, status string) error {
	uid, err := uuid.Parse(ev.AppUserID)
	if err != nil {
		// Anonymous RevenueCat id ($RCAnonymousID...) -- the app configured
		// without our user id. Nothing to grant against.
		d.Log.Warn("revenuecat: non-uuid app_user_id", "app_user_id", ev.AppUserID)
		return nil
	}
	if _, err := d.St.Q.GetUserByID(ctx, uid); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// Ack (a retry can't conjure the row) but never silently: this is a
			// real purchase landing on an account we don't have.
			d.Log.Error("revenuecat: purchase for unknown user — money taken, nothing granted",
				"user", uid, "event", ev.ID, "product", ev.ProductID)
			return nil
		}
		return err
	}

	plan := revenuecat.PlanFor(ev.ProductID)
	if plan == "" {
		return nil
	}
	base := revenuecat.BaseProductID(ev.ProductID)
	store := ev.NormalizedStore()
	rawProduct := ev.ProductID
	eventAt := ev.EventTime()

	// One row per (user, product) -- deterministic from any event shape, and it
	// makes a monthly->yearly change resolve naturally: the new row goes active
	// while the old one expires.
	external := ev.AppUserID + ":" + base

	var expiry *time.Time
	if status == "active" {
		expiry = ev.Expiry()
		// A lifetime grant (dashboard promo, non-renewing purchase) carries no
		// expiration_at_ms. SubscriptionActiveCountForUser deliberately does
		// NOT count a NULL current_period_end as active, so such a grant would
		// write a row, log "ok", and leave the user on free with no error
		// anywhere. Anchor it far out instead: still finite, so the sweeper
		// keeps working, but effectively permanent.
		if expiry == nil {
			far := time.Now().UTC().AddDate(10, 0, 0)
			expiry = &far
		}
	} else {
		now := time.Now().UTC()
		expiry = &now // revoked: ended as of now
	}

	if err := d.St.Q.SubscriptionUpsertFromRC(ctx, db.SubscriptionUpsertFromRCParams{
		UserID:           uid,
		PlanID:           plan,
		ExternalID:       &external,
		Status:           status,
		CurrentPeriodEnd: expiry,
		Store:            &store,
		ProductID:        &rawProduct,
		RcEventAt:        &eventAt,
	}); err != nil {
		return err
	}
	return d.recomputePlan(ctx, uid)
}

// recomputePlan sets users.plan from whether any live subscription remains.
// Quota follows the plan automatically (free = 1 TiB, premium = unlimited).
func (d *Deps) recomputePlan(ctx context.Context, uid uuid.UUID) error {
	n, err := d.St.Q.SubscriptionActiveCountForUser(ctx, uid)
	if err != nil {
		return err
	}
	plan := revenuecat.PlanFree
	if n > 0 {
		plan = revenuecat.PlanPremium
	}
	return d.St.Q.SetUserPlanByID(ctx, db.SetUserPlanByIDParams{ID: uid, Plan: plan})
}

func (d *Deps) expireUserRCRows(ctx context.Context, uid uuid.UUID) error {
	_, err := d.St.Pool.Exec(ctx,
		`UPDATE subscriptions SET status = 'expired', current_period_end = now(), updated_at = now()
		   WHERE user_id = $1 AND provider = 'revenuecat' AND status = 'active'`, uid)
	return err
}

// handleRevenueCatSync reconciles one user against RevenueCat's authoritative
// state. Authed; the app polls it right after a purchase so the plan flips
// without waiting on webhook delivery.
//
// SECURITY: the request body is intentionally ignored. Granting from a
// client-supplied CustomerInfo blob is an entitlement-forgery hole -- any
// authed user could POST a crafted payload awarding themselves perpetual
// premium. State is re-fetched server-side with the project secret key.
func (d *Deps) handleRevenueCatSync(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in required")
		return
	}
	if !d.RC.Configured() {
		writeErr(w, http.StatusServiceUnavailable, "billing_unconfigured", "billing is not configured")
		return
	}
	if err := d.syncUserFromRC(r.Context(), uid); err != nil {
		d.Log.Warn("revenuecat sync failed", "user", uid, "err", err)
		// Degrade to reporting current server truth rather than erroring: the
		// webhook may still land, and the client polls.
	}
	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load user")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"plan":    u.Plan,
		"premium": u.Plan != revenuecat.PlanFree,
	})
}

// syncUserFromRC pulls authoritative state and GRANTS/EXTENDS only. It never
// revokes: an RC outage or a transient error must not look like a cancellation.
// Revocation is the webhook's job, with the sweeper as the backstop.
func (d *Deps) syncUserFromRC(ctx context.Context, uid uuid.UUID) error {
	if !d.RC.Configured() {
		return nil
	}
	st, err := d.RC.Fetch(ctx, uid.String())
	if err != nil {
		return err
	}
	if !st.Active {
		return nil
	}
	// A product we can't resolve would write an empty external_id that no
	// webhook could ever address, pinning the user to premium forever.
	if st.ProductID == "" {
		d.Log.Warn("revenuecat sync: active but product unresolved", "user", uid)
		return nil
	}
	base := revenuecat.BaseProductID(st.ProductID)
	external := uid.String() + ":" + base
	store := st.Store
	if store == "" {
		store = "play_store"
	}
	product := st.ProductID
	syncedAt := time.Now().UTC()
	if err := d.St.Q.SubscriptionUpsertFromRC(ctx, db.SubscriptionUpsertFromRCParams{
		UserID:           uid,
		PlanID:           revenuecat.PlanPremium,
		ExternalID:       &external,
		Status:           "active",
		CurrentPeriodEnd: st.ExpiresAt,
		Store:            &store,
		ProductID:        &product,
		// Anchor at now so a later-delivered STALE webhook (an older
		// event_timestamp, e.g. a backfilled EXPIRATION for a superseded
		// product) is a no-op under the strict '<' guard.
		RcEventAt: &syncedAt,
	}); err != nil {
		return err
	}
	return d.recomputePlan(ctx, uid)
}

// StartSubscriptionSweeper flips lapsed subscribers back to free.
//
// This is NOT optional. users.plan carries no expiry of its own, so a single
// missed EXPIRATION webhook (RevenueCat outage, Cloudflare blocking the
// delivery, token drift) would otherwise grant free premium indefinitely.
// Runs at boot then hourly.
func (d *Deps) StartSubscriptionSweeper(ctx context.Context) {
	go func() {
		d.sweepExpiredSubscriptions(ctx)
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				d.sweepExpiredSubscriptions(ctx)
			}
		}
	}()
}

func (d *Deps) sweepExpiredSubscriptions(ctx context.Context) {
	d.checkWebhookFreshness(ctx)
	if err := d.St.Q.SubscriptionExpireStale(ctx); err != nil {
		d.Log.Error("sweeper: could not expire stale subscriptions", "err", err)
		return
	}
	ids, err := d.St.Q.SubscriptionsExpiredUserIDs(ctx, 500)
	if err != nil {
		d.Log.Error("sweeper: could not list lapsed users", "err", err)
		return
	}
	var n int
	for _, uid := range ids {
		// Never downgrade a PAYING user on local evidence alone. The local
		// ledger goes stale the moment one RENEWAL webhook is lost (RC outage,
		// Cloudflare 403, token drift) — the sweeper firing then would cut off
		// someone whose money RevenueCat already took. Re-check RC first:
		// syncUserFromRC re-upserts a live row if the entitlement still stands,
		// and recomputePlan then keeps premium; only a confirmed lapse (or an
		// account RC has nothing for) actually drops to free.
		if d.RC.Configured() {
			if err := d.syncUserFromRC(ctx, uid); err != nil {
				// RC unreachable — skip this cycle rather than guess. The next
				// hourly pass retries; a paying user keeping premium one hour
				// too long beats a paying user losing it wrongly.
				d.Log.Warn("sweeper: RC recheck failed, downgrade skipped", "user", uid, "err", err)
				continue
			}
			if err := d.recomputePlan(ctx, uid); err != nil {
				d.Log.Error("sweeper: could not recompute plan", "user", uid, "err", err)
				continue
			}
			n++
			continue
		}
		// No RC client (dev / unconfigured) — the old blind downgrade is all
		// there is.
		if err := d.St.Q.SetUserPlanByID(ctx, db.SetUserPlanByIDParams{
			ID: uid, Plan: revenuecat.PlanFree,
		}); err != nil {
			d.Log.Error("sweeper: could not downgrade", "user", uid, "err", err)
			continue
		}
		n++
	}
	if n > 0 {
		d.Log.Info("sweeper: reconciled lapsed subscribers", "count", n)
	}
}

// checkWebhookFreshness alarms when the RevenueCat webhook goes silent.
//
// The webhook is the sole grant authority and webhook_events was write-only:
// a dead delivery path (rotated bearer token, Cloudflare rule eating POSTs —
// the exact failure the sibling app hit) was previously discoverable only via
// user complaints. With live weekly subscriptions renewing daily, >36h of
// silence while active subs exist cannot be organic. Alerts at most once per
// 24h: always to the log, and by email when SMTP is configured.
func (d *Deps) checkWebhookFreshness(ctx context.Context) {
	var last time.Time
	err := d.St.Pool.QueryRow(ctx, `
		SELECT coalesce(max(received_at), 'epoch'::timestamptz)
		  FROM webhook_events WHERE provider = 'revenuecat'`).Scan(&last)
	if err != nil {
		d.Log.Error("webhook canary: freshness query failed", "err", err)
		return
	}
	var active int64
	if err := d.St.Pool.QueryRow(ctx, `
		SELECT count(*) FROM subscriptions
		 WHERE provider = 'revenuecat' AND status = 'active'
		   AND current_period_end IS NOT NULL AND current_period_end > now()`).Scan(&active); err != nil {
		d.Log.Error("webhook canary: active-subs query failed", "err", err)
		return
	}
	silence := time.Since(last)
	if active == 0 || silence < 36*time.Hour {
		return
	}
	if time.Since(d.lastWebhookAlert) < 24*time.Hour {
		return
	}
	d.lastWebhookAlert = time.Now()
	d.Log.Error("webhook canary: RevenueCat webhook is SILENT — renewals/refunds are not landing",
		"last_delivery", last.UTC().Format(time.RFC3339), "active_subs", active)
	if d.Email.Enabled() {
		go func() {
			if err := d.Email.Send("netsphere.official@gmail.com",
				"[ByteBox] RevenueCat webhook silent",
				fmt.Sprintf("No RevenueCat webhook delivery since %s while %d subscriptions are active.\n\n"+
					"Check: RC dashboard webhook logs, the bearer token, and Cloudflare rules on the API host.\n"+
					"Grants still work via /billing/revenuecat/sync polling; refunds and renewals ledger updates do not.",
					last.UTC().Format(time.RFC3339), active)); err != nil {
				d.Log.Warn("webhook canary: alert email failed", "err", err)
			}
		}()
	}
}

func (d *Deps) handleInternalStats(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"service": "bytebox-api", "status": "ok"})
}
