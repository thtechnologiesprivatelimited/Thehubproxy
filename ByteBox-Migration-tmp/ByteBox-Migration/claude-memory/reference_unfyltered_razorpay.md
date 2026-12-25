---
name: reference-unfyltered-razorpay
description: Unfyltered Razorpay payments — LIVE keys already on prod; client gets key_id from API; secret is server-only; webhook setup steps
metadata: 
  node_type: memory
  type: reference
  originSessionId: 68952516-23ff-43a9-9000-73ed92bccc7a
---

Razorpay powers Unfyltered's real-world payments (event tickets + ₹299 public-listing fee + dates deposits; IAP-exempt). As of 2026-06-21 it is **LIVE on prod and active in the running `unfyltered-api` container**: `RAZORPAY_KEY_ID=rzp_live_SoP5THPgwklCM4` + `RAZORPAY_KEY_SECRET` (fingerprint h8rd…EzSX) are in `/srv/unfyltered/.env`, so `payments.Enabled()` is true and checkout → server verify works today.

**Architecture — never hardcode anything in the app.** Backend creates the order server-side (`internal/payments/razorpay.go` `CreateOrder`, basic-auth keyID:secret) and the order response carries `key_id` to the client (`events_v2_handlers.go:510/818`); the Flutter app reads `key_id` from that response (`event_models.dart`). The **secret must NEVER ship in the binary** (decompilable → full account access). Checkout-callback verify = `VerifySignature` = HMAC(order_id|payment_id, **key_secret**) at `POST /v1/payments/razorpay/verify` (authed). Env names in `internal/config/config.go`: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`.

**Webhook backstop — `RAZORPAY_WEBHOOK_SECRET` is now SET on prod (2026-06-21).** A fresh `openssl rand -hex 24` (48-char) secret was generated, written to `/srv/unfyltered/.env`, and `api`+`worker` recreated (healthz green). The async safety net that still marks an order paid if the client dies before /verify. **Dashboard side still pending by Nikhil:** Razorpay Dashboard → Settings → Webhooks → Add New → URL **must include `https://`** = `https://api.unfyltered.com/v1/payments/razorpay/webhook` (typing it without the scheme is what throws "url: no scheme found for the url"), secret = the 48-char value in `.env` (NOT stored here — read it from `/srv/unfyltered/.env` if needed), active events **payment.captured + order.paid** (the only two `payments_handlers.go:197` acts on). Note: event purchases ALREADY work without the webhook (synchronous /verify uses key_secret); the webhook is purely the backstop. Webhook verify = `VerifyWebhookSignature` = HMAC(rawBody, webhook_secret). See [[reference-unfyltered-backend-deploy]] and [[project-unfyltered]].
