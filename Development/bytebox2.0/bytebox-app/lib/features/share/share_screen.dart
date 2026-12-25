import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/buttons.dart';
import '../../widgets/file_tiles.dart';
import '../../widgets/glass.dart';

/// The in-app landing for a shared link (the web funnel's "Open in ByteBox"
/// deep link arrives here). Previews the shared file and saves it to the
/// viewer's account — the save-to-ByteBox growth loop.
class ShareScreen extends ConsumerStatefulWidget {
  final String token;
  const ShareScreen({super.key, required this.token});

  @override
  ConsumerState<ShareScreen> createState() => _ShareScreenState();
}

class _ShareScreenState extends ConsumerState<ShareScreen> {
  late final Future<ShareView> _future = ref.read(apiClientProvider).getShare(widget.token);
  bool _saving = false;
  bool _saved = false;

  Future<void> _save() async {
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _saving = true);
    try {
      await ref.read(apiClientProvider).saveShare(widget.token);
      if (!mounted) return;
      setState(() {
        _saving = false;
        _saved = true;
      });
      messenger.showSnackBar(const SnackBar(content: Text('Saved to your ByteBox')));
    } catch (_) {
      if (!mounted) return;
      setState(() => _saving = false);
      messenger.showSnackBar(const SnackBar(content: Text('Sign in to save this file')));
    }
  }

  @override
  Widget build(BuildContext context) {
    return AuroraScaffold(
      appBar: AppBar(leading: const BackButton()),
      body: FutureBuilder<ShareView>(
        future: _future,
        builder: (context, snap) {
          if (snap.connectionState == ConnectionState.waiting) {
            return const Center(child: CircularProgressIndicator(color: AppColors.accentCyan));
          }
          if (snap.hasError || !snap.hasData) {
            return Center(
              child: Padding(
                padding: const EdgeInsets.all(32),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.link_off_rounded, size: 40, color: AppColors.textTertiary),
                    const SizedBox(height: 14),
                    Text('Link unavailable', style: AppText.title()),
                    const SizedBox(height: 4),
                    Text('This link is invalid or was removed.', textAlign: TextAlign.center, style: AppText.body(color: AppColors.textSecondary)),
                  ],
                ),
              ),
            );
          }
          final share = snap.data!;
          return Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(20),
              child: GlassCard(
                glowColor: AppColors.accentViolet,
                padding: const EdgeInsets.all(18),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      height: 180,
                      decoration: BoxDecoration(color: AppColors.videoBlack, borderRadius: BorderRadius.circular(AppRadii.listRow)),
                      child: Center(
                        child: Container(
                          width: 60,
                          height: 60,
                          decoration: BoxDecoration(shape: BoxShape.circle, color: Colors.white.withValues(alpha: 0.12)),
                          child: Icon(iconForKind(share.file.kind), color: Colors.white, size: 30),
                        ),
                      ),
                    ),
                    const SizedBox(height: 16),
                    Text(share.file.name, textAlign: TextAlign.center, style: AppText.title()),
                    const SizedBox(height: 4),
                    Text.rich(
                      TextSpan(children: [
                        TextSpan(text: formatBytes(share.file.sizeBytes), style: AppText.caption().copyWith(fontFeatures: AppText.number(12).fontFeatures)),
                        TextSpan(text: ' · shared by ${share.ownerName}', style: AppText.caption()),
                      ]),
                    ),
                    const SizedBox(height: 18),
                    GradientButton(
                      label: _saved ? 'Saved to your ByteBox' : 'Save to my ByteBox',
                      icon: _saved ? Icons.check_rounded : Icons.cloud_done_rounded,
                      loading: _saving,
                      onPressed: _saved ? null : _save,
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}
