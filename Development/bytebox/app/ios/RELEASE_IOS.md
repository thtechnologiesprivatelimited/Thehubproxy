# ByteBox iOS — App Store release runbook

## Prepared (done)
- Bundle id `app.bytebox.bytebox_app`, Info.plist (camera/photos usage strings + `bytebox://` URL scheme).
- `Runner/Runner.entitlements` → Associated Domains `applinks:byteboxapp.com` (Universal Links for `/s/<token>`).
- AASA file served at `https://byteboxapp.com/.well-known/apple-app-site-association` (needs your Team ID — see below).
- fastlane `beta` lane (`ios/fastlane/Fastfile`) + `ExportOptions.plist` (App Store Connect API upload).
- iOS app compiles release (`flutter build ios --no-codesign` verified).

## BLOCKED — I need these from you (cannot push without them)
1. **Apple Developer Program membership** (paid $99/yr) — confirm it's active.
2. **App Store Connect API key**: from App Store Connect → Users and Access → Integrations → App Store Connect API → generate a key with **App Manager** role. Give me:
   - the `.p8` file (AuthKey_XXXXXX.p8),
   - **Key ID** (10 chars),
   - **Issuer ID** (UUID).
3. Your **Team ID** (10 chars, Apple Developer → Membership).
4. (First time only) a 1024×1024 App Store **icon** if you want custom branding (otherwise I'll generate one from the ByteBox mark).

## Then I run (≈10–15 min)
1. Put the Team ID into `ExportOptions.plist` and the AASA (`REPLACE_TEAMID`), redeploy the AASA.
2. Wire `Runner.entitlements` into the Xcode project (Associated Domains capability).
3. Register the bundle id + create the app record in App Store Connect (fastlane `produce`, via the API key).
4. `cd ios && ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_P8=…/AuthKey.p8 fastlane beta`
   → builds the signed IPA → uploads to **TestFlight**.
5. Verify the build appears in App Store Connect / TestFlight; share the TestFlight invite.

## Notes
- Universal Links verify only once the AASA has the real Team ID and the app is signed with your team.
- Phone OTP tab is hidden (email/password launch) — same as Android.
- First App Store **review** for public release is manual (Apple, ~1–3 days); TestFlight internal testing is immediate.
