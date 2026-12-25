import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/nav_state.dart';
import '../../core/analytics.dart';
import '../../core/api_client.dart';
import '../../features/chat/realtime.dart';
import '../../features/upload/upload_sheet.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';

const _kChecklistDone = 'activation.checklist.dismissed';

/// A two-step "get started" card on Home, shown only to users who have done
/// neither thing yet.
///
/// The two steps are not a guess. Measured across users who signed up 2-30 days
/// ago: someone in a single channel (the one everybody is auto-joined to) comes
/// back for a second day 15.5% of the time, someone in two comes back 64.6% of
/// the time, and someone in three 85.1%. Uploading a single file moves the same
/// number from 16.7% to 45.5%. Almost nobody does either on their own: only 874
/// of 7,450 users have ever uploaded anything, and essentially the whole base
/// sits at exactly one channel.
///
/// So the card does two things and then gets out of the way. It disappears the
/// moment both are done, and it can be dismissed outright — an activation
/// prompt that outstays its welcome is just another thing to ignore.
class ActivationChecklist extends ConsumerStatefulWidget {
  const ActivationChecklist({super.key});

  @override
  ConsumerState<ActivationChecklist> createState() => _ActivationChecklistState();
}

class _ActivationChecklistState extends ConsumerState<ActivationChecklist> {
  bool? _dismissed;

  @override
  void initState() {
    super.initState();
    _loadDismissed();
  }

  Future<void> _loadDismissed() async {
    var done = false;
    try {
      done = await ref.read(secureStorageProvider).read(key: _kChecklistDone) == 'true';
    } catch (_) {/* storage unavailable — show it */}
    if (mounted) setState(() => _dismissed = done);
  }

  Future<void> _dismiss() async {
    ref.read(analyticsProvider).checklist('card', 'dismissed');
    try {
      await ref.read(secureStorageProvider).write(key: _kChecklistDone, value: 'true');
    } catch (_) {/* best effort */}
    if (mounted) setState(() => _dismissed = true);
  }

  @override
  Widget build(BuildContext context) {
    if (_dismissed ?? true) return const SizedBox.shrink();

    final channels = ref.watch(myChannelsProvider).asData?.value;
    final files = ref.watch(activationFileCountProvider).asData?.value;
    // Wait for both reads rather than flashing a card that immediately vanishes.
    if (channels == null || files == null) return const SizedBox.shrink();

    final joinedEnough = channels.length >= 2;
    final uploaded = files > 0;
    if (joinedEnough && uploaded) return const SizedBox.shrink();

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
      child: Container(
        padding: const EdgeInsets.fromLTRB(14, 12, 8, 12),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(AppRadii.card),
          border: Border.all(color: AppColors.borderGlass),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(children: [
              Expanded(
                child: Text('Get the most out of ByteBox', style: AppText.title()),
              ),
              IconButton(
                onPressed: _dismiss,
                icon: const Icon(Icons.close_rounded, size: 18),
                color: AppColors.textTertiary,
                tooltip: 'Dismiss',
                visualDensity: VisualDensity.compact,
              ),
            ]),
            const SizedBox(height: 4),
            _Step(
              done: joinedEnough,
              icon: Icons.explore_outlined,
              title: 'Follow another channel',
              subtitle: 'More to watch, every day',
              onTap: () {
                ref.read(analyticsProvider).checklist('second_channel', 'tapped');
                // Chats tab → Channels segment, where Discover now lists only
                // channels the user is not already in.
                selectTab(3, chatsSegment: 1);
              },
            ),
            _Step(
              done: uploaded,
              icon: Icons.cloud_upload_outlined,
              title: 'Back up your first file',
              subtitle: 'Photos and videos, kept safe',
              onTap: () {
                ref.read(analyticsProvider).checklist('first_upload', 'tapped');
                showUploadSheet(context, ref);
              },
            ),
          ],
        ),
      ),
    );
  }
}

class _Step extends StatelessWidget {
  const _Step({
    required this.done,
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.onTap,
  });

  final bool done;
  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: done ? null : onTap,
      borderRadius: BorderRadius.circular(10),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 2),
        child: Row(children: [
          Container(
            width: 34,
            height: 34,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: done
                  ? AppColors.primary.withValues(alpha: 0.14)
                  : AppColors.borderGlass.withValues(alpha: 0.35),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Icon(
              done ? Icons.check_rounded : icon,
              size: 18,
              color: done ? AppColors.primary : AppColors.textTertiary,
            ),
          ),
          const SizedBox(width: 11),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: AppText.body().copyWith(
                    decoration: done ? TextDecoration.lineThrough : null,
                    color: done ? AppColors.textTertiary : null,
                  ),
                ),
                if (!done) Text(subtitle, style: AppText.caption()),
              ],
            ),
          ),
          if (!done)
            Icon(Icons.chevron_right_rounded, size: 20, color: AppColors.textTertiary),
          const SizedBox(width: 6),
        ]),
      ),
    );
  }
}

/// Whether this user has uploaded anything. The listing endpoint has no count
/// or limit parameter, so this reads the root listing and only looks at whether
/// it is empty.
final activationFileCountProvider = FutureProvider.autoDispose<int>((ref) async {
  try {
    final listing = await ref.read(apiClientProvider).listFiles();
    return listing.files.length;
  } catch (_) {
    // Treat a failed read as "already uploaded" so a network blip cannot nag a
    // user who is actually done.
    return 1;
  }
});
