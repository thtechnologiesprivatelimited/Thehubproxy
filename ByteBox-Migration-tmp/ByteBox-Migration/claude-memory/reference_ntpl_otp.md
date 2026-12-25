---
name: reference-ntpl-otp
description: "NTPL cross-brand OTP/phone-verification strategy — keep MSG91, build a shared \"Netsphere OTP\" service; DLT is the real issue, not the vendor"
metadata: 
  node_type: memory
  type: reference
  originSessionId: c2dd7001-1e4d-4a16-a9c1-1585ad5a529f
---

Company-wide OTP decision for NTPL (Netsphere Technologies Pvt Ltd) across all brands (Zyno, ByteBox, Shubhly, Unfyltered, + future). Researched 2026-06-15 (5-angle web research workflow).

**VERDICT: keep MSG91, do NOT migrate to Twilio.** The "users not getting OTP" pain is a **DLT** problem (template/header registration scrubbed at Jio/Airtel/Vi/BSNL) — carrier-side and identical on every vendor. Switching gains nothing and costs ~3×.

> **RE-CONFIRMED by a deeper 2026-06-17 research pass (adversarially verified, high-confidence):** MSG91 stays #1 for the India-first portfolio. Load-bearing facts that survived 3-vote verification: (a) the MSG91 **OTP Widget itself is FREE** — no monthly/platform fee, pure pay-per-message (only a ~₹1,000 drawable wallet min) → one shared 'netsphere' account fanning out to every brand is economically clean; (b) the widget is genuinely **multi-channel in one component** (SMS, Voice ₹1, Email ₹0.03, WhatsApp, + "Invisible OTP" ~6s silent number-verify → JWT); (c) India **WhatsApp OTP = ₹0.115/OTP** (Meta auth rate, no markup, ex-GST); (d) **DLT is vendor-agnostic + the Entity ID is PORTABLE** across vendors → switching buys zero DLT relief. Twilio (~10× India SMS) and Kaleyra (couldn't surface a hosted widget / India DLT / India pricing on its own pages) stay weaker. Caveat: the runner-up + MSG91-Flutter-SDK comparison votes were rate-limited (0-0 abstain), so only the #1 verdict is citation-grade. **Switch ONLY if a brand's center of gravity moves outside India** (then dual-vendor: MSG91-India + Twilio-global). Re-check the ₹0.115 figure before any contract (Meta INR billing changed 2026-01-01).
- **Cost:** MSG91 ~₹0.15–0.18/OTP vs Twilio ~₹0.45 + $0.05/verification + forex. Kaleyra/Gupshup ~₹0.17–0.18.
- **MSG91 already fits multi-brand:** subaccounts = per-brand login+wallet under one master (billing rolls up). And SendOTP already supports SMS→Voice→WhatsApp auto-failover (just enable it).
- **Avoid for India:** Twilio/Plivo/AWS (3× cost, you still own DLT), **Vonage dropped domestic India SMS Mar 2025**, Firebase Phone Auth (no DLT/sender control).
- **Runner-up = Kaleyra (Tata Communications)** — switch ONLY if MSG91 *support* (not config) is the blocker; it publishes an SLA + manages DLT.
- **WhatsApp auth is now cheaper than SMS (~₹0.115, domestic India unaffected by the int'l hike)** but Meta gates auth templates behind ~2000 convos/day/number → keep WhatsApp as FALLBACK until a brand qualifies.

**DLT reality (unavoidable, any vendor):** one Principal Entity (NTPL) ~₹5,900 once + ~₹5,900 per brand header; templates free but must be DLT-approved AND match sent text character-for-character; OTP category MUST be Service Implicit/Inferred or DND drops it; `{#var#}` (DLT) maps to MSG91 `##var##`.

**Per-brand SMS template (register one header + this text per brand):**
`{#var#} is your <Brand> verification code. Valid for 10 minutes. Do not share this code with anyone. - <Brand>`
Headers: Zyno `ZYNOTP`, ByteBox `BYTBOX`, Shubhly `SHUBLY`, Unfyltered `UNFYLT`.

**Architecture — "Netsphere OTP" shared service:** one internal microservice all brands call: `POST /otp/send {brand_id,phone,channel?}` + `POST /otp/verify {request_id,code}`. Owns a per-brand config table (dlt_header, template_id, flow_id, channel_prefs), the SMS→WhatsApp→voice waterfall, code policy (6-digit, 10-min, same-code-on-resend), and fraud controls (per-number+IP rate limit 1/30s, **+91 allow-list**, CAPTCHA, risk-score BEFORE send — SMS-pumping losses >$1.2B/yr). Provider stays swappable behind it.

**Immediate fix (also the Unfyltered live-OTP fix):** Phase 0 = DLT audit per brand (header↔template association, exact text match, Service category, Flow↔Template mapping, var syntax). For Unfyltered specifically: `MSG91_OTP_TEMPLATE_ID` was EMPTY → create a DLT-approved SendOTP SMS template + set the env. See [[reference-unfyltered-release]] / [[project-unfyltered]].
Migration plan: P0 diagnose (no code) → P1 build Netsphere OTP svc, point at MSG91, cut over 1 brand → P2 enable failover + per-brand subaccounts → P3 roll out + monitor conversion-by-geo.
