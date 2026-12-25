import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_contacts/flutter_contacts.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import 'contacts_screen.dart' show normalizeDevicePhone;
import 'tg_theme.dart';

/// A reusable, Telegram-style "Add members" picker shared by groups and
/// channels. It surfaces three sources at once — your in-app ByteBox contacts,
/// your phone-book contacts that are on ByteBox (matched server-side), and a
/// global user search — and lets you multi-select. On confirm it pops the
/// selected user ids back to the caller, which performs the actual add (so this
/// widget stays agnostic to group vs. channel).
///
/// Device-contact sync is best-effort and permission-gated: if the user denies
/// contact access the picker still works with in-app contacts + search.
class AddMembersScreen extends ConsumerStatefulWidget {
  final String title;
  final String hint;

  /// Members already in the group/channel — hidden from the pick list so you
  /// can't "add" someone who's already in.
  final Set<String> excludeIds;

  const AddMembersScreen({
    super.key,
    this.title = 'Add Members',
    this.hint = 'Add people from your contacts',
    this.excludeIds = const {},
  });

  @override
  ConsumerState<AddMembersScreen> createState() => _AddMembersScreenState();
}

class _AddMembersScreenState extends ConsumerState<AddMembersScreen> {
  final _search = TextEditingController();
  final Set<String> _selected = {};
  final Map<String, _Pick> _byId = {};

  List<_Pick> _contacts = [];
  List<_Pick> _results = const [];
  String _query = '';
  bool _loading = true;
  bool _syncing = false;
  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    _search.addListener(_onQueryChanged);
    _loadContacts();
    _syncDeviceContacts();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  Future<void> _loadContacts() async {
    try {
      final list = await ref.read(apiClientProvider).listContacts();
      if (!mounted) return;
      setState(() {
        _contacts = [
          for (final u in list)
            if (!widget.excludeIds.contains(u.id)) _Pick.fromRelation(u),
        ];
        _loading = false;
      });
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  /// Matches the phone book server-side (auto-saving matches as in-app contacts),
  /// then reloads the contact list so matched people appear.
  Future<void> _syncDeviceContacts() async {
    if (_syncing) return;
    setState(() => _syncing = true);
    final matched = await syncDeviceContactsToByteBox(ref);
    if (matched && mounted) await _loadContacts();
    if (mounted) setState(() => _syncing = false);
  }

  void _onQueryChanged() {
    final q = _search.text.trim();
    if (q == _query) return;
    _query = q;
    _debounce?.cancel();
    if (q.length < 2) {
      setState(() => _results = const []);
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 350), () async {
      try {
        final users = await ref.read(apiClientProvider).searchUsers(q);
        if (!mounted) return;
        setState(() => _results = [
              for (final u in users)
                if (!widget.excludeIds.contains(u.id)) _Pick.fromPublic(u),
            ]);
      } catch (_) {/* keep prior results */}
    });
    setState(() {});
  }

  void _toggle(_Pick u) {
    setState(() {
      if (_selected.remove(u.id)) {
        return;
      }
      _selected.add(u.id);
      _byId[u.id] = u;
    });
  }

  // When searching, merge locally-matching contacts with global results
  // (contacts first), deduped by id. Otherwise just the contact list.
  List<_Pick> get _visible {
    if (_query.length < 2) return _contacts;
    final q = _query.toLowerCase();
    final local = _contacts.where(
        (u) => u.name.toLowerCase().contains(q) || (u.username ?? '').toLowerCase().contains(q));
    final seen = <String>{};
    final out = <_Pick>[];
    for (final u in [...local, ..._results]) {
      if (seen.add(u.id)) out.add(u);
    }
    return out;
  }

  void _finish() => Navigator.of(context).pop(_selected.toList());

  @override
  Widget build(BuildContext context) {
    final n = _selected.length;
    return Scaffold(
      backgroundColor: Tg.listBg,
      appBar: _Header(
        title: widget.title,
        subtitle: n == 0 ? widget.hint : '$n selected',
        onBack: () => Navigator.of(context).pop(),
      ),
      floatingActionButton: n == 0
          ? null
          : FloatingActionButton(
              onPressed: _finish,
              backgroundColor: Tg.accent,
              child: const Icon(Icons.arrow_forward, color: Colors.white),
            ),
      body: Column(
        children: [
          // Search
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
            child: Container(
              height: 38,
              decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(10)),
              child: Row(
                children: [
                  const SizedBox(width: 8),
                  const Icon(Icons.search, color: Tg.searchText, size: 20),
                  const SizedBox(width: 6),
                  Expanded(
                    child: TextField(
                      controller: _search,
                      style: tgText(16, color: Tg.title),
                      cursorColor: Tg.accent,
                      decoration: InputDecoration(
                        isDense: true,
                        hintText: 'Search by name or @username',
                        hintStyle: tgText(16, color: Tg.searchText),
                        border: InputBorder.none,
                      ),
                    ),
                  ),
                  if (_syncing)
                    const Padding(
                      padding: EdgeInsets.only(right: 10),
                      child: SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent)),
                    ),
                ],
              ),
            ),
          ),
          // Selected chips
          if (_selected.isNotEmpty)
            SizedBox(
              height: 84,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 10),
                children: [
                  for (final id in _selected)
                    if (_byId[id] != null) _PickChip(user: _byId[id]!, onRemove: () => _toggle(_byId[id]!)),
                ],
              ),
            ),
          const Divider(height: 0.5, thickness: 0.5, color: Tg.separator),
          Expanded(child: _list()),
        ],
      ),
    );
  }

  Widget _list() {
    if (_loading) return const Center(child: CircularProgressIndicator(color: Tg.accent));
    final list = _visible;
    if (list.isEmpty) {
      final msg = _query.length >= 2
          ? 'No people found'
          : 'No contacts yet — search by name or @username above.';
      return Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 40),
          child: Text(msg, textAlign: TextAlign.center, style: tgText(15, color: Tg.subtitle)),
        ),
      );
    }
    return ListView.builder(
      itemCount: list.length,
      itemBuilder: (_, i) {
        final u = list[i];
        return _PickRow(user: u, selected: _selected.contains(u.id), onTap: () => _toggle(u));
      },
    );
  }
}

/// Best-effort device-contact sync shared by the add-members picker and the
/// channel-creation subscriber picker: reads the phone book, matches numbers
/// server-side (which auto-saves matches as in-app ByteBox contacts), and
/// returns true when matching ran so the caller can refresh its contact list.
/// Permission-gated; swallows all errors so callers degrade to in-app contacts.
Future<bool> syncDeviceContactsToByteBox(WidgetRef ref) async {
  try {
    final status = await FlutterContacts.permissions.request(PermissionType.read);
    if (status != PermissionStatus.granted && status != PermissionStatus.limited) {
      return false;
    }
    final device = await FlutterContacts.getAll(properties: {ContactProperty.phone});
    final entries = <Map<String, String>>[];
    final seen = <String>{};
    for (final c in device) {
      final name = (c.displayName ?? '').trim();
      if (name.isEmpty) continue;
      for (final p in c.phones) {
        final norm = normalizeDevicePhone(p.number);
        if (norm == null || !seen.add(norm)) continue;
        entries.add({'phone': norm, 'name': name});
      }
    }
    if (entries.isEmpty) return false;
    const chunkSize = 500;
    final api = ref.read(apiClientProvider);
    for (var i = 0; i < entries.length; i += chunkSize) {
      final end = i + chunkSize > entries.length ? entries.length : i + chunkSize;
      await api.matchContacts(entries.sublist(i, end));
    }
    return true;
  } catch (_) {
    return false;
  }
}

/// Unified pickable user (folds RelationUser + PublicUser into one shape).
class _Pick {
  final String id;
  final String name;
  final String? username;
  final String? avatarUrl;
  const _Pick({required this.id, required this.name, this.username, this.avatarUrl});
  factory _Pick.fromRelation(RelationUser u) =>
      _Pick(id: u.id, name: u.displayName, username: u.username, avatarUrl: u.avatarUrl);
  factory _Pick.fromPublic(PublicUser u) => _Pick(
        id: u.id,
        name: (u.alias?.isNotEmpty == true) ? u.alias! : u.name,
        username: u.username,
        avatarUrl: u.avatarUrl,
      );
}

class _Header extends StatelessWidget implements PreferredSizeWidget {
  final String title;
  final String subtitle;
  final VoidCallback onBack;
  const _Header({required this.title, required this.subtitle, required this.onBack});
  @override
  Size get preferredSize => const Size.fromHeight(56);
  @override
  Widget build(BuildContext context) {
    return Container(
      padding: EdgeInsets.only(top: MediaQuery.of(context).padding.top),
      decoration: const BoxDecoration(
        color: Tg.barBg,
        border: Border(bottom: BorderSide(color: Tg.barHairline, width: 0.5)),
      ),
      child: SizedBox(
        height: 56,
        child: Row(
          children: [
            IconButton(icon: const Icon(Icons.arrow_back, color: Tg.title, size: 24), onPressed: onBack),
            Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: tgText(18, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
                Text(subtitle, style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _PickRow extends StatelessWidget {
  final _Pick user;
  final bool selected;
  final VoidCallback onTap;
  const _PickRow({required this.user, required this.selected, required this.onTap});
  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 7, 16, 7),
        child: Row(
          children: [
            _PickAvatar(user: user, size: 46),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(user.name.isEmpty ? 'User' : user.name,
                      maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(16.5, color: Tg.title)),
                  if ((user.username ?? '').isNotEmpty)
                    Text('@${user.username}',
                        maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13.5, color: Tg.subtitle)),
                ],
              ),
            ),
            const SizedBox(width: 10),
            selected
                ? Container(
                    width: 24,
                    height: 24,
                    decoration: const BoxDecoration(shape: BoxShape.circle, color: Tg.accent),
                    child: const Icon(Icons.check, color: Colors.white, size: 16),
                  )
                : Container(
                    width: 24,
                    height: 24,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(color: Tg.fieldBorder, width: 1.5),
                    ),
                  ),
          ],
        ),
      ),
    );
  }
}

class _PickChip extends StatelessWidget {
  final _Pick user;
  final VoidCallback onRemove;
  const _PickChip({required this.user, required this.onRemove});
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6),
      child: SizedBox(
        width: 62,
        child: Column(
          children: [
            Stack(
              clipBehavior: Clip.none,
              children: [
                _PickAvatar(user: user, size: 54),
                Positioned(
                  right: -2,
                  top: -2,
                  child: GestureDetector(
                    onTap: onRemove,
                    child: Container(
                      width: 22,
                      height: 22,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: Tg.muteGray,
                        border: Border.all(color: Tg.listBg, width: 2),
                      ),
                      child: const Icon(Icons.close, color: Colors.white, size: 13),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 3),
            Text(user.name.split(' ').first,
                maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(12, color: Tg.title)),
          ],
        ),
      ),
    );
  }
}

/// Avatar: network image when available, else a gradient initial.
class _PickAvatar extends StatelessWidget {
  final _Pick user;
  final double size;
  const _PickAvatar({required this.user, required this.size});
  @override
  Widget build(BuildContext context) {
    final url = user.avatarUrl;
    if (url != null && url.isNotEmpty) {
      return ClipOval(
        child: Image.network(
          url,
          width: size,
          height: size,
          fit: BoxFit.cover,
          errorBuilder: (_, _, _) => TgAvatar(label: user.name, size: size),
        ),
      );
    }
    return TgAvatar(label: user.name, size: size);
  }
}
