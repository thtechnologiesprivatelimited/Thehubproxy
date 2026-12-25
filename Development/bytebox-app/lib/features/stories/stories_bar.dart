import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../chat/tg_theme.dart';
import 'story_viewer_screen.dart';

/// Active stories (my contacts' + my own), refreshed when the Chats screen opens.
final storiesProvider = FutureProvider.autoDispose<List<StoryGroup>>(
  (ref) => ref.read(apiClientProvider).listStories(),
);

/// Horizontal stories strip shown at the top of the Chats list (Telegram/
/// Instagram-style). "My Story" (add) first, then contacts' rings — a coloured
/// ring means unseen, grey means already viewed.
class StoriesBar extends ConsumerWidget {
  const StoriesBar({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(storiesProvider);
    final groups = async.asData?.value ?? const <StoryGroup>[];
    final myId = ref.read(sessionProvider).user?.id ?? '';
    final mine = groups.where((g) => g.isSelf).toList();
    final others = groups.where((g) => !g.isSelf).toList();
    return Container(
      height: 104,
      decoration: const BoxDecoration(color: Tg.listBg, border: Border(bottom: BorderSide(color: Tg.separator, width: 0.6))),
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
        children: [
          _MyStoryCell(myGroup: mine.isEmpty ? null : mine.first, allGroups: groups, myId: myId),
          for (var i = 0; i < others.length; i++)
            _StoryCell(
              group: others[i],
              onTap: () => _openViewer(context, ref, groups, groups.indexOf(others[i])),
            ),
        ],
      ),
    );
  }

  static void _openViewer(BuildContext context, WidgetRef ref, List<StoryGroup> groups, int index) {
    Navigator.of(context).push(MaterialPageRoute(
      fullscreenDialog: true,
      builder: (_) => StoryViewerScreen(groups: groups, initialGroup: index),
    )).then((_) => ref.invalidate(storiesProvider));
  }
}

/// Picks a photo/video, uploads it, and posts it as a story.
Future<void> addStory(BuildContext context, WidgetRef ref) async {
  final source = await showModalBottomSheet<String>(
    context: context,
    backgroundColor: Colors.white,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
    builder: (ctx) => SafeArea(
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        const SizedBox(height: 8),
        ListTile(leading: const Icon(Icons.photo_rounded, color: Tg.accent), title: Text('Photo', style: tgText(15.5, color: Tg.title)), onTap: () => Navigator.pop(ctx, 'photo')),
        ListTile(leading: const Icon(Icons.videocam_rounded, color: Tg.accent), title: Text('Video', style: tgText(15.5, color: Tg.title)), onTap: () => Navigator.pop(ctx, 'video')),
        const SizedBox(height: 6),
      ]),
    ),
  );
  if (source == null || !context.mounted) return;
  final picker = ImagePicker();
  final XFile? picked = source == 'video'
      ? await picker.pickVideo(source: ImageSource.gallery)
      : await picker.pickImage(source: ImageSource.gallery, imageQuality: 90, maxWidth: 1920);
  if (picked == null || !context.mounted) return;
  final messenger = ScaffoldMessenger.of(context);
  messenger.showSnackBar(const SnackBar(content: Text('Posting story…')));
  try {
    final api = ref.read(apiClientProvider);
    final file = await api.uploadFile(file: File(picked.path));
    await api.createStory(file.id);
    ref.invalidate(storiesProvider);
    messenger.showSnackBar(const SnackBar(content: Text('Story posted')));
  } catch (_) {
    messenger.showSnackBar(const SnackBar(content: Text('Could not post story')));
  }
}

class _MyStoryCell extends ConsumerWidget {
  final StoryGroup? myGroup;
  final List<StoryGroup> allGroups;
  final String myId;
  const _MyStoryCell({required this.myGroup, required this.allGroups, required this.myId});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final has = myGroup != null;
    return _cellShell(
      label: 'My Story',
      onTap: () {
        if (has) {
          StoriesBar._openViewer(context, ref, allGroups, allGroups.indexOf(myGroup!));
        } else {
          addStory(context, ref);
        }
      },
      avatar: Stack(
        alignment: Alignment.bottomRight,
        children: [
          _ringed(
            seen: myGroup?.allSeen ?? true,
            active: has,
            child: _avatar(ref, myId, myGroup?.authorName ?? 'Me', myGroup?.hasAvatar ?? false),
          ),
          // Little "+" to add another story.
          GestureDetector(
            onTap: () => addStory(context, ref),
            child: Container(
              width: 22,
              height: 22,
              decoration: BoxDecoration(color: Tg.accent, shape: BoxShape.circle, border: Border.all(color: Colors.white, width: 2)),
              child: const Icon(Icons.add_rounded, color: Colors.white, size: 14),
            ),
          ),
        ],
      ),
    );
  }
}

class _StoryCell extends ConsumerWidget {
  final StoryGroup group;
  final VoidCallback onTap;
  const _StoryCell({required this.group, required this.onTap});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return _cellShell(
      label: group.authorName,
      onTap: onTap,
      avatar: _ringed(
        seen: group.allSeen,
        active: true,
        child: _avatar(ref, group.authorId, group.authorName, group.hasAvatar),
      ),
    );
  }
}

Widget _cellShell({required String label, required VoidCallback onTap, required Widget avatar}) {
  return GestureDetector(
    onTap: onTap,
    behavior: HitTestBehavior.opaque,
    child: SizedBox(
      width: 72,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          avatar,
          const SizedBox(height: 4),
          Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(12, color: Tg.title, letterSpacing: 0)),
        ],
      ),
    ),
  );
}

/// A story ring: gradient when there are unseen items, grey when all seen.
Widget _ringed({required bool seen, required bool active, required Widget child}) {
  return Container(
    padding: const EdgeInsets.all(2.5),
    decoration: BoxDecoration(
      shape: BoxShape.circle,
      gradient: (!seen && active)
          ? const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF34A0F5), Color(0xFF8B5CF6), Color(0xFFEC4899)])
          : null,
      color: (seen || !active) ? const Color(0xFFD3D3D8) : null,
    ),
    child: Container(
      padding: const EdgeInsets.all(2),
      decoration: const BoxDecoration(shape: BoxShape.circle, color: Colors.white),
      child: child,
    ),
  );
}

Widget _avatar(WidgetRef ref, String id, String name, bool hasAvatar) {
  const size = 56.0;
  if (!hasAvatar) return TgAvatar(label: name.isNotEmpty ? name : '?', size: size);
  return ClipOval(
    child: CachedNetworkImage(
      imageUrl: ref.read(apiClientProvider).userAvatarUrl(id),
      width: size,
      height: size,
      fit: BoxFit.cover,
      errorWidget: (_, _, _) => TgAvatar(label: name, size: size),
    ),
  );
}
