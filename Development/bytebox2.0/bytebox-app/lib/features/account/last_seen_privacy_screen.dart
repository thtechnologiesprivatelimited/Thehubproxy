import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';

/// Settings → Privacy → Last Seen & Online. Telegram-style single control with
/// four modes; "My Contacts Except…" opens a searchable multi-select of contacts
/// to exclude. Last-seen and online status are governed together (one setting).
class LastSeenPrivacyScreen extends ConsumerStatefulWidget {
  final PrivacySettings initial;

  /// Bubbles every saved change up so the parent Privacy screen's summary stays
  /// in sync without a reload.
  final ValueChanged<PrivacySettings> onChanged;
  const LastSeenPrivacyScreen({super.key, required this.initial, required this.onChanged});

  @override
  ConsumerState<LastSeenPrivacyScreen> createState() => _LastSeenPrivacyScreenState();
}

class _LastSeenPrivacyScreenState extends ConsumerState<LastSeenPrivacyScreen> {
  late PrivacySettings _p = widget.initial;
  bool _busy = false;

  Future<void> _push(Map<String, dynamic> change, PrivacySettings optimistic) async {
    final prev = _p;
    setState(() {
      _p = optimistic;
      _busy = true;
    });
    widget.onChanged(optimistic);
    try {
      final saved = await ref.read(apiClientProvider).updatePrivacy(change);
      if (!mounted) return;
      setState(() => _p = saved);
      widget.onChanged(saved);
    } catch (_) {
      if (!mounted) return;
      setState(() => _p = prev);
      widget.onChanged(prev);
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not save')));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  // Last seen & online move together (one Telegram-style setting).
  void _choose(String value) {
    if (value == _p.lastSeen) return;
    _push({'last_seen': value, 'online_status': value}, _p.copyWith(lastSeen: value, onlineStatus: value));
    if (value == 'contacts_except' && _p.lastSeenExcept.isEmpty) {
      // Jump straight into picking exceptions, like Telegram.
      WidgetsBinding.instance.addPostFrameCallback((_) => _editExceptions());
    }
  }

  Future<void> _editExceptions() async {
    final result = await Navigator.of(context).push<List<String>>(
      MaterialPageRoute(builder: (_) => ExcludeContactsScreen(selected: _p.lastSeenExcept)),
    );
    if (result == null) return;
    _push({'last_seen_except': result}, _p.copyWith(lastSeenExcept: result));
  }

  @override
  Widget build(BuildContext context) {
    final except = _p.lastSeenExcept.length;
    return AuroraScaffold(
      appBar: AppBar(
        title: Text('Last Seen & Online', style: AppText.title()),
        actions: [
          if (_busy)
            const Padding(
              padding: EdgeInsets.only(right: 18),
              child: Center(child: SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.primary))),
            ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
        children: [
          const SectionEyebrow('Who can see my last seen & online'),
          const SizedBox(height: 10),
          _OptionRow(label: 'Everyone', selected: _p.lastSeen == 'everyone', onTap: () => _choose('everyone')),
          _OptionRow(label: 'My Contacts', selected: _p.lastSeen == 'contacts', onTap: () => _choose('contacts')),
          _OptionRow(label: 'My Contacts Except…', selected: _p.lastSeen == 'contacts_except', onTap: () => _choose('contacts_except')),
          _OptionRow(label: 'Nobody', selected: _p.lastSeen == 'nobody', onTap: () => _choose('nobody')),
          const SizedBox(height: 6),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4),
            child: Text(
              "If you don't share your last seen, you won't see other people's last seen either.",
              style: AppText.caption(color: AppColors.textSecondary),
            ),
          ),
          if (_p.lastSeen == 'contacts_except') ...[
            const SizedBox(height: 22),
            const SectionEyebrow('Never share with'),
            const SizedBox(height: 10),
            SolidCard(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              onTap: _editExceptions,
              child: Row(
                children: [
                  const Icon(Icons.person_remove_rounded, size: 20, color: AppColors.primary),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Text(
                      except == 0 ? 'Add contacts to exclude' : '$except contact${except == 1 ? '' : 's'} excluded',
                      style: AppText.body(),
                    ),
                  ),
                  const Icon(Icons.chevron_right_rounded, size: 22, color: AppColors.textSecondary),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _OptionRow extends StatelessWidget {
  final String label;
  final bool selected;
  final VoidCallback onTap;
  const _OptionRow({required this.label, required this.selected, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: SolidCard(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        onTap: onTap,
        child: Row(
          children: [
            Icon(selected ? Icons.radio_button_checked : Icons.radio_button_off,
                size: 22, color: selected ? AppColors.primary : AppColors.textSecondary),
            const SizedBox(width: 14),
            Expanded(child: Text(label, style: AppText.body())),
          ],
        ),
      ),
    );
  }
}

/// Searchable multi-select of the user's contacts. Returns the selected user IDs
/// via Navigator.pop (or null if the user backs out without confirming).
class ExcludeContactsScreen extends ConsumerStatefulWidget {
  final List<String> selected;
  const ExcludeContactsScreen({super.key, required this.selected});

  @override
  ConsumerState<ExcludeContactsScreen> createState() => _ExcludeContactsScreenState();
}

class _ExcludeContactsScreenState extends ConsumerState<ExcludeContactsScreen> {
  final _search = TextEditingController();
  List<RelationUser>? _contacts;
  String? _error;
  late final Set<String> _picked = {...widget.selected};
  String _query = '';

  @override
  void initState() {
    super.initState();
    _load();
    _search.addListener(() => setState(() => _query = _search.text.trim().toLowerCase()));
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final c = await ref.read(apiClientProvider).listContacts();
      if (mounted) setState(() => _contacts = c);
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not load contacts');
    }
  }

  @override
  Widget build(BuildContext context) {
    final all = _contacts;
    final filtered = all == null
        ? const <RelationUser>[]
        : all.where((c) => _query.isEmpty || c.displayName.toLowerCase().contains(_query)).toList();
    return AuroraScaffold(
      appBar: AppBar(
        title: Text('Exclude Contacts', style: AppText.title()),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(_picked.toList()),
            child: Text('Done', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 6),
            child: TextField(
              controller: _search,
              style: AppText.body(),
              decoration: InputDecoration(
                hintText: 'Search contacts',
                hintStyle: AppText.body(color: AppColors.textSecondary),
                prefixIcon: const Icon(Icons.search_rounded, color: AppColors.textSecondary),
                filled: true,
                fillColor: AppColors.surface,
                contentPadding: const EdgeInsets.symmetric(vertical: 0, horizontal: 12),
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide.none),
              ),
            ),
          ),
          if (_picked.isNotEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text('${_picked.length} excluded', style: AppText.caption(color: AppColors.textSecondary)),
              ),
            ),
          Expanded(
            child: _error != null
                ? Center(child: Text(_error!, style: AppText.body(color: AppColors.textSecondary)))
                : all == null
                    ? const Center(child: CircularProgressIndicator(color: AppColors.primary))
                    : all.isEmpty
                        ? Center(child: Text('No contacts yet', style: AppText.body(color: AppColors.textSecondary)))
                        : ListView.builder(
                            padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
                            itemCount: filtered.length,
                            itemBuilder: (_, i) {
                              final c = filtered[i];
                              final on = _picked.contains(c.id);
                              return Padding(
                                padding: const EdgeInsets.only(bottom: 8),
                                child: SolidCard(
                                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                                  onTap: () => setState(() => on ? _picked.remove(c.id) : _picked.add(c.id)),
                                  child: Row(
                                    children: [
                                      CircleAvatar(
                                        radius: 20,
                                        backgroundColor: AppColors.primary.withValues(alpha: 0.15),
                                        child: Text(c.initial, style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
                                      ),
                                      const SizedBox(width: 12),
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(c.displayName, style: AppText.body(), maxLines: 1, overflow: TextOverflow.ellipsis),
                                            if (c.username != null && c.username!.isNotEmpty) ...[
                                              const SizedBox(height: 2),
                                              Text('@${c.username}', style: AppText.caption(color: AppColors.textSecondary)),
                                            ],
                                          ],
                                        ),
                                      ),
                                      Icon(
                                        on ? Icons.check_circle_rounded : Icons.circle_outlined,
                                        color: on ? AppColors.primary : AppColors.textSecondary,
                                        size: 24,
                                      ),
                                    ],
                                  ),
                                ),
                              );
                            },
                          ),
          ),
        ],
      ),
    );
  }
}
