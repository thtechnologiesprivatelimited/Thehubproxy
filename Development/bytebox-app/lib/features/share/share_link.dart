import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/analytics.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';

/// The secure-link controls a user picks before a share is created. The defaults
/// reproduce the original behavior exactly — no password, never expire, no
/// download cap — so a plain share never regresses.
class ShareOptions {
  /// Optional password gate. Empty/null means no password.
  final String? password;

  /// 0 == never expire. Otherwise 1 / 7 / 30 days.
  final int expiresDays;

  /// Optional hard cap on downloads. Null means unlimited.
  final int? maxDownloads;

  const ShareOptions({this.password, this.expiresDays = 0, this.maxDownloads});

  /// The current/no-op behavior: a public, never-expiring, uncapped link.
  static const open = ShareOptions();
}

/// Creates a public share link for [file], copies it to the clipboard, and opens
/// the OS share sheet so the user can send it anywhere. One path for every entry
/// point (file row, actions sheet, video player, image viewer).
///
/// When a [context] is supplied, a small "secure link" options sheet is shown
/// first so the user can set a password, expiry, and a download cap. Pass null
/// (or skip it) to create a plain open link with no extra prompt — the original
/// behavior — which is what entry points without a foreground context use.
///
/// Pass the captured [messenger] and an optional [origin] rect (the iPad popover
/// anchor) so the call survives the source widget being dismissed.
Future<void> createAndShareLink({
  required WidgetRef ref,
  required FileItem file,
  required ScaffoldMessengerState messenger,
  BuildContext? context,
  Rect? origin,
}) async {
  var options = ShareOptions.open;
  if (context != null) {
    final picked = await showShareOptionsSheet(context);
    if (picked == null) return; // user dismissed — don't create a link
    options = picked;
  }

  try {
    final hasPassword = options.password?.trim().isNotEmpty ?? false;
    final url = await ref.read(apiClientProvider).createShare(
          fileId: file.id,
          password: hasPassword ? options.password!.trim() : null,
          expiresDays: options.expiresDays,
          maxDownloads: options.maxDownloads,
        );
    ref.read(analyticsProvider).shareCreated(
          hasPassword ? 'password' : (options.expiresDays > 0 ? 'expiring' : 'public'),
        );
    await Clipboard.setData(ClipboardData(text: url));
    await Share.share(
      url,
      subject: 'ByteBox: ${file.name}',
      sharePositionOrigin: origin,
    );
  } catch (_) {
    messenger.showSnackBar(
      const SnackBar(content: Text('Could not create share link')),
    );
  }
}

/// Presents the secure-link options sheet. Returns the chosen [ShareOptions], or
/// null if the user backed out without creating a link.
Future<ShareOptions?> showShareOptionsSheet(BuildContext context) {
  return showModalBottomSheet<ShareOptions>(
    context: context,
    backgroundColor: Colors.transparent,
    isScrollControlled: true,
    builder: (_) => const _ShareOptionsSheet(),
  );
}

class _ShareOptionsSheet extends StatefulWidget {
  const _ShareOptionsSheet();

  @override
  State<_ShareOptionsSheet> createState() => _ShareOptionsSheetState();
}

class _ShareOptionsSheetState extends State<_ShareOptionsSheet> {
  final _passwordCtl = TextEditingController();
  final _maxDownloadsCtl = TextEditingController();
  bool _obscure = true;
  int _expiresDays = 0;

  static const _expiryChoices = <(int, String)>[
    (0, 'Never'),
    (1, '1 day'),
    (7, '7 days'),
    (30, '30 days'),
  ];

  @override
  void dispose() {
    _passwordCtl.dispose();
    _maxDownloadsCtl.dispose();
    super.dispose();
  }

  void _create() {
    final pw = _passwordCtl.text.trim();
    final maxRaw = int.tryParse(_maxDownloadsCtl.text.trim());
    Navigator.pop(
      context,
      ShareOptions(
        password: pw.isEmpty ? null : pw,
        expiresDays: _expiresDays,
        maxDownloads: (maxRaw != null && maxRaw > 0) ? maxRaw : null,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;
    final safeBottom = MediaQuery.of(context).padding.bottom;

    return Padding(
      padding: EdgeInsets.fromLTRB(12, 0, 12, bottomInset + safeBottom + 12),
      child: GlassCard(
        strong: true,
        radius: AppRadii.sheet,
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                decoration: BoxDecoration(color: AppColors.borderSubtle, borderRadius: BorderRadius.circular(2)),
              ),
            ),
            const SizedBox(height: 16),
            Row(
              children: [
                const AuroraIconTile(icon: Icons.lock_outline_rounded),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Secure link', style: AppText.h2()),
                      const SizedBox(height: 2),
                      Text('Add a password, expiry, or download cap.', style: AppText.caption()),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 18),

            // ── Password ────────────────────────────────────────────────────
            Text('Password', style: AppText.title()),
            const SizedBox(height: 8),
            TextField(
              controller: _passwordCtl,
              obscureText: _obscure,
              style: AppText.body(),
              cursorColor: AppColors.primary,
              decoration: InputDecoration(
                hintText: 'Optional — leave blank for none',
                hintStyle: AppText.body(color: AppColors.textTertiary),
                filled: true,
                fillColor: AppColors.canvas,
                contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(AppRadii.listRow),
                  borderSide: const BorderSide(color: AppColors.borderSubtle),
                ),
                focusedBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(AppRadii.listRow),
                  borderSide: const BorderSide(color: AppColors.primary),
                ),
                suffixIcon: IconButton(
                  tooltip: _obscure ? 'Show' : 'Hide',
                  icon: Icon(_obscure ? Icons.visibility_off_rounded : Icons.visibility_rounded, color: AppColors.textTertiary, size: 20),
                  onPressed: () => setState(() => _obscure = !_obscure),
                ),
              ),
            ),
            const SizedBox(height: 18),

            // ── Expiry ──────────────────────────────────────────────────────
            Text('Expires', style: AppText.title()),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final (days, label) in _expiryChoices)
                  _ChoicePill(
                    label: label,
                    active: _expiresDays == days,
                    onTap: () => setState(() => _expiresDays = days),
                  ),
              ],
            ),
            const SizedBox(height: 18),

            // ── Max downloads ───────────────────────────────────────────────
            Text('Max downloads', style: AppText.title()),
            const SizedBox(height: 8),
            TextField(
              controller: _maxDownloadsCtl,
              keyboardType: TextInputType.number,
              style: AppText.body(),
              cursorColor: AppColors.primary,
              decoration: InputDecoration(
                hintText: 'Optional — no limit',
                hintStyle: AppText.body(color: AppColors.textTertiary),
                filled: true,
                fillColor: AppColors.canvas,
                contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(AppRadii.listRow),
                  borderSide: const BorderSide(color: AppColors.borderSubtle),
                ),
                focusedBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(AppRadii.listRow),
                  borderSide: const BorderSide(color: AppColors.primary),
                ),
              ),
            ),
            const SizedBox(height: 22),
            SizedBox(
              width: double.infinity,
              child: GradientButton(
                label: 'Create link',
                icon: Icons.link_rounded,
                onPressed: _create,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ChoicePill extends StatelessWidget {
  final String label;
  final bool active;
  final VoidCallback onTap;
  const _ChoicePill({required this.label, required this.active, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadii.chip),
        onTap: onTap,
        child: AnimatedContainer(
          duration: AppDur.micro,
          curve: Curves.easeOut,
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
          decoration: BoxDecoration(
            color: active ? AppColors.primary : AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadii.chip),
            border: Border.all(color: active ? AppColors.primary : AppColors.borderSubtle, width: 1),
            boxShadow: active ? null : const [cardShadow],
          ),
          child: Text(
            label,
            style: AppText.caption(
              color: active ? AppColors.textOnAccent : AppColors.textSecondary,
            ).copyWith(fontWeight: FontWeight.w700),
          ),
        ),
      ),
    );
  }
}

/// Resolves the iPad share-sheet anchor rect from a widget [context].
Rect? shareOriginFrom(BuildContext context) {
  final box = context.findRenderObject() as RenderBox?;
  if (box == null || !box.hasSize) return null;
  return box.localToGlobal(Offset.zero) & box.size;
}
