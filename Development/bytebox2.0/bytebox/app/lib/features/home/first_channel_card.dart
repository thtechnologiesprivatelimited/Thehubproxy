import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/session.dart';
import '../../features/chat/channel_view_screen.dart';
import '../../features/chat/realtime.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';

const _kFirstChannelSeen = 'home.first_channel.dismissed';

/// The "You are in this channel" card — tells a new user the auto-joined
/// channel EXISTS.
///
/// Every account is silently subscribed to the official content channel at
/// sign-in, and nothing in onboarding, Home or Chats ever said so: the channel
/// sat behind a non-default segment of a non-default tab, the checklist said
/// "Follow another channel" about a first one the user had never heard of, and
/// the founder's summary of the result was that users don't know there is a
/// channel inside the app at all. This card names it, on the surface every
/// session starts on.
///
/// Shows only while it is useful: the user's single channel is one somebody
/// else owns (i.e. the auto-join), and they haven't dismissed it. Someone who
/// joined or created a second channel has discovered channels — the card's job
/// is done and it removes itself.
class FirstChannelCard extends ConsumerStatefulWidget {
  const FirstChannelCard({super.key});

  @override
  ConsumerState<FirstChannelCard> createState() => _FirstChannelCardState();
}

class _FirstChannelCardState extends ConsumerState<FirstChannelCard> {
  bool? _dismissed;

  @override
  void initState() {
    super.initState();
    _loadDismissed();
  }

  Future<void> _loadDismissed() async {
    var done = false;
    try {
      done = await ref.read(secureStorageProvider).read(key: _kFirstChannelSeen) == 'true';
    } catch (_) {/* storage unavailable — show it */}
    if (mounted) setState(() => _dismissed = done);
  }

  Future<void> _dismiss() async {
    try {
      await ref.read(secureStorageProvider).write(key: _kFirstChannelSeen, value: 'true');
    } catch (_) {/* best effort */}
    if (mounted) setState(() => _dismissed = true);
  }

  @override
  Widget build(BuildContext context) {
    if (_dismissed ?? true) return const SizedBox.shrink();

    final channels = ref.watch(myChannelsProvider).asData?.value;
    if (channels == null || channels.length != 1) return const SizedBox.shrink();
    final ch = channels.first;
    final myId = ref.watch(sessionProvider).user?.id ?? '';
    // Their own channel isn't the auto-join — nothing to introduce.
    if (ch.ownerId == myId) return const SizedBox.shrink();

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
      child: Material(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.card),
        child: InkWell(
          borderRadius: BorderRadius.circular(AppRadii.card),
          onTap: () => Navigator.of(context).push(
            MaterialPageRoute(builder: (_) => ChannelViewScreen(channelId: ch.id)),
          ),
          child: Container(
            padding: const EdgeInsets.fromLTRB(14, 12, 8, 12),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(AppRadii.card),
              border: Border.all(color: AppColors.borderGlass),
            ),
            child: Row(children: [
              Container(
                width: 42,
                height: 42,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  gradient: AppGradients.button,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: const Icon(Icons.play_circle_outline_rounded, color: Colors.white, size: 24),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text("You're in ${ch.title}", style: AppText.title(), maxLines: 1, overflow: TextOverflow.ellipsis),
                    const SizedBox(height: 2),
                    Text('New videos land here every day — tap to take a look.',
                        style: AppText.caption(color: AppColors.textSecondary)),
                  ],
                ),
              ),
              IconButton(
                onPressed: _dismiss,
                icon: const Icon(Icons.close_rounded, size: 18),
                color: AppColors.textTertiary,
                tooltip: 'Dismiss',
                visualDensity: VisualDensity.compact,
              ),
            ]),
          ),
        ),
      ),
    );
  }
}
