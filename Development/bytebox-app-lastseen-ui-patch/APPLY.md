# ByteBox — Last Seen & Online + Member-Limit UI (staged app patch)

These are the **client-side** changes for two features whose **backend is already live on prod (DB v32)**:
1. Last Seen & Online privacy — the 4th "My Contacts Except…" mode + exclude-contacts picker.
2. Group/Channel member limits — surfacing the server's "This channel/group is full" message.

They were built against the **+18** source. Apply them onto the **real b19 source** (the one with `google_mobile_ads` / the AdManager — NOT `~/Development/bytebox-app`, which is the stale +18 copy) so ads are preserved. No new pubspec dependencies are required; `flutter_contacts` and `apiClientProvider.updatePrivacy(Map)` already exist.

## 1. `lib/features/account/last_seen_privacy_screen.dart` — NEW FILE
Drop in as-is. Contains `LastSeenPrivacyScreen` (4 radio options) + `ExcludeContactsScreen` (searchable multi-select over `listContacts()`).

## 2. `lib/core/models.dart` — `PrivacySettings` (surgical)
Add field `final List<String> lastSeenExcept;` (default `const []`); in `fromJson` read `last_seen_except` (list→`toString()`); add `lastSeenExcept` to the constructor + `copyWith`.

## 3. `lib/features/account/privacy_screen.dart` (surgical)
- `import 'last_seen_privacy_screen.dart';`
- Replace the two `_VisibilityRow`s for **"Last seen"** and **"Online status"** with ONE `_NavRow` titled **"Last Seen & Online"** that pushes `LastSeenPrivacyScreen(initial: p, onChanged: (np) => setState(() => _p = np))`. Keep the "Profile photo" `_VisibilityRow` and all switches as-is.
- Add helper `_lastSeenLabel(String)` + the `_NavRow` widget (both included in the copied file).

## 4–6. Error surfacing on join (one-line each)
Replace the swallowed `catch (_)` with the server message via `apiErrorMessage` (already exported from `core/api_client.dart`):
- `lib/features/chat/channel_view_screen.dart` → `_subscribe()`: show `apiErrorMessage(e, fallback: 'Could not join this channel.')`.
- `lib/features/chat/group_info_screen.dart` → `_addMember()`: `_toast(apiErrorMessage(e, fallback: 'Could not add that user'))`.
- `lib/features/chat/chats_screen.dart` → join-by-token catch: `apiErrorMessage(e, fallback: 'Invalid or expired invite link')`.

## After applying
`flutter analyze` (was clean), then build **b20** (versionCode 20 > b19), publish new filename `bytebox-1.0.0-b20.apk`, bump `app_config.latest_build=20` + store_url. See the release runbook in memory `reference_bytebox_channels_b17`.
