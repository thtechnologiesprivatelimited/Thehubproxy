# ByteBox App (Flutter)

iOS + Android app for ByteBox — file browser, auto-backup, in-app video player,
and sharing. Talks to `bytebox-api`.

Stack: Flutter · Riverpod (Notifier API) · Dio · flutter_secure_storage.
Dark-first theme in `lib/core/theme.dart`.

## Run

```bash
flutter pub get
# iOS simulator reaches the API on localhost; Android emulator uses 10.0.2.2.
flutter run --dart-define=API_BASE_URL=http://localhost:8080          # iOS sim
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:8080           # Android emu
```

The API must be running (see `bytebox-api`).

## Structure

```
lib/core/env.dart         API base URL (--dart-define override)
lib/core/api_client.dart  Dio wrapper — bearer inject + transparent 401 refresh
lib/core/session.dart     Riverpod Notifier session (bootstrap from secure storage)
lib/core/models.dart      User / Folder / FileItem / Listing + formatBytes
lib/core/theme.dart       dark theme + brand tokens
lib/features/auth         email/password sign-in & registration
lib/features/files        drive (file browser)
lib/features/account      profile + storage meter + sign out
lib/app/root.dart         auth gate + bottom-tab shell (Files · Backup · Shared · Account)
```

## Status (Phase 0/1)

Working: email/password auth, session + transparent refresh, file browser (from
the API), account/storage meter, bottom-tab shell. Next: phone OTP + Google/Apple
sign-in (Phase 1), resumable + background camera-roll upload (Phase 2/4), HLS
player (Phase 3), share + save-to-ByteBox (Phase 4), store IAP (Phase 5).
