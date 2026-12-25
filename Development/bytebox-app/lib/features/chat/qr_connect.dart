import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:qr_flutter/qr_flutter.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import 'add_contact_screen.dart';

/// The QR payload for a user — a shareable profile URL that also carries the id.
String profileQrData(String userId) => 'https://byteboxapp.com/u/$userId';

/// Pulls a user id out of a scanned QR string (a profile URL or a raw uuid both
/// work — any embedded uuid is extracted).
String? userIdFromScan(String raw) {
  final m = RegExp(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}').firstMatch(raw);
  return m?.group(0);
}

/// Shows the signed-in user's QR code so others can scan to connect.
class ProfileQrScreen extends ConsumerWidget {
  const ProfileQrScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(sessionProvider).user;
    return AuroraScaffold(
      appBar: AppBar(
        title: Text('My QR code', style: AppText.title()),
        actions: [
          IconButton(
            icon: const Icon(Icons.qr_code_scanner_rounded, color: AppColors.primary),
            tooltip: 'Scan',
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ScanQrScreen())),
          ),
        ],
      ),
      body: Center(
        child: user == null
            ? const CircularProgressIndicator(color: AppColors.primary)
            : Padding(
                padding: const EdgeInsets.all(24),
                child: GlassCard(
                  padding: const EdgeInsets.fromLTRB(24, 28, 24, 24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Container(
                        padding: const EdgeInsets.all(16),
                        decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16)),
                        child: QrImageView(
                          data: profileQrData(user.id),
                          size: 220,
                          backgroundColor: Colors.white,
                          eyeStyle: const QrEyeStyle(eyeShape: QrEyeShape.square, color: AppColors.textPrimary),
                          dataModuleStyle: const QrDataModuleStyle(dataModuleShape: QrDataModuleShape.square, color: AppColors.textPrimary),
                        ),
                      ),
                      const SizedBox(height: 20),
                      Text(user.displayName.isNotEmpty ? user.displayName : 'ByteBox user', style: AppText.h2()),
                      if (user.username != null && user.username!.isNotEmpty) ...[
                        const SizedBox(height: 2),
                        Text('@${user.username}', style: AppText.body(color: AppColors.textSecondary)),
                      ],
                      const SizedBox(height: 8),
                      Text('Scan this code to connect on ByteBox', style: AppText.caption(color: AppColors.textTertiary), textAlign: TextAlign.center),
                    ],
                  ),
                ),
              ),
      ),
    );
  }
}

/// Scans a ByteBox QR code and resolves it to a user, then offers to connect.
class ScanQrScreen extends ConsumerStatefulWidget {
  const ScanQrScreen({super.key});

  @override
  ConsumerState<ScanQrScreen> createState() => _ScanQrScreenState();
}

class _ScanQrScreenState extends ConsumerState<ScanQrScreen> {
  final _controller = MobileScannerController();
  bool _handled = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _onDetect(BarcodeCapture capture) async {
    if (_handled || capture.barcodes.isEmpty) return;
    final raw = capture.barcodes.first.rawValue;
    if (raw == null) return;
    final id = userIdFromScan(raw);
    if (id == null) return;
    _handled = true;
    await _controller.stop();
    final me = ref.read(sessionProvider).user?.id;
    if (id == me) {
      _toast('That\'s your own code');
      _resume();
      return;
    }
    try {
      final user = await ref.read(apiClientProvider).getUserProfile(id);
      if (!mounted) return;
      await _showResult(user);
    } catch (_) {
      _toast('Could not find that user');
      _resume();
    }
  }

  void _resume() {
    _handled = false;
    _controller.start();
  }

  void _toast(String m) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));
  }

  Future<void> _showResult(PublicUser user) async {
    final acted = await showModalBottomSheet<bool>(
      context: context,
      backgroundColor: Colors.transparent,
      builder: (_) => _ScanResultSheet(user: user),
    );
    if (acted == true) {
      if (mounted) Navigator.of(context).pop();
    } else {
      _resume();
    }
  }

  @override
  Widget build(BuildContext context) {
    return AuroraScaffold(
      appBar: AppBar(title: Text('Scan QR code', style: AppText.title())),
      body: Stack(
        children: [
          MobileScanner(controller: _controller, onDetect: _onDetect),
          // Simple viewfinder framing.
          Center(
            child: Container(
              width: 240,
              height: 240,
              decoration: BoxDecoration(
                border: Border.all(color: Colors.white, width: 3),
                borderRadius: BorderRadius.circular(20),
              ),
            ),
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 40,
            child: Text('Point at a ByteBox QR code', textAlign: TextAlign.center, style: AppText.body(color: Colors.white)),
          ),
        ],
      ),
    );
  }
}

/// The connect sheet shown after a successful scan.
class _ScanResultSheet extends ConsumerStatefulWidget {
  final PublicUser user;
  const _ScanResultSheet({required this.user});

  @override
  ConsumerState<_ScanResultSheet> createState() => _ScanResultSheetState();
}

class _ScanResultSheetState extends ConsumerState<_ScanResultSheet> {
  late final String _relation = widget.user.relation;
  bool _busy = false;

  Future<void> _connect() async {
    setState(() => _busy = true);
    try {
      final status = await ref.read(apiClientProvider).sendContactRequest(widget.user.id);
      ref.invalidate(incomingRequestsProvider);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(status == 'accepted' ? 'Connected' : 'Request sent')));
        Navigator.of(context).pop(true);
      }
    } catch (e) {
      if (mounted) {
        setState(() => _busy = false);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not send request'))));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final u = widget.user;
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewPadding.bottom + 12, left: 12, right: 12),
      child: GlassCard(
        padding: const EdgeInsets.fromLTRB(20, 18, 20, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            CircleAvatar(
              radius: 30,
              backgroundColor: AppColors.primary.withValues(alpha: 0.15),
              child: Text(u.initial, style: AppText.h2(color: AppColors.primary)),
            ),
            const SizedBox(height: 12),
            Text(u.name, style: AppText.h2()),
            if (u.username != null && u.username!.isNotEmpty)
              Text('@${u.username}', style: AppText.body(color: AppColors.textSecondary)),
            const SizedBox(height: 18),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: (_busy || _relation == 'contact' || _relation == 'requested') ? null : _connect,
                style: FilledButton.styleFrom(backgroundColor: AppColors.primary, padding: const EdgeInsets.symmetric(vertical: 14)),
                child: Text(
                  switch (_relation) {
                    'contact' => 'Already connected',
                    'requested' => 'Request sent',
                    'incoming' => 'Accept request',
                    _ => 'Send connection request',
                  },
                  style: AppText.title(color: Colors.white),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
