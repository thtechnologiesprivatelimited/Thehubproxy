import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import '../files/files_providers.dart';

/// Manage devices: every active sign-in session (one per live refresh token).
class SessionsScreen extends ConsumerWidget {
  const SessionsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final sessions = ref.watch(sessionsProvider);
    return AuroraScaffold(
      appBar: AppBar(title: Text('Manage Devices', style: AppText.title())),
      body: sessions.when(
        loading: () => const Center(child: CircularProgressIndicator(color: AppColors.primary)),
        error: (e, _) => Center(child: Text('Could not load devices', style: AppText.body(color: AppColors.textSecondary))),
        data: (list) => ListView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 40),
          children: [
            Text('You are signed in on ${list.length} device${list.length == 1 ? '' : 's'}.', style: AppText.caption()),
            const SizedBox(height: 14),
            for (final s in list)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: _SessionRow(session: s),
              ),
            if (list.length > 1) ...[
              const SizedBox(height: 12),
              _SignOutOthers(),
            ],
          ],
        ),
      ),
    );
  }
}

class _SessionRow extends ConsumerWidget {
  final SessionInfo session;
  const _SessionRow({required this.session});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return SolidCard(
      padding: const EdgeInsets.fromLTRB(14, 12, 8, 12),
      child: Row(
        children: [
          Icon(_deviceIcon(session.userAgent), color: AppColors.primary, size: 22),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(_deviceLabel(session.userAgent), maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
                const SizedBox(height: 2),
                Text('Signed in ${_date(session.createdAt)}', style: AppText.caption()),
              ],
            ),
          ),
          TextButton(
            onPressed: () async {
              final messenger = ScaffoldMessenger.of(context);
              await ref.read(apiClientProvider).revokeSession(session.id);
              ref.invalidate(sessionsProvider);
              messenger.showSnackBar(const SnackBar(content: Text('Device signed out')));
            },
            child: Text('Revoke', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700)),
          ),
        ],
      ),
    );
  }
}

class _SignOutOthers extends ConsumerWidget {
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return SolidCard(
      onTap: () async {
        final messenger = ScaffoldMessenger.of(context);
        await ref.read(apiClientProvider).revokeAllSessions();
        ref.invalidate(sessionsProvider);
        messenger.showSnackBar(const SnackBar(content: Text('Signed out of all devices')));
      },
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 15),
      child: Row(
        children: [
          const Icon(Icons.logout_rounded, color: AppColors.danger, size: 20),
          const SizedBox(width: 14),
          Text('Sign out of all devices', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700)),
        ],
      ),
    );
  }
}

IconData _deviceIcon(String? ua) {
  final u = (ua ?? '').toLowerCase();
  if (u.contains('iphone') || u.contains('android') || u.contains('dart') || u.contains('okhttp')) {
    return Icons.smartphone_rounded;
  }
  if (u.contains('ipad') || u.contains('tablet')) return Icons.tablet_rounded;
  return Icons.devices_rounded;
}

String _deviceLabel(String? ua) {
  final u = (ua ?? '').toLowerCase();
  if (u.contains('iphone')) return 'iPhone';
  if (u.contains('ipad')) return 'iPad';
  if (u.contains('android') || u.contains('okhttp')) return 'Android device';
  if (u.contains('dart')) return 'ByteBox app';
  if (ua == null || ua.isEmpty) return 'Unknown device';
  return ua.length > 28 ? '${ua.substring(0, 28)}…' : ua;
}

String _date(String? iso) {
  if (iso == null) return 'recently';
  final t = DateTime.tryParse(iso);
  if (t == null) return 'recently';
  final d = DateTime.now().difference(t.toLocal());
  if (d.inDays >= 1) return '${d.inDays}d ago';
  if (d.inHours >= 1) return '${d.inHours}h ago';
  return 'just now';
}
