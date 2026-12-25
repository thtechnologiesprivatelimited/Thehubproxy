import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import 'chat_upload_manager.dart';
import 'realtime.dart';
import 'tg_theme.dart';

/// Telegram-style "Send to…" share sheet. Instead of jumping straight to the OS
/// share dialog, this shows an in-app grid of ByteBox destinations (Saved
/// Messages, chats, groups, and channels the caller can post to), a search
/// field, and multi-select send.
///
/// Two payload modes:
///  • **link/text** — pass [text]; each selected destination receives it as a
///    message, plus Copy Link / external-share actions.
///  • **file** — pass [fileId] (an owned Files-tab file) + [fileName]; the file
///    is sent in its original format as an attachment (no link created).
Future<void> showShareSheet(
  BuildContext context, {
  String? text,
  String? fileId,
  String? fileName,
  String? subject,
}) async {
  assert(text != null || fileId != null, 'showShareSheet needs text or fileId');
  final messenger = ScaffoldMessenger.of(context);
  final result = await showModalBottomSheet<String>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.white,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
    builder: (_) => _ShareSheet(text: text, fileId: fileId, fileName: fileName, subject: subject),
  );
  if (result != null && result.isNotEmpty) {
    messenger.showSnackBar(SnackBar(content: Text(result)));
  }
}

class _Dest {
  final String id;
  final String name;
  final String? avatarUrl;
  final String? avatarLabel; // for initial fallback
  final bool isChannel;
  final bool isSaved;
  const _Dest({required this.id, required this.name, this.avatarUrl, this.avatarLabel, this.isChannel = false, this.isSaved = false});
}

class _ShareSheet extends ConsumerStatefulWidget {
  final String? text;
  final String? fileId;
  final String? fileName;
  final String? subject;
  const _ShareSheet({this.text, this.fileId, this.fileName, this.subject});

  bool get isFile => fileId != null;

  @override
  ConsumerState<_ShareSheet> createState() => _ShareSheetState();
}

class _ShareSheetState extends ConsumerState<_ShareSheet> {
  final _query = TextEditingController();
  final _selected = <String>{}; // multi-select: chosen destination ids
  final _byId = <String, _Dest>{}; // id → dest, for sending the selection

  String get _myId => ref.read(sessionProvider).user?.id ?? '';

  /// Builds the destination list: Saved Messages first, then chats/groups,
  /// then channels the caller can post to (owner/admin).
  List<_Dest> _destinations() {
    final api = ref.read(apiClientProvider);
    final convs = ref.watch(conversationsProvider).asData?.value ?? const <Conversation>[];
    final channels = ref.watch(myChannelsProvider).asData?.value ?? const <Channel>[];
    final out = <_Dest>[];
    for (final c in convs) {
      out.add(_Dest(
        id: c.id,
        name: c.displayTitle(_myId),
        avatarLabel: c.displayTitle(_myId),
        avatarUrl: c.isSaved
            ? null
            : c.isGroup
                ? (c.hasAvatar ? api.groupAvatarUrl(c.id) : null)
                : c.other(_myId)?.avatarUrl,
        isSaved: c.isSaved,
      ));
    }
    for (final ch in channels) {
      if (ch.myRole != 'owner' && ch.myRole != 'admin') continue; // only postable channels
      out.add(_Dest(
        id: ch.id,
        name: ch.title,
        avatarLabel: ch.title,
        avatarUrl: ch.hasAvatar ? '${api.channelAvatarUrl(ch.id)}?v=${ch.avatarVersion ?? ''}' : null,
        isChannel: true,
      ));
    }
    // Saved Messages floats to the front.
    out.sort((a, b) => (b.isSaved ? 1 : 0).compareTo(a.isSaved ? 1 : 0));
    for (final d in out) {
      _byId[d.id] = d;
    }
    final q = _query.text.trim().toLowerCase();
    if (q.isEmpty) return out;
    return out.where((d) => d.name.toLowerCase().contains(q)).toList();
  }

  void _toggle(_Dest d) {
    setState(() {
      if (!_selected.remove(d.id)) _selected.add(d.id);
    });
  }

  /// Sends to every selected destination in the BACKGROUND and closes the sheet
  /// immediately — the user stays where they are (Telegram-style), no blocking
  /// spinner and no forced navigation. The app-scoped manager runs the sends
  /// (and appends into any open target chat) after the sheet is gone.
  void _sendSelected() {
    if (_selected.isEmpty) return;
    final dests = _selected
        .map((id) => _byId[id])
        .whereType<_Dest>()
        .map((d) => (id: d.id, isChannel: d.isChannel))
        .toList();
    if (dests.isEmpty) return;
    final fileIds = widget.isFile ? [widget.fileId!] : null;
    final body = widget.isFile ? '' : (widget.text ?? '');
    final label = dests.length == 1 ? (_byId[_selected.first]?.name ?? 'chat') : '${dests.length} chats';
    // Fire in the background; do NOT await — the sheet closes instantly.
    ref.read(chatUploadManagerProvider.notifier).shareTo(dests, body: body, fileIds: fileIds);
    Navigator.pop(context, 'Sending to $label…');
  }

  void _copy() {
    Clipboard.setData(ClipboardData(text: widget.text ?? ''));
    Navigator.pop(context, 'Link copied to clipboard');
  }

  Future<void> _external() async {
    Navigator.pop(context);
    await Share.share(widget.text ?? '', subject: widget.subject);
  }

  @override
  Widget build(BuildContext context) {
    final dests = _destinations();
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.7,
      minChildSize: 0.5,
      maxChildSize: 0.92,
      builder: (context, scrollController) => SafeArea(
        child: Column(
          children: [
            const SizedBox(height: 8),
            Container(width: 36, height: 4, decoration: BoxDecoration(color: Colors.black26, borderRadius: BorderRadius.circular(2))),
            const SizedBox(height: 10),
            // Search field ("Send to…").
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 14),
              child: TextField(
                controller: _query,
                onChanged: (_) => setState(() {}),
                style: tgText(15.5, color: Tg.title, letterSpacing: 0),
                decoration: InputDecoration(
                  hintText: 'Send to…',
                  hintStyle: tgText(15.5, color: Tg.placeholder, letterSpacing: 0),
                  prefixIcon: const Icon(Icons.search_rounded, color: Tg.icon, size: 22),
                  isDense: true,
                  filled: true,
                  fillColor: Tg.searchBg,
                  contentPadding: const EdgeInsets.symmetric(vertical: 12),
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide.none),
                ),
              ),
            ),
            const SizedBox(height: 8),
            Expanded(
              child: dests.isEmpty
                  ? Center(child: Text('No chats found', style: tgText(14, color: Tg.subtitle)))
                  : GridView.builder(
                      controller: scrollController,
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                        crossAxisCount: 4,
                        mainAxisSpacing: 8,
                        childAspectRatio: 0.78,
                      ),
                      itemCount: dests.length,
                      itemBuilder: (_, i) => _destCell(dests[i]),
                    ),
            ),
            // Footer: with a selection → a single Send button; otherwise the
            // Copy Link + external-share actions.
            const Divider(height: 1),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
              child: (_selected.isNotEmpty || widget.isFile)
                  ? SizedBox(
                      width: double.infinity,
                      child: FilledButton.icon(
                        onPressed: _selected.isEmpty ? null : _sendSelected,
                        icon: const Icon(Icons.send_rounded, size: 18),
                        label: Text(
                            _selected.isEmpty
                                ? 'Select chats to send'
                                : 'Send to ${_selected.length} chat${_selected.length == 1 ? '' : 's'}',
                            style: tgText(15.5, color: Colors.white, weight: FontWeight.w600, letterSpacing: 0)),
                        style: FilledButton.styleFrom(
                          backgroundColor: Tg.accent,
                          disabledBackgroundColor: Tg.accent.withValues(alpha: 0.4),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
                          padding: const EdgeInsets.symmetric(vertical: 13),
                        ),
                      ),
                    )
                  : Row(children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: _copy,
                          icon: const Icon(Icons.copy_rounded, size: 18, color: Tg.accent),
                          label: Text('Copy Link', style: tgText(15, color: Tg.accent, weight: FontWeight.w600, letterSpacing: 0)),
                          style: OutlinedButton.styleFrom(
                            side: const BorderSide(color: Tg.accent),
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
                            padding: const EdgeInsets.symmetric(vertical: 12),
                          ),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: _external,
                          icon: const Icon(Icons.ios_share_rounded, size: 18, color: Tg.accent),
                          label: Text('Share…', style: tgText(15, color: Tg.accent, weight: FontWeight.w600, letterSpacing: 0)),
                          style: OutlinedButton.styleFrom(
                            side: const BorderSide(color: Tg.accent),
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
                            padding: const EdgeInsets.symmetric(vertical: 12),
                          ),
                        ),
                      ),
                    ]),
            ),
          ],
        ),
      ),
    );
  }

  Widget _destCell(_Dest d) {
    final selected = _selected.contains(d.id);
    return InkWell(
      onTap: () => _toggle(d),
      borderRadius: BorderRadius.circular(12),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const SizedBox(height: 4),
          Stack(
            children: [
              d.isSaved
                  ? Container(
                      width: 54,
                      height: 54,
                      decoration: const BoxDecoration(color: Tg.accent, shape: BoxShape.circle),
                      child: const Icon(Icons.bookmark_rounded, color: Colors.white, size: 26),
                    )
                  : TgAvatar(label: d.avatarLabel ?? d.name, size: 54, imageUrl: d.avatarUrl),
              // Selection checkmark badge (Telegram-style).
              if (selected)
                Positioned(
                  right: 0,
                  bottom: 0,
                  child: Container(
                    width: 20,
                    height: 20,
                    decoration: BoxDecoration(
                      color: Tg.accent,
                      shape: BoxShape.circle,
                      border: Border.all(color: Colors.white, width: 2),
                    ),
                    child: const Icon(Icons.check_rounded, color: Colors.white, size: 12),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 5),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 2),
            child: Text(
              d.isSaved ? 'Saved' : d.name,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              textAlign: TextAlign.center,
              style: tgText(12, color: selected ? Tg.accent : Tg.title, weight: selected ? FontWeight.w600 : FontWeight.w400, letterSpacing: 0),
            ),
          ),
        ],
      ),
    );
  }
}
