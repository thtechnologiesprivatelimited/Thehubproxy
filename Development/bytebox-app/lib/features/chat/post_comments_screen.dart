import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';

/// Discussion thread on a channel post.
class PostCommentsScreen extends ConsumerStatefulWidget {
  final String channelId;
  final String postId;
  final bool isAdmin;
  const PostCommentsScreen({super.key, required this.channelId, required this.postId, this.isAdmin = false});

  @override
  ConsumerState<PostCommentsScreen> createState() => _PostCommentsScreenState();
}

class _PostCommentsScreenState extends ConsumerState<PostCommentsScreen> {
  final _input = TextEditingController();
  late Future<List<PostComment>> _future = _load();
  bool _sending = false;

  Future<List<PostComment>> _load() =>
      ref.read(apiClientProvider).listPostComments(widget.channelId, widget.postId);

  void _refresh() => setState(() => _future = _load());

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _input.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() => _sending = true);
    try {
      await ref.read(apiClientProvider).createPostComment(widget.channelId, widget.postId, text);
      _input.clear();
      _refresh();
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not post comment')));
    }
    if (mounted) setState(() => _sending = false);
  }

  Future<void> _delete(PostComment c) async {
    try {
      await ref.read(apiClientProvider).deletePostComment(widget.channelId, widget.postId, c.id);
      _refresh();
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not delete')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final myId = ref.watch(sessionProvider).user?.id ?? '';
    return AuroraScaffold(
      appBar: AppBar(title: Text('Comments', style: AppText.title())),
      body: Column(
        children: [
          Expanded(
            child: FutureBuilder<List<PostComment>>(
              future: _future,
              builder: (context, snap) {
                if (snap.connectionState == ConnectionState.waiting) {
                  return const Center(child: CircularProgressIndicator(color: AppColors.primary));
                }
                final list = snap.data ?? const <PostComment>[];
                if (list.isEmpty) {
                  return Center(child: Text('No comments yet', style: AppText.body(color: AppColors.textSecondary)));
                }
                return ListView.separated(
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
                  itemCount: list.length,
                  separatorBuilder: (_, _) => const SizedBox(height: 12),
                  itemBuilder: (_, i) {
                    final c = list[i];
                    final canDelete = widget.isAdmin || c.authorId == myId;
                    return Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        CircleAvatar(radius: 16, backgroundColor: AppColors.primary.withValues(alpha: 0.15), child: Text(c.initial, style: AppText.caption(color: AppColors.primary))),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(c.authorName.isEmpty ? 'User' : c.authorName, style: AppText.caption(color: AppColors.textSecondary).copyWith(fontWeight: FontWeight.w700)),
                              const SizedBox(height: 2),
                              Text(c.body, style: AppText.body()),
                            ],
                          ),
                        ),
                        if (canDelete)
                          GestureDetector(
                            onTap: () => _delete(c),
                            child: const Padding(padding: EdgeInsets.only(left: 8, top: 2), child: Icon(Icons.close_rounded, size: 16, color: AppColors.textTertiary)),
                          ),
                      ],
                    );
                  },
                );
              },
            ),
          ),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _input,
                      style: AppText.body(),
                      cursorColor: AppColors.primary,
                      minLines: 1,
                      maxLines: 4,
                      decoration: InputDecoration(
                        hintText: 'Add a comment…',
                        hintStyle: AppText.body(color: AppColors.textTertiary),
                        filled: true,
                        fillColor: AppColors.surface,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(AppRadii.listRow), borderSide: const BorderSide(color: AppColors.borderSubtle)),
                        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(AppRadii.listRow), borderSide: const BorderSide(color: AppColors.borderSubtle)),
                        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(AppRadii.listRow), borderSide: const BorderSide(color: AppColors.primary)),
                      ),
                    ),
                  ),
                  IconButton(
                    icon: Icon(Icons.send_rounded, color: _sending ? AppColors.textTertiary : AppColors.primary),
                    onPressed: _sending ? null : _send,
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
