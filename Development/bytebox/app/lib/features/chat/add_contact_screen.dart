import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import 'qr_connect.dart';

/// Count of incoming connection requests, for the header badge.
final incomingRequestsProvider = FutureProvider.autoDispose<int>((ref) async {
  final reqs = await ref.read(apiClientProvider).listContactRequests();
  return reqs.length;
});

/// Add Friends / Connect: search by @username or email, send a connection
/// request, and reach the incoming/outgoing requests inbox.
///
/// Free-form phone search is gone — the server no longer answers phone-shaped
/// queries. Finding people from your address book still works, via the
/// permission-gated contact sync on the Contacts screen.
class AddContactScreen extends ConsumerStatefulWidget {
  const AddContactScreen({super.key});

  @override
  ConsumerState<AddContactScreen> createState() => _AddContactScreenState();
}

class _AddContactScreenState extends ConsumerState<AddContactScreen> {
  final _controller = TextEditingController();
  Timer? _debounce;
  String _query = '';
  Future<List<PublicUser>>? _future;
  // Local relation overrides after an action (so the button updates instantly).
  final Map<String, String> _relation = {};

  @override
  void dispose() {
    _debounce?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _onQuery(String v) {
    _query = v.trim();
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), () {
      setState(() {
        _relation.clear();
        _future = _query.length < 2 ? null : ref.read(apiClientProvider).searchUsers(_query);
      });
    });
  }

  Future<void> _send(PublicUser u) async {
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _relation[u.id] = 'requested');
    try {
      final status = await ref.read(apiClientProvider).sendContactRequest(u.id);
      if (status == 'accepted') {
        setState(() => _relation[u.id] = 'contact');
        ref.invalidate(incomingRequestsProvider);
      }
      messenger.showSnackBar(SnackBar(content: Text(status == 'accepted' ? 'Connected' : 'Request sent')));
    } catch (e) {
      setState(() => _relation[u.id] = u.relation);
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not send request'))));
    }
  }

  Future<void> _accept(PublicUser u) async {
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _relation[u.id] = 'contact');
    try {
      // The incoming request id isn't on a search row; accept-by-sending resolves
      // it server-side (a counter-request auto-accepts the pending one).
      await ref.read(apiClientProvider).sendContactRequest(u.id);
      ref.invalidate(incomingRequestsProvider);
      messenger.showSnackBar(const SnackBar(content: Text('Connected')));
    } catch (e) {
      setState(() => _relation[u.id] = u.relation);
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not accept'))));
    }
  }

  @override
  Widget build(BuildContext context) {
    final incoming = ref.watch(incomingRequestsProvider).asData?.value ?? 0;
    return AuroraScaffold(
      appBar: AppBar(
        title: Text('Add contact', style: AppText.title()),
        actions: [
          IconButton(
            icon: Icon(Icons.qr_code_rounded, color: AppColors.primary),
            tooltip: 'My QR code',
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ProfileQrScreen())),
          ),
          IconButton(
            icon: Icon(Icons.qr_code_scanner_rounded, color: AppColors.primary),
            tooltip: 'Scan QR',
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ScanQrScreen())),
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: TextField(
              controller: _controller,
              autofocus: true,
              style: AppText.body(),
              cursorColor: AppColors.primary,
              onChanged: _onQuery,
              decoration: InputDecoration(
                hintText: 'Search @username or email',
                hintStyle: AppText.body(color: AppColors.textTertiary),
                prefixIcon: Icon(Icons.search_rounded, color: AppColors.textTertiary),
                filled: true,
                fillColor: AppColors.surface,
                contentPadding: const EdgeInsets.symmetric(vertical: 4),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(AppRadii.listRow),
                  borderSide: BorderSide(color: AppColors.borderSubtle),
                ),
                focusedBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(AppRadii.listRow),
                  borderSide: BorderSide(color: AppColors.primary),
                ),
              ),
            ),
          ),
          // Requests inbox row (with incoming badge).
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: SolidCard(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            onTap: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const ContactRequestsScreen()),
            ),
            child: Row(
              children: [
                Icon(Icons.group_add_rounded, color: AppColors.primary, size: 22),
                const SizedBox(width: 12),
                Expanded(child: Text('Connection requests', style: AppText.title())),
                if (incoming > 0)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                    decoration: BoxDecoration(color: AppColors.danger, borderRadius: BorderRadius.circular(11)),
                    child: Text('$incoming', style: AppText.caption(color: Colors.white).copyWith(fontWeight: FontWeight.w800)),
                  ),
                const SizedBox(width: 6),
                Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
              ],
            ),
          ),
          ),
          Expanded(child: _results()),
        ],
      ),
    );
  }

  Widget _results() {
    if (_future == null) {
      return Center(
        child: Text('Search by @username or email', style: AppText.body(color: AppColors.textSecondary)),
      );
    }
    return FutureBuilder<List<PublicUser>>(
      future: _future,
      builder: (context, snap) {
        if (snap.connectionState == ConnectionState.waiting) {
          return Center(child: CircularProgressIndicator(color: AppColors.primary));
        }
        final users = snap.data ?? const <PublicUser>[];
        if (users.isEmpty) {
          return Center(child: Text('No users found', style: AppText.body(color: AppColors.textSecondary)));
        }
        return ListView.separated(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
          itemCount: users.length,
          separatorBuilder: (_, _) => const SizedBox(height: 8),
          itemBuilder: (_, i) => _UserRow(
            user: users[i],
            relation: _relation[users[i].id] ?? users[i].relation,
            onAdd: () => _send(users[i]),
            onAccept: () => _accept(users[i]),
            onReport: () => _reportDialog(users[i]),
          ),
        );
      },
    );
  }

  Future<void> _reportDialog(PublicUser u) async {
    final messenger = ScaffoldMessenger.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
        title: Text('Report ${u.name}?', style: AppText.title()),
        content: Text('Our team will review this account.', style: AppText.body(color: AppColors.textSecondary)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Report', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700))),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(apiClientProvider).reportUser(userId: u.id, reason: 'user_report');
      messenger.showSnackBar(const SnackBar(content: Text('Report submitted')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not submit report')));
    }
  }
}

class _UserRow extends StatelessWidget {
  final PublicUser user;
  final String relation;
  final VoidCallback onAdd;
  final VoidCallback onAccept;
  final VoidCallback onReport;
  const _UserRow({required this.user, required this.relation, required this.onAdd, required this.onAccept, required this.onReport});

  @override
  Widget build(BuildContext context) {
    return SolidCard(
      padding: const EdgeInsets.fromLTRB(12, 10, 6, 10),
      child: Row(
        children: [
          CircleAvatar(
            radius: 20,
            backgroundColor: AppColors.primary.withValues(alpha: 0.15),
            child: Text(user.initial, style: AppText.title(color: AppColors.primary)),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(user.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
                if (user.username != null && user.username!.isNotEmpty)
                  Text('@${user.username}', style: AppText.caption(color: AppColors.textSecondary)),
              ],
            ),
          ),
          _action(),
          IconButton(
            icon: Icon(Icons.flag_outlined, size: 18, color: AppColors.textTertiary),
            tooltip: 'Report',
            visualDensity: VisualDensity.compact,
            onPressed: onReport,
          ),
        ],
      ),
    );
  }

  Widget _action() {
    switch (relation) {
      case 'contact':
        return Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Icon(Icons.check_circle_rounded, size: 16, color: AppColors.success),
            const SizedBox(width: 4),
            Text('Contact', style: AppText.caption(color: AppColors.success).copyWith(fontWeight: FontWeight.w700)),
          ]),
        );
      case 'requested':
        return Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10),
          child: Text('Requested', style: AppText.caption(color: AppColors.textTertiary).copyWith(fontWeight: FontWeight.w700)),
        );
      case 'incoming':
        return TextButton(
          onPressed: onAccept,
          child: Text('Accept', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
        );
      case 'blocked':
        return Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10),
          child: Text('Blocked', style: AppText.caption(color: AppColors.danger)),
        );
      default:
        return TextButton.icon(
          onPressed: onAdd,
          icon: Icon(Icons.person_add_alt_1_rounded, size: 18, color: AppColors.primary),
          label: Text('Add', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
        );
    }
  }
}

/// Incoming + outgoing connection requests, with accept / reject / cancel.
class ContactRequestsScreen extends ConsumerStatefulWidget {
  const ContactRequestsScreen({super.key});

  @override
  ConsumerState<ContactRequestsScreen> createState() => _ContactRequestsScreenState();
}

class _ContactRequestsScreenState extends ConsumerState<ContactRequestsScreen> {
  int _seg = 0; // 0 = incoming, 1 = sent
  late Future<List<ContactRequest>> _future = _load();

  Future<List<ContactRequest>> _load() =>
      ref.read(apiClientProvider).listContactRequests(outgoing: _seg == 1);

  void _refresh() => setState(() => _future = _load());

  Future<void> _act(Future<void> Function() op, String done) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await op();
      ref.invalidate(incomingRequestsProvider);
      _refresh();
      messenger.showSnackBar(SnackBar(content: Text(done)));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Something went wrong')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final api = ref.read(apiClientProvider);
    return AuroraScaffold(
      appBar: AppBar(title: Text('Requests', style: AppText.title())),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: SegmentedButton<int>(
              segments: const [
                ButtonSegment(value: 0, label: Text('Received')),
                ButtonSegment(value: 1, label: Text('Sent')),
              ],
              selected: {_seg},
              onSelectionChanged: (s) => setState(() {
                _seg = s.first;
                _future = _load();
              }),
            ),
          ),
          Expanded(
            child: FutureBuilder<List<ContactRequest>>(
              future: _future,
              builder: (context, snap) {
                if (snap.connectionState == ConnectionState.waiting) {
                  return Center(child: CircularProgressIndicator(color: AppColors.primary));
                }
                final reqs = snap.data ?? const <ContactRequest>[];
                if (reqs.isEmpty) {
                  return Center(child: Text(_seg == 0 ? 'No requests' : 'No sent requests', style: AppText.body(color: AppColors.textSecondary)));
                }
                return ListView.separated(
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                  itemCount: reqs.length,
                  separatorBuilder: (_, _) => const SizedBox(height: 8),
                  itemBuilder: (_, i) {
                    final req = reqs[i];
                    return SolidCard(
                      padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                      child: Row(
                        children: [
                          CircleAvatar(
                            radius: 20,
                            backgroundColor: AppColors.primary.withValues(alpha: 0.15),
                            child: Text(req.user.initial, style: AppText.title(color: AppColors.primary)),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(req.user.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
                                if (req.user.username != null && req.user.username!.isNotEmpty)
                                  Text('@${req.user.username}', style: AppText.caption(color: AppColors.textSecondary)),
                              ],
                            ),
                          ),
                          if (_seg == 0) ...[
                            TextButton(
                              onPressed: () => _act(() => api.acceptContactRequest(req.id), 'Connected'),
                              child: Text('Accept', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
                            ),
                            IconButton(
                              icon: Icon(Icons.close_rounded, color: AppColors.textTertiary),
                              tooltip: 'Reject',
                              onPressed: () => _act(() => api.rejectContactRequest(req.id), 'Rejected'),
                            ),
                          ] else
                            TextButton(
                              onPressed: () => _act(() => api.cancelContactRequest(req.id), 'Canceled'),
                              child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary)),
                            ),
                        ],
                      ),
                    );
                  },
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}
