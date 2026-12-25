import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_contacts/flutter_contacts.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../share/share_link.dart';
import 'add_contact_screen.dart';
import 'chat_thread_screen.dart';
import 'new_chat.dart';
import 'realtime.dart';
import 'tg_theme.dart';

/// A phone-book entry we can try to match (or invite): display name + one
/// normalized E.164 number.
class _DeviceEntry {
  final String name;
  final String phone;
  const _DeviceEntry(this.name, this.phone);
}

/// Best-effort E.164 normalization for Indian-first phone books: keeps an
/// explicit country code, assumes +91 for bare 10-digit numbers. The server
/// re-normalizes, so this only needs to be close.
String? normalizeDevicePhone(String raw) {
  var d = raw.replaceAll(RegExp(r'[^0-9+]'), '');
  if (d.startsWith('00')) d = '+${d.substring(2)}';
  if (d.startsWith('+')) {
    final digits = d.substring(1).replaceAll('+', '');
    return digits.length >= 7 ? '+$digits' : null;
  }
  if (d.startsWith('0')) d = d.substring(1);
  if (d.length == 10) return '+91$d';
  if (d.length > 10 && d.startsWith('91')) return '+$d';
  return d.length >= 7 ? '+$d' : null;
}

/// Telegram-style Contacts: the unified new-chat surface. Device contacts on
/// ByteBox (synced via /contacts/match) + in-app contacts, then phone-book
/// friends not on ByteBox with an Invite action.
class ContactsScreen extends ConsumerStatefulWidget {
  const ContactsScreen({super.key});

  @override
  ConsumerState<ContactsScreen> createState() => _ContactsScreenState();
}

class _ContactsScreenState extends ConsumerState<ContactsScreen> {
  final _search = TextEditingController();
  Timer? _debounce;
  String _query = '';
  List<PublicUser> _globalResults = const [];

  List<RelationUser> _contacts = const [];
  List<_DeviceEntry> _invitable = const [];
  bool _loading = true;
  bool _syncing = false;
  bool _permDenied = false;
  String? _shareUrl;
  String? _shareCode;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    await _refreshContacts();
    if (mounted) setState(() => _loading = false);
    unawaited(_syncDeviceContacts());
    unawaited(_loadReferral());
  }

  Future<void> _refreshContacts() async {
    try {
      final list = await ref.read(apiClientProvider).listContacts();
      list.sort((a, b) => a.displayName.toLowerCase().compareTo(b.displayName.toLowerCase()));
      if (mounted) setState(() => _contacts = list);
    } catch (_) {}
  }

  Future<void> _loadReferral() async {
    try {
      final stats = await ref.read(apiClientProvider).referralStats();
      if (mounted) {
        setState(() {
          _shareUrl = stats.shareUrl;
          _shareCode = stats.code;
        });
      }
    } catch (_) {}
  }

  /// Reads the phone book, matches numbers server-side (which auto-saves
  /// matches as contacts), then reloads the contact list and computes who's
  /// left to invite.
  Future<void> _syncDeviceContacts() async {
    if (_syncing) return;
    setState(() {
      _syncing = true;
      _permDenied = false;
    });
    try {
      final status = await FlutterContacts.permissions.request(PermissionType.read);
      if (status != PermissionStatus.granted && status != PermissionStatus.limited) {
        if (mounted) setState(() => _permDenied = true);
        return;
      }
      final device = await FlutterContacts.getAll(properties: {ContactProperty.phone});
      final entries = <_DeviceEntry>[];
      final seen = <String>{};
      for (final c in device) {
        final name = (c.displayName ?? '').trim();
        if (name.isEmpty) continue;
        for (final p in c.phones) {
          final norm = normalizeDevicePhone(p.number);
          if (norm == null || !seen.add(norm)) continue;
          entries.add(_DeviceEntry(name, norm));
        }
      }
      final matchedPhones = <String>{};
      const chunkSize = 500;
      for (var i = 0; i < entries.length; i += chunkSize) {
        final chunk = entries.sublist(i, i + chunkSize > entries.length ? entries.length : i + chunkSize);
        final matched = await ref
            .read(apiClientProvider)
            .matchContacts([for (final e in chunk) {'phone': e.phone, 'name': e.name}]);
        for (final m in matched) {
          if (m.phone != null) matchedPhones.add(m.phone!);
        }
      }
      // One invite row per contact name (a person with 2 numbers shows once).
      final invitable = <_DeviceEntry>[];
      final invitedNames = <String>{};
      for (final e in entries) {
        if (matchedPhones.contains(e.phone)) continue;
        if (invitedNames.add(e.name.toLowerCase())) invitable.add(e);
      }
      invitable.sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
      if (mounted) setState(() => _invitable = invitable);
      await _refreshContacts();
    } catch (e) {
      // Sync is best-effort; in-app contacts still render.
      debugPrint('contact sync failed: $e');
    } finally {
      if (mounted) setState(() => _syncing = false);
    }
  }

  void _onQuery(String v) {
    _query = v.trim();
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), () async {
      if (!mounted) return;
      if (_query.length < 2) {
        setState(() => _globalResults = const []);
        return;
      }
      try {
        final results = await ref.read(apiClientProvider).searchUsers(_query);
        if (mounted) setState(() => _globalResults = results);
      } catch (_) {}
      if (mounted) setState(() {});
    });
    setState(() {}); // live local filter
  }

  Future<void> _openChat(String userId) async {
    final api = ref.read(apiClientProvider);
    final nav = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final conv = await api.createConversation(userIds: [userId]);
      ref.invalidate(conversationsProvider);
      nav.push(MaterialPageRoute(builder: (_) => ChatThreadScreen(conversation: conv)));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not start the chat')));
    }
  }

  void _invite(BuildContext tileContext, {String? name}) {
    final link = (_shareUrl?.isNotEmpty == true)
        ? _shareUrl!
        : (_shareCode?.isNotEmpty == true ? 'https://byteboxapp.com (code ${_shareCode!})' : 'https://byteboxapp.com');
    final who = name == null ? '' : 'Hey $name! ';
    Share.share(
      '${who}Join me on ByteBox and get free cloud storage: $link',
      subject: 'Join me on ByteBox',
      sharePositionOrigin: shareOriginFrom(tileContext),
    );
  }

  Future<void> _openAddContact() async {
    final added = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => _AddContactSheet(onInvite: _invite),
    );
    if (added == true) {
      await _refreshContacts();
    }
  }

  @override
  Widget build(BuildContext context) {
    final q = _query.toLowerCase();
    final contacts = q.isEmpty
        ? _contacts
        : _contacts
            .where((c) =>
                c.displayName.toLowerCase().contains(q) ||
                c.name.toLowerCase().contains(q) ||
                (c.username ?? '').toLowerCase().contains(q))
            .toList();
    final invitable = q.isEmpty
        ? _invitable
        : _invitable.where((e) => e.name.toLowerCase().contains(q) || e.phone.contains(_query)).toList();
    final contactIds = {for (final c in _contacts) c.id};
    final global = _globalResults.where((u) => !contactIds.contains(u.id)).toList();

    return Scaffold(
      backgroundColor: Tg.listBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        elevation: 0,
        iconTheme: const IconThemeData(color: Tg.accent),
        title: Text('Contacts', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
        bottom: _syncing
            ? const PreferredSize(
                preferredSize: Size.fromHeight(2),
                child: LinearProgressIndicator(minHeight: 2, color: Tg.accent, backgroundColor: Colors.transparent),
              )
            : null,
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator(color: Tg.accent))
          : RefreshIndicator(
              color: Tg.accent,
              backgroundColor: Colors.white,
              onRefresh: () async {
                await _syncDeviceContacts();
              },
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.only(bottom: 40),
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 10, 16, 4),
                    child: TextField(
                      controller: _search,
                      onChanged: _onQuery,
                      style: tgText(16, color: Tg.title),
                      cursorColor: Tg.accent,
                      decoration: InputDecoration(
                        hintText: 'Search name, @username or phone',
                        hintStyle: tgText(15, color: Tg.placeholder),
                        prefixIcon: const Icon(Icons.search_rounded, color: Tg.subtitle, size: 22),
                        filled: true,
                        fillColor: Colors.white,
                        isDense: true,
                        contentPadding: const EdgeInsets.symmetric(vertical: 10),
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide.none),
                      ),
                    ),
                  ),
                  if (q.isEmpty) ...[
                    _ActionRow(
                      icon: Icons.group_add_rounded,
                      label: 'New Group',
                      onTap: () => showNewGroupSheet(context),
                    ),
                    _ActionRow(
                      icon: Icons.person_add_alt_1_rounded,
                      label: 'Add Contact',
                      onTap: _openAddContact,
                    ),
                    Builder(
                      builder: (rowCtx) => _ActionRow(
                        icon: Icons.share_rounded,
                        label: 'Invite Friends',
                        onTap: () => _invite(rowCtx),
                      ),
                    ),
                    _ActionRow(
                      icon: Icons.mark_email_unread_rounded,
                      label: 'Requests',
                      badge: ref.watch(incomingRequestsProvider).asData?.value ?? 0,
                      onTap: () => Navigator.of(context).push(
                        MaterialPageRoute(builder: (_) => const AddContactScreen()),
                      ),
                    ),
                    _ActionRow(
                      icon: Icons.alternate_email_rounded,
                      label: 'New message by email or code',
                      onTap: () => showNewMessageDialog(context),
                    ),
                  ],
                  if (_permDenied)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 10, 16, 2),
                      child: Container(
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
                        child: Row(
                          children: [
                            const Icon(Icons.contacts_rounded, color: Tg.subtitle, size: 20),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Text('Allow contact access to find friends already on ByteBox.',
                                  style: tgText(13.5, color: Tg.subtitle, height: 1.25)),
                            ),
                            TextButton(
                              onPressed: _syncDeviceContacts,
                              child: Text('Allow', style: tgText(14, color: Tg.accent, weight: FontWeight.w700)),
                            ),
                          ],
                        ),
                      ),
                    ),
                  if (contacts.isNotEmpty) ...[
                    _SectionHeader(q.isEmpty ? 'CONTACTS ON BYTEBOX' : 'CONTACTS'),
                    for (var i = 0; i < contacts.length; i++)
                      _ContactRow(
                        user: contacts[i],
                        last: i == contacts.length - 1,
                        onTap: () => _openChat(contacts[i].id),
                      ),
                  ],
                  if (q.isNotEmpty && global.isNotEmpty) ...[
                    const _SectionHeader('GLOBAL SEARCH'),
                    for (final u in global)
                      _GlobalRow(user: u, onTap: () => _openChat(u.id)),
                  ],
                  if (invitable.isNotEmpty) ...[
                    const _SectionHeader('INVITE TO BYTEBOX'),
                    for (var i = 0; i < invitable.length; i++)
                      Builder(
                        builder: (rowCtx) => _InviteRow(
                          entry: invitable[i],
                          last: i == invitable.length - 1,
                          onInvite: () => _invite(rowCtx, name: invitable[i].name.split(' ').first),
                        ),
                      ),
                  ],
                  if (contacts.isEmpty && invitable.isEmpty && global.isEmpty && !_syncing)
                    Padding(
                      padding: const EdgeInsets.all(40),
                      child: Column(
                        children: [
                          const Icon(Icons.contacts_outlined, size: 44, color: Tg.subtitle),
                          const SizedBox(height: 12),
                          Text(
                            q.isEmpty ? 'No contacts yet.\nAdd one or invite your friends.' : 'No matches for "$_query"',
                            textAlign: TextAlign.center,
                            style: tgText(15, color: Tg.subtitle, height: 1.3),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
    );
  }
}

class _SectionHeader extends StatelessWidget {
  final String text;
  const _SectionHeader(this.text);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 18, 16, 6),
        child: Text(text, style: tgText(13, color: Tg.sectionText, weight: FontWeight.w400, letterSpacing: -0.1)),
      );
}

class _ActionRow extends StatelessWidget {
  final IconData icon;
  final String label;
  final int badge;
  final VoidCallback onTap;
  const _ActionRow({required this.icon, required this.label, required this.onTap, this.badge = 0});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Tg.listBg,
      child: InkWell(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
          decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Tg.separator, width: 0.6))),
          child: Row(
            children: [
              Icon(icon, color: Tg.accent, size: 22),
              const SizedBox(width: 14),
              Expanded(child: Text(label, style: tgText(16, color: Tg.accent, weight: FontWeight.w500))),
              if (badge > 0)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                  decoration: BoxDecoration(color: Tg.badgeBlue, borderRadius: BorderRadius.circular(10)),
                  child: Text('$badge', style: tgText(13, color: Colors.white, weight: FontWeight.w600, letterSpacing: 0)),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ContactRow extends StatelessWidget {
  final RelationUser user;
  final bool last;
  final VoidCallback onTap;
  const _ContactRow({required this.user, required this.last, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final subtitle = user.username != null
        ? '@${user.username}'
        : (user.alias?.isNotEmpty == true && user.name != user.alias ? user.name : 'On ByteBox');
    return Material(
      color: Tg.listBg,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.only(left: 14, top: 6, bottom: 6),
          child: Row(
            children: [
              TgAvatar(label: user.displayName, size: 46, imageUrl: user.avatarUrl),
              const SizedBox(width: 12),
              Expanded(
                child: Container(
                  padding: const EdgeInsets.only(right: 14, top: 4, bottom: 10),
                  decoration: last ? null : const BoxDecoration(border: Border(bottom: BorderSide(color: Tg.separator, width: 0.6))),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(user.displayName, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(16.5, color: Tg.title, weight: FontWeight.w600)),
                      const SizedBox(height: 2),
                      Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13.5, color: Tg.subtitle)),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _GlobalRow extends StatelessWidget {
  final PublicUser user;
  final VoidCallback onTap;
  const _GlobalRow({required this.user, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Tg.listBg,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 6, 14, 6),
          child: Row(
            children: [
              TgAvatar(label: user.name, size: 46, imageUrl: user.avatarUrl),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(user.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(16.5, color: Tg.title, weight: FontWeight.w600)),
                    if (user.username != null)
                      Text('@${user.username}', style: tgText(13.5, color: Tg.subtitle)),
                  ],
                ),
              ),
              const Icon(Icons.chat_bubble_outline_rounded, color: Tg.accent, size: 20),
            ],
          ),
        ),
      ),
    );
  }
}

class _InviteRow extends StatelessWidget {
  final _DeviceEntry entry;
  final bool last;
  final VoidCallback onInvite;
  const _InviteRow({required this.entry, required this.last, required this.onInvite});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(left: 14, top: 6, bottom: 6),
      child: Row(
        children: [
          TgAvatar(label: entry.name, size: 46),
          const SizedBox(width: 12),
          Expanded(
            child: Container(
              padding: const EdgeInsets.only(right: 14, top: 4, bottom: 10),
              decoration: last ? null : const BoxDecoration(border: Border(bottom: BorderSide(color: Tg.separator, width: 0.6))),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(entry.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(16.5, color: Tg.title, weight: FontWeight.w600)),
                        const SizedBox(height: 2),
                        Text(entry.phone, style: tgText(13.5, color: Tg.subtitle)),
                      ],
                    ),
                  ),
                  TextButton(
                    onPressed: onInvite,
                    child: Text('Invite', style: tgText(14.5, color: Tg.accent, weight: FontWeight.w700)),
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

/// Add Contact by name + phone: matches against ByteBox (auto-saving with the
/// name as alias) and optionally saves to the device phone book. Not found →
/// offer an invite.
class _AddContactSheet extends ConsumerStatefulWidget {
  final void Function(BuildContext tileContext, {String? name}) onInvite;
  const _AddContactSheet({required this.onInvite});
  @override
  ConsumerState<_AddContactSheet> createState() => _AddContactSheetState();
}

class _AddContactSheetState extends ConsumerState<_AddContactSheet> {
  final _name = TextEditingController();
  final _phone = TextEditingController();
  bool _saveToPhone = true;
  bool _busy = false;
  String? _error;
  String? _notFoundPhone;

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final name = _name.text.trim();
    final norm = normalizeDevicePhone(_phone.text);
    if (name.isEmpty) {
      setState(() => _error = 'Enter a name.');
      return;
    }
    if (norm == null) {
      setState(() => _error = 'Enter a valid phone number (with country code for non-Indian numbers).');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
      _notFoundPhone = null;
    });
    final api = ref.read(apiClientProvider);
    final nav = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final matched = await api.matchContacts([
        {'phone': norm, 'name': name}
      ]);
      if (_saveToPhone) {
        try {
          final status = await FlutterContacts.permissions.request(PermissionType.readWrite);
          if (status == PermissionStatus.granted || status == PermissionStatus.limited) {
            await FlutterContacts.create(Contact(
              name: Name(first: name),
              phones: [Phone(number: norm)],
            ));
          }
        } catch (_) {} // device save is best-effort
      }
      if (matched.isEmpty) {
        setState(() {
          _busy = false;
          _notFoundPhone = norm;
        });
        return;
      }
      messenger.showSnackBar(SnackBar(content: Text('$name added to contacts')));
      nav.pop(true);
    } catch (_) {
      setState(() {
        _busy = false;
        _error = 'Could not add the contact. Please try again.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: Container(
        decoration: const BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
        ),
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: 14),
                decoration: BoxDecoration(color: Tg.separator, borderRadius: BorderRadius.circular(2)),
              ),
            ),
            Text('Add Contact', style: tgText(18, color: Tg.title, weight: FontWeight.w700)),
            const SizedBox(height: 14),
            _field(_name, 'Name', TextInputType.name),
            const SizedBox(height: 10),
            _field(_phone, 'Phone number', TextInputType.phone),
            const SizedBox(height: 6),
            Row(
              children: [
                Checkbox(
                  value: _saveToPhone,
                  activeColor: Tg.accent,
                  onChanged: (v) => setState(() => _saveToPhone = v ?? true),
                ),
                Expanded(child: Text('Also save to my phone', style: tgText(14, color: Tg.subtitle))),
              ],
            ),
            if (_error != null) ...[
              const SizedBox(height: 6),
              Text(_error!, style: tgText(13.5, color: const Color(0xFFE53935))),
            ],
            if (_notFoundPhone != null) ...[
              const SizedBox(height: 6),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(color: Tg.listBg, borderRadius: BorderRadius.circular(12)),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('$_notFoundPhone isn\'t on ByteBox yet.', style: tgText(14, color: Tg.title, weight: FontWeight.w600)),
                    const SizedBox(height: 6),
                    Builder(
                      builder: (btnCtx) => TextButton(
                        onPressed: () => widget.onInvite(btnCtx, name: _name.text.trim().split(' ').first),
                        child: Text('Invite to ByteBox', style: tgText(14.5, color: Tg.accent, weight: FontWeight.w700)),
                      ),
                    ),
                  ],
                ),
              ),
            ],
            const SizedBox(height: 12),
            SizedBox(
              height: 44,
              child: Material(
                color: Tg.accent,
                borderRadius: BorderRadius.circular(10),
                child: InkWell(
                  borderRadius: BorderRadius.circular(10),
                  onTap: _busy ? null : _save,
                  child: Center(
                    child: _busy
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                        : Text('Save', style: tgText(15.5, color: Colors.white, weight: FontWeight.w700, letterSpacing: 0)),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _field(TextEditingController c, String hint, TextInputType type) => TextField(
        controller: c,
        keyboardType: type,
        style: tgText(16, color: Tg.title),
        cursorColor: Tg.accent,
        decoration: InputDecoration(
          hintText: hint,
          hintStyle: tgText(15, color: Tg.placeholder),
          filled: true,
          fillColor: Tg.listBg,
          isDense: true,
          contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide.none),
        ),
      );
}
