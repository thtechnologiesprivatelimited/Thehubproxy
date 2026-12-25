import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/buttons.dart';
import 'chat_thread_screen.dart';
import 'realtime.dart';

/// Opens the "start a chat by email or referral code" dialog (legacy path for
/// people you can't find by phone).
Future<void> showNewMessageDialog(BuildContext context) =>
    showDialog<void>(context: context, builder: (_) => const _NewChatDialog());

/// Opens the name-a-group-and-add-members sheet.
Future<void> showNewGroupSheet(BuildContext context) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => const _NewGroupSheet(),
    );

/// Offers a choice: a 1:1 direct message or a new group, then runs that flow.
Future<void> startNewChat(BuildContext context, WidgetRef ref) async {
  final choice = await showModalBottomSheet<String>(
    context: context,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.sheet))),
    builder: (_) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const SizedBox(height: 8),
          Container(width: 40, height: 4, decoration: BoxDecoration(color: AppColors.borderSubtle, borderRadius: BorderRadius.circular(2))),
          const SizedBox(height: 8),
          ListTile(
            leading: Icon(Icons.person_add_alt_1_rounded, color: AppColors.primary),
            title: Text('New message', style: AppText.title()),
            subtitle: Text('Chat 1:1 with someone by email or code', style: AppText.caption()),
            onTap: () => Navigator.pop(context, 'direct'),
          ),
          ListTile(
            leading: Icon(Icons.group_add_rounded, color: AppColors.primary),
            title: Text('New group', style: AppText.title()),
            subtitle: Text('Name a group and add a few people', style: AppText.caption()),
            onTap: () => Navigator.pop(context, 'group'),
          ),
          const SizedBox(height: 8),
        ],
      ),
    ),
  );
  if (!context.mounted || choice == null) return;
  if (choice == 'direct') {
    await showDialog<void>(context: context, builder: (_) => const _NewChatDialog());
  } else {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => const _NewGroupSheet(),
    );
  }
}

class _NewChatDialog extends ConsumerStatefulWidget {
  const _NewChatDialog();
  @override
  ConsumerState<_NewChatDialog> createState() => _NewChatDialogState();
}

class _NewChatDialogState extends ConsumerState<_NewChatDialog> {
  final _c = TextEditingController();
  bool _busy = false;
  String? _error;

  Future<void> _go() async {
    final q = _c.text.trim();
    if (q.isEmpty || _busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final api = ref.read(apiClientProvider);
    final nav = Navigator.of(context);
    try {
      final user = await api.lookupUser(q);
      final conv = await api.createConversation(userIds: [user.id]);
      ref.invalidate(conversationsProvider);
      nav.pop();
      nav.push(MaterialPageRoute(builder: (_) => ChatThreadScreen(conversation: conv)));
    } on DioException catch (e) {
      setState(() {
        _busy = false;
        _error = e.response?.statusCode == 404 ? 'No ByteBox user matches that.' : 'Could not start the chat.';
      });
    } catch (_) {
      setState(() {
        _busy = false;
        _error = 'Could not start the chat.';
      });
    }
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
      title: Text('New chat', style: AppText.title()),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          TextField(
            controller: _c,
            autofocus: true,
            style: AppText.body(),
            cursorColor: AppColors.primary,
            textInputAction: TextInputAction.go,
            onSubmitted: (_) => _go(),
            decoration: InputDecoration(
              hintText: '@username, email or referral code',
              hintStyle: AppText.body(color: AppColors.textTertiary),
              focusedBorder: UnderlineInputBorder(borderSide: BorderSide(color: AppColors.primary)),
            ),
          ),
          if (_error != null) ...[
            const SizedBox(height: 10),
            Text(_error!, style: AppText.caption(color: AppColors.danger)),
          ],
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
        TextButton(
          onPressed: _busy ? null : _go,
          child: _busy
              ? SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.primary))
              : Text('Start', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
        ),
      ],
    );
  }
}

/// Bottom sheet to name a group and add members (by email/referral code), then
/// creates the group conversation and opens its thread.
class _NewGroupSheet extends ConsumerStatefulWidget {
  const _NewGroupSheet();
  @override
  ConsumerState<_NewGroupSheet> createState() => _NewGroupSheetState();
}

class _NewGroupSheetState extends ConsumerState<_NewGroupSheet> {
  final _title = TextEditingController();
  final _lookup = TextEditingController();
  final List<UserLite> _members = [];
  List<UserLite> _contacts = []; // your contacts (shown when not searching)
  List<UserLite> _results = []; // live search results
  Timer? _debounce;
  bool _busy = false;
  bool _searching = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadContacts();
  }

  Future<void> _loadContacts() async {
    try {
      final cs = await ref.read(apiClientProvider).listContacts();
      if (mounted) {
        setState(() => _contacts = [
              for (final c in cs)
                UserLite(
                  id: c.id,
                  name: (c.alias != null && c.alias!.isNotEmpty) ? c.alias! : c.name,
                  username: c.username,
                  avatarUrl: c.avatarUrl,
                )
            ]);
      }
    } catch (_) {/* leave empty; search still works */}
  }

  void _onQuery(String v) {
    final q = v.trim();
    _debounce?.cancel();
    if (q.length < 2) {
      setState(() => _results = []);
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 350), () async {
      setState(() => _searching = true);
      try {
        final rs = await ref.read(apiClientProvider).searchUsers(q);
        if (mounted) {
          setState(() => _results = [
                for (final u in rs) UserLite(id: u.id, name: u.name, username: u.username, avatarUrl: u.avatarUrl)
              ]);
        }
      } catch (_) {
        if (mounted) setState(() => _results = []);
      }
      if (mounted) setState(() => _searching = false);
    });
  }

  void _toggle(UserLite u) {
    setState(() {
      _error = null;
      final i = _members.indexWhere((m) => m.id == u.id);
      if (i >= 0) {
        _members.removeAt(i);
      } else {
        _members.add(u);
      }
    });
  }

  Future<void> _create() async {
    final title = _title.text.trim();
    if (_busy) return;
    if (title.isEmpty) {
      setState(() => _error = 'Give the group a name.');
      return;
    }
    // A group needs 3+ members total (you + 2). With a single other person the
    // backend derives a 1:1 direct chat and silently drops the group title, so
    // require at least two others here and steer 1:1s to "New message".
    if (_members.length < 2) {
      setState(() => _error = 'Add at least 2 people for a group. For a 1:1 chat, use New message.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final api = ref.read(apiClientProvider);
    final nav = Navigator.of(context);
    try {
      final conv = await api.createConversation(userIds: _members.map((m) => m.id).toList(), title: title);
      ref.invalidate(conversationsProvider);
      nav.pop();
      nav.push(MaterialPageRoute(builder: (_) => ChatThreadScreen(conversation: conv)));
    } catch (_) {
      setState(() {
        _busy = false;
        _error = 'Could not create the group.';
      });
    }
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _title.dispose();
    _lookup.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: Container(
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.sheet)),
        ),
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(width: 40, height: 4, margin: const EdgeInsets.only(bottom: 14), decoration: BoxDecoration(color: AppColors.borderSubtle, borderRadius: BorderRadius.circular(2))),
            ),
            Text('New group', style: AppText.h2()),
            const SizedBox(height: 14),
            _field(_title, 'Group name'),
            const SizedBox(height: 12),
            // Search your contacts (or anyone by name / @username / email).
            TextField(
              controller: _lookup,
              style: AppText.body(),
              cursorColor: AppColors.primary,
              onChanged: _onQuery,
              decoration: InputDecoration(
                hintText: 'Search name, @username or email',
                hintStyle: AppText.body(color: AppColors.textTertiary),
                prefixIcon: Icon(Icons.search_rounded, color: AppColors.textTertiary),
                filled: true,
                fillColor: AppColors.canvas,
                contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(AppRadii.button), borderSide: BorderSide.none),
              ),
            ),
            if (_members.isNotEmpty) ...[
              const SizedBox(height: 12),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final m in _members)
                    Chip(
                      backgroundColor: AppColors.bannerTint,
                      side: BorderSide.none,
                      label: Text(m.name, style: AppText.caption(color: AppColors.primary)),
                      deleteIcon: Icon(Icons.close_rounded, size: 16, color: AppColors.primary),
                      onDeleted: () => _toggle(m),
                    ),
                ],
              ),
            ],
            const SizedBox(height: 8),
            _peopleList(),
            if (_error != null) ...[
              const SizedBox(height: 12),
              Text(_error!, style: AppText.caption(color: AppColors.danger)),
            ],
            const SizedBox(height: 18),
            GradientButton(label: 'Create group', loading: _busy, onPressed: _busy ? null : _create),
          ],
        ),
      ),
    );
  }

  // The selectable people list: live search results when searching, else your
  // contacts. Tap a row to add/remove it from the group.
  Widget _peopleList() {
    final searching = _lookup.text.trim().length >= 2;
    final people = searching ? _results : _contacts;
    if (searching && _searching && people.isEmpty) {
      return Padding(padding: EdgeInsets.symmetric(vertical: 20), child: Center(child: CircularProgressIndicator(color: AppColors.primary)));
    }
    if (people.isEmpty) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 18),
        child: Center(child: Text(searching ? 'No users found' : 'Search to find people to add', style: AppText.caption(color: AppColors.textSecondary))),
      );
    }
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.32),
      child: ListView.builder(
        shrinkWrap: true,
        itemCount: people.length,
        itemBuilder: (_, i) {
          final u = people[i];
          final selected = _members.any((m) => m.id == u.id);
          return ListTile(
            contentPadding: EdgeInsets.zero,
            leading: CircleAvatar(
              radius: 18,
              backgroundColor: AppColors.primary.withValues(alpha: 0.15),
              backgroundImage: (u.avatarUrl?.isNotEmpty ?? false) ? CachedNetworkImageProvider(u.avatarUrl!) : null,
              child: (u.avatarUrl?.isNotEmpty ?? false) ? null : Text(u.name.isNotEmpty ? u.name[0].toUpperCase() : '?', style: AppText.body(color: AppColors.primary)),
            ),
            title: Text(u.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.body()),
            subtitle: (u.username?.isNotEmpty ?? false)
                ? Text('@${u.username}', maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.caption(color: AppColors.textTertiary))
                : null,
            trailing: Icon(selected ? Icons.check_circle_rounded : Icons.circle_outlined, color: selected ? AppColors.primary : AppColors.textTertiary),
            onTap: () => _toggle(u),
          );
        },
      ),
    );
  }

  Widget _field(TextEditingController c, String hint) => TextField(
        controller: c,
        style: AppText.body(),
        cursorColor: AppColors.primary,
        decoration: InputDecoration(
          hintText: hint,
          hintStyle: AppText.body(color: AppColors.textTertiary),
          filled: true,
          fillColor: AppColors.canvas,
          contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(AppRadii.button), borderSide: BorderSide.none),
        ),
      );
}
