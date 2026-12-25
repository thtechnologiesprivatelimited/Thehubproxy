package httpapi

import "net/http"

// Billing (Phase 5): Razorpay subscriptions on web, store IAP on mobile, unified
// into the subscriptions table so plan state is provider-agnostic. Routes wired
// now; signature verification + plan flips land with the billing work.

func (d *Deps) handleRazorpaySubscribe(w http.ResponseWriter, r *http.Request) {
	writeErr(w, http.StatusNotImplemented, "not_implemented", "billing lands in Phase 5")
}

func (d *Deps) handleRazorpayWebhook(w http.ResponseWriter, r *http.Request) {
	// Always 200 so Razorpay stops retrying during bring-up; verification + plan
	// updates are implemented in Phase 5.
	writeJSON(w, http.StatusOK, map[string]any{"received": true})
}

func (d *Deps) handleInternalStats(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"service": "bytebox-api", "status": "ok"})
}
