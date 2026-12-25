import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import 'market_providers.dart';
import 'market_widgets.dart';

const _kCoverHeight = 150.0;
const _kAvatarSize = 76.0;

/// Create or edit the user's store.
///
/// Create-early-then-upload (the channel_create.dart pattern): the store row is
/// minted first, then avatar/cover uploads follow as independently non-fatal
/// steps — a flaky photo upload can never eat the store itself.
class StoreEditorScreen extends ConsumerStatefulWidget {
  final MyStore? existing;
  const StoreEditorScreen({super.key, this.existing});

  @override
  ConsumerState<StoreEditorScreen> createState() => _StoreEditorScreenState();
}

class _StoreEditorScreenState extends ConsumerState<StoreEditorScreen> {
  late final TextEditingController _name =
      TextEditingController(text: widget.existing?.store.name ?? '');
  late final TextEditingController _desc =
      TextEditingController(text: widget.existing?.store.description ?? '');
  File? _avatarFile;
  File? _coverFile;
  bool _busy = false;

  bool get _isCreate => widget.existing == null;

  @override
  void dispose() {
    _name.dispose();
    _desc.dispose();
    super.dispose();
  }

  Future<void> _pickCover() async {
    final x = await ImagePicker()
        .pickImage(source: ImageSource.gallery, maxWidth: 1600, imageQuality: 85);
    if (x == null || !mounted) return;
    setState(() => _coverFile = File(x.path));
  }

  Future<void> _pickAvatar() async {
    final x = await ImagePicker()
        .pickImage(source: ImageSource.gallery, maxWidth: 1024, imageQuality: 85);
    if (x == null || !mounted) return;
    setState(() => _avatarFile = File(x.path));
  }

  Future<void> _submit() async {
    if (_busy) return;
    final name = _name.text.trim();
    if (name.length < 2 || name.length > 60) {
      ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Store name must be 2-60 characters.')));
      return;
    }
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);
    final api = ref.read(apiClientProvider);
    final creating = _isCreate;
    setState(() => _busy = true);

    // 1. Mint (or save) the store itself — the only fatal step.
    try {
      if (creating) {
        await api.createStore(name: name, description: _desc.text.trim());
      } else {
        await api.updateStore(name: name, description: _desc.text.trim());
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _busy = false);
      messenger.showSnackBar(SnackBar(
          content: Text(apiErrorMessage(e, fallback: 'Could not save your store.'))));
      return;
    }

    // 2. Photos, each best-effort — retryable later from Edit store.
    var photoFailed = false;
    if (_avatarFile != null) {
      try {
        await api.uploadStoreAvatar(_avatarFile!);
      } catch (_) {
        photoFailed = true;
      }
    }
    if (_coverFile != null) {
      try {
        await api.uploadStoreCover(_coverFile!);
      } catch (_) {
        photoFailed = true;
      }
    }

    if (!mounted) return;
    ref.invalidate(myStoreProvider);
    if (photoFailed) {
      messenger.showSnackBar(const SnackBar(
          content: Text('Photo upload failed — you can retry from Edit store')));
    } else if (creating) {
      messenger.showSnackBar(SnackBar(
        backgroundColor: AppColors.success,
        content: const Text('Your store is live! Share your link to start selling.'),
      ));
    }
    navigator.pop(true);
  }

  @override
  Widget build(BuildContext context) {
    final cards = <Widget>[
      _coverAndAvatar(),
      _FieldCard(
        label: 'Store name',
        child: TextField(
          controller: _name,
          maxLength: 60,
          style: AppText.body(),
          cursorColor: AppColors.primary,
          decoration: InputDecoration(
            isDense: true,
            border: InputBorder.none,
            counterText: '',
            hintText: 'What should buyers call your shop?',
            hintStyle: AppText.body(color: AppColors.textTertiary),
          ),
        ),
      ),
      _FieldCard(
        label: 'What do you sell?',
        child: TextField(
          controller: _desc,
          minLines: 3,
          maxLines: 5,
          maxLength: 500,
          style: AppText.body(),
          cursorColor: AppColors.primary,
          decoration: InputDecoration(
            isDense: true,
            border: InputBorder.none,
            counterText: '',
            hintText: 'Tell buyers what your store is about',
            hintStyle: AppText.body(color: AppColors.textTertiary),
          ),
        ),
      ),
      GradientButton(
        label: _isCreate ? 'Open my store' : 'Save changes',
        icon: Icons.storefront_rounded,
        loading: _busy,
        onPressed: _busy ? null : _submit,
      ),
    ];

    return AuroraScaffold(
      appBar: AppBar(
        title: Text(_isCreate ? 'Create your store' : 'Edit store', style: AppText.title()),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
        children: [
          for (var i = 0; i < cards.length; i++)
            Padding(padding: const EdgeInsets.only(bottom: 16), child: cards[i])
                .animate()
                .fadeIn(duration: AppDur.entrance, delay: (40 * i).ms)
                .slideY(begin: 0.05, curve: Curves.easeOutCubic),
        ],
      ),
    );
  }

  /// Full-width cover with the round shop photo overlapping its bottom-left —
  /// same geometry as StoreCoverHeader, rebuilt inline because both surfaces
  /// need tap-to-pick and a local-file preview layer.
  Widget _coverAndAvatar() {
    final api = ref.read(apiClientProvider);
    final store = widget.existing?.store;
    return SizedBox(
      height: _kCoverHeight + _kAvatarSize / 2,
      child: Stack(
        children: [
          GestureDetector(
            onTap: _busy ? null : _pickCover,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(AppRadii.card),
              child: SizedBox(
                height: _kCoverHeight,
                width: double.infinity,
                child: _coverPreview(api, store),
              ),
            ),
          ),
          Positioned(
            left: 18,
            bottom: 0,
            child: GestureDetector(
              onTap: _busy ? null : _pickAvatar,
              child: Container(
                width: _kAvatarSize,
                height: _kAvatarSize,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: AppColors.surface,
                  border: Border.all(color: AppColors.surface, width: 3.5),
                  boxShadow: [cardShadow],
                ),
                child: ClipOval(child: _avatarPreview(api, store)),
              ),
            ),
          ),
        ],
      ),
    );
  }

  // Preview priority: freshly picked local file > existing server image >
  // branded fallback. A brand-new store still looks dressed.
  Widget _coverPreview(ApiClient api, Store? store) {
    if (_coverFile != null) return Image.file(_coverFile!, fit: BoxFit.cover);
    if (store != null && store.hasCover) {
      return CachedNetworkImage(
        imageUrl: api.storeCoverUrl(store.token),
        fit: BoxFit.cover,
        placeholder: (_, _) => _coverFallback(),
        errorWidget: (_, _, _) => _coverFallback(),
      );
    }
    return _coverFallback();
  }

  Widget _coverFallback() => Container(
        decoration: BoxDecoration(gradient: AppGradients.aurora),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            const Icon(Icons.photo_camera_rounded, color: Colors.white, size: 30),
            const SizedBox(height: 6),
            Text('Add a cover photo',
                style: AppText.caption(color: Colors.white.withValues(alpha: 0.92))),
          ],
        ),
      );

  Widget _avatarPreview(ApiClient api, Store? store) {
    if (_avatarFile != null) return Image.file(_avatarFile!, fit: BoxFit.cover);
    if (store != null && store.hasAvatar) {
      return CachedNetworkImage(
        imageUrl: api.storeAvatarUrl(store.token),
        fit: BoxFit.cover,
        placeholder: (_, _) => _avatarFallback(),
        errorWidget: (_, _, _) => _avatarFallback(),
      );
    }
    return _avatarFallback();
  }

  Widget _avatarFallback() => Container(
        decoration: const BoxDecoration(gradient: kCoinGradient),
        child: const Icon(Icons.photo_camera_rounded, color: Colors.white, size: 26),
      );
}

/// A labelled white card holding one borderless text field.
class _FieldCard extends StatelessWidget {
  final String label;
  final Widget child;
  const _FieldCard({required this.label, required this.child});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label.toUpperCase(), style: AppText.overline()),
          child,
        ],
      ),
    );
  }
}
