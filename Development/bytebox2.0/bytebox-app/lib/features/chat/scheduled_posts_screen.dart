import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';

/// Admin view: schedule a future channel post and manage pending ones.
class ScheduledPostsScreen extends ConsumerStatefulWidget {
  final String channelId;
  const ScheduledPostsScreen({super.key, required this.channelId});

  @override
  ConsumerState<ScheduledPostsScreen> createState() => _ScheduledPostsScreenState();
}

class _ScheduledPostsScreenState extends ConsumerState<ScheduledPostsScreen> {
  late Future<List<ScheduledPost>> _future = _load();

  Future<List<ScheduledPost>> _load() => ref.read(apiClientProvider).listScheduledPosts(widget.channelId);
  void _refresh() => setState(() => _future = _load());

  Future<void> _compose() async {
    final controller = TextEditingController();
    DateTime? when;
    final messenger = ScaffoldMessenger.of(context);

    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setS) => AlertDialog(
          backgroundColor: AppColors.surface,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
          title: Text('Schedule a post', style: AppText.title()),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                controller: controller,
                autofocus: true,
                minLines: 2,
                maxLines: 5,
                style: AppText.body(),
                decoration: InputDecoration(hintText: 'Write your post…', hintStyle: AppText.body(color: AppColors.textTertiary)),
              ),
              const SizedBox(height: 12),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  icon: const Icon(Icons.schedule_rounded, size: 18, color: AppColors.primary),
                  label: Text(when == null ? 'Pick date & time' : DateFormat('MMM d, h:mm a').format(when!),
                      style: AppText.body(color: AppColors.primary)),
                  onPressed: () async {
                    final now = DateTime.now();
                    final date = await showDatePicker(context: ctx, firstDate: now, lastDate: now.add(const Duration(days: 365)), initialDate: now.add(const Duration(hours: 1)));
                    if (date == null) return;
                    if (!ctx.mounted) return;
                    final time = await showTimePicker(context: ctx, initialTime: TimeOfDay.fromDateTime(now.add(const Duration(hours: 1))));
                    if (time == null) return;
                    setS(() => when = DateTime(date.year, date.month, date.day, time.hour, time.minute));
                  },
                ),
              ),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
            TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Schedule', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700))),
          ],
        ),
      ),
    );
    if (ok != true) return;
    final text = controller.text.trim();
    if (text.isEmpty || when == null) {
      messenger.showSnackBar(const SnackBar(content: Text('Add text and a future time')));
      return;
    }
    if (when!.isBefore(DateTime.now().add(const Duration(seconds: 30)))) {
      messenger.showSnackBar(const SnackBar(content: Text('Pick a time in the future')));
      return;
    }
    try {
      await ref.read(apiClientProvider).schedulePost(widget.channelId, text, when!);
      _refresh();
      messenger.showSnackBar(const SnackBar(content: Text('Post scheduled')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not schedule')));
    }
  }

  Future<void> _cancel(ScheduledPost p) async {
    try {
      await ref.read(apiClientProvider).cancelScheduledPost(widget.channelId, p.id);
      _refresh();
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not cancel')));
    }
  }

  String _when(String? iso) {
    if (iso == null) return '';
    final t = DateTime.tryParse(iso)?.toLocal();
    return t == null ? '' : DateFormat('MMM d, h:mm a').format(t);
  }

  @override
  Widget build(BuildContext context) {
    return AuroraScaffold(
      appBar: AppBar(
        title: Text('Scheduled', style: AppText.title()),
        actions: [
          IconButton(icon: const Icon(Icons.add_rounded, color: AppColors.primary), tooltip: 'Schedule', onPressed: _compose),
        ],
      ),
      body: FutureBuilder<List<ScheduledPost>>(
        future: _future,
        builder: (context, snap) {
          if (snap.connectionState == ConnectionState.waiting) {
            return const Center(child: CircularProgressIndicator(color: AppColors.primary));
          }
          final list = snap.data ?? const <ScheduledPost>[];
          if (list.isEmpty) {
            return Center(
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                const Icon(Icons.schedule_rounded, size: 44, color: AppColors.textTertiary),
                const SizedBox(height: 10),
                Text('Nothing scheduled', style: AppText.title()),
                const SizedBox(height: 2),
                Text('Tap + to schedule a post.', style: AppText.caption(color: AppColors.textSecondary)),
              ]),
            );
          }
          return ListView.separated(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
            itemCount: list.length,
            separatorBuilder: (_, _) => const SizedBox(height: 8),
            itemBuilder: (_, i) {
              final p = list[i];
              return SolidCard(
                padding: const EdgeInsets.fromLTRB(14, 12, 6, 12),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(p.body, maxLines: 2, overflow: TextOverflow.ellipsis, style: AppText.body()),
                          const SizedBox(height: 4),
                          Row(children: [
                            const Icon(Icons.schedule_rounded, size: 13, color: AppColors.primary),
                            const SizedBox(width: 4),
                            Text(_when(p.scheduledAt), style: AppText.caption(color: AppColors.primary)),
                          ]),
                        ],
                      ),
                    ),
                    IconButton(
                      icon: const Icon(Icons.close_rounded, size: 18, color: AppColors.textTertiary),
                      tooltip: 'Cancel',
                      onPressed: () => _cancel(p),
                    ),
                  ],
                ),
              );
            },
          );
        },
      ),
    );
  }
}
