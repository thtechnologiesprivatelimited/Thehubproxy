import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';

/// Root listing (folders + files). Invalidate after upload / create / delete.
final rootListingProvider = FutureProvider.autoDispose<Listing>(
  (ref) => ref.read(apiClientProvider).browse(),
);

final recentProvider = FutureProvider.autoDispose<List<FileItem>>(
  (ref) => ref.read(apiClientProvider).recentFiles(),
);

final starredProvider = FutureProvider.autoDispose<List<FileItem>>(
  (ref) => ref.read(apiClientProvider).starredFiles(),
);

final plansProvider = FutureProvider.autoDispose<List<Plan>>(
  (ref) => ref.read(apiClientProvider).listPlans(),
);

/// Recycle-bin contents (soft-deleted files + folders awaiting restore or purge).
final trashProvider = FutureProvider.autoDispose<({List<FileItem> files, List<Folder> folders})>(
  (ref) => ref.read(apiClientProvider).trash(),
);

/// In-app notification inbox plus the unread count.
final notificationsProvider =
    FutureProvider.autoDispose<({List<AppNotification> items, int unread})>(
  (ref) => ref.read(apiClientProvider).notifications(),
);

/// Lightweight unread badge for the home/app bar bell. Kept separate so it can
/// refresh without pulling the whole inbox.
final unreadCountProvider = FutureProvider.autoDispose<int>(
  (ref) => ref.read(apiClientProvider).unreadCount(),
);

/// Referral code + invite/earn totals.
final referralProvider = FutureProvider.autoDispose<ReferralStats>(
  (ref) => ref.read(apiClientProvider).referralStats(),
);

/// Active sign-in sessions for "manage devices".
final sessionsProvider = FutureProvider.autoDispose<List<SessionInfo>>(
  (ref) => ref.read(apiClientProvider).listSessions(),
);
