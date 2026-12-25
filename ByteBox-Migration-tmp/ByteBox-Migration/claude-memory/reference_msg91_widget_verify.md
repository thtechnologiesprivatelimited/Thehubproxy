---
name: reference_msg91_widget_verify
description: "MSG91 OTP-widget server verify — the verified phone is in the verifyAccessToken RESPONSE.message, NOT the access-token JWT; reusable playbook for all NTPL apps"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 37f29864-1713-4dba-8f1f-0f1a5571b909
---

Cross-project playbook for integrating the **MSG91 hosted OTP Widget** (`sendotp_flutter_sdk` / JS SDK) with a backend that issues its own session. Learned the hard way on Unfyltered (2026-06-17); applies to every NTPL brand that uses MSG91 widget phone-auth. Relates to [[reference_ntpl_otp]], [[reference_unfyltered_auth]], [[project_unfyltered_v11]].

## The core gotcha (this is the whole fix)
The widget's **access-token JWT payload contains only `{requestId, companyId}` — NO phone number.** So do **NOT** try to decode the access token to get the verified phone (it fails closed: "token carried no identifier (claims seen: [requestId companyId])").

The verified phone is returned by the **server-side `verifyAccessToken` call, in `response.message`**:
```
POST https://control.msg91.com/api/v5/widget/verifyAccessToken
{ "authkey": "<account authkey>", "access-token": "<jwt from widget verifyOTP>" }
→  {"type":"success","message":"917879232321"}      // message == verified phone (CC+number)
```
Use `message` as the verified identifier. It's **server-authoritative** (MSG91 resolved it from authkey+token), so it's safe — never trust a client-supplied phone (that's an account-takeover hole). Backend pattern: prefer `response.message` if it looks like a phone (8–15 digits); fall back to JWT claims (`identifier/mobile/phone/number/msisdn`) for older widget builds that embed it there.

## authkey is IP-whitelisted
`verifyAccessToken` returns `{"type":"error","message":"AuthenticationFailure","code":"418"}` from a **non-whitelisted IP** (e.g. a dev laptop) even with the correct authkey — it succeeds only from the whitelisted **prod server IP**. So test it from the server, not locally. (authkey format `515542AeKOWkV16a01e7baP1` looks like the widget tokenAuth — both start with the companyId `515542` = the shared **netsphere** MSG91 account.)

## Each brand needs its OWN MOBILE-enabled widget
A **web-only** widget (domain-locked, e.g. Shubhly's `36656b6d…`) rejects native-app sends with `"Mobile requests are not allowed for this widget"`. When creating a widget, choose **Mobile Integration**. `widgetId` differs per widget; **`tokenAuth` is account-level (shared across all widgets in the account)**. Unfyltered's mobile widget = `3666716c3556333531323737`.

## Full REST flow (to reproduce/test without the app)
The SDK just wraps these. Base `https://control.msg91.com/api/v5/widget`:
1. **sendOtpMobile** — `POST {widgetId,tokenAuth,identifier}` → **302 redirect** to `https://otpwidget.msg91.com/api/sendOtpMobile?...` (follow as **GET**) → `{message:<reqId>,type:success}`. `otpwidget.msg91.com` is an AWS Elastic Beanstalk host; if the local resolver can't find it, force it: `curl --resolve otpwidget.msg91.com:443:3.111.254.66`. identifier = `91`+10-digit (no `+`).
2. **verifyOtp** — `POST {widgetId,tokenAuth,reqId,otp}` → **direct 200** `{message:<accessToken>,type:success}` (NO redirect — don't `-o /dev/null` or you discard the token AND consume the OTP).
3. **verifyAccessToken** — `POST {authkey,"access-token":<token>}` → `{message:<phone>,type:success}` (see above).
4. **retryOtp** — `POST {widgetId,tokenAuth,reqId,retryChannel?}` for resend (11=SMS, 4=Voice). Respects the widget's Resend-After (Unfyltered widget = 15s) + Resend-Count caps; expiry 15 min.

## Unfyltered implementation
`unfyltered-api/internal/msg91widget/verify.go` — `Verify()` now returns `body.Message` (phone) with an `isPhoneLike()` guard + `identifierFromToken()` fallback. Shipped to prod `origin/main b30535f` (2026-06-17), deployed via `ssh root@91.99.100.173 'bash /srv/unfyltered/deploy.sh'`. App side: `lib/features/auth/data/msg91_service.dart` (sendOtp/verifyOtp/retryOtp + standardized user messages).
