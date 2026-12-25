import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import 'market_item_picker.dart';
import 'market_providers.dart';
import 'market_widgets.dart';

const _kMaxPriceCoins = 1000000;

/// List a new item for sale, or edit an existing listing. The content itself
/// is fixed after creation (no server support for swapping it) — edit mode only
/// touches title, description, price and visibility.
class ItemEditorScreen extends ConsumerStatefulWidget {
  final StoreItemView? existing;
  const ItemEditorScreen({super.key, this.existing});

  @override
  ConsumerState<ItemEditorScreen> createState() => _ItemEditorScreenState();
}

class _ItemEditorScreenState extends ConsumerState<ItemEditorScreen> {
  late final TextEditingController _title =
      TextEditingController(text: widget.existing?.title ?? '');
  late final TextEditingController _desc =
      TextEditingController(text: widget.existing?.description ?? '');
  late final TextEditingController _price = TextEditingController(
      text: widget.existing == null ? '' : widget.existing!.priceCoins.toString());
  MarketPick? _pick;
  late bool _active = widget.existing?.active ?? true;
  bool _busy = false;

  bool get _isEdit => widget.existing != null;

  @override
  void initState() {
    super.initState();
    // Live earnings helper below the price field.
    _price.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _title.dispose();
    _desc.dispose();
    _price.dispose();
    super.dispose();
  }

  Future<void> _choose() async {
    final pick = await pickMarketItem(context, ref);
    if (pick == null || !mounted) return;
    setState(() {
      _pick = pick;
      if (_title.text.trim().isEmpty) {
        final dot = pick.name.lastIndexOf('.');
        _title.text = (dot > 0 ? pick.name.substring(0, dot) : pick.name).trim();
      }
    });
  }

  Future<void> _submit() async {
    if (_busy) return;
    final title = _title.text.trim();
    final price = int.tryParse(_price.text.trim());
    String? problem;
    if (!_isEdit && _pick == null) {
      problem = 'Choose a file or folder to sell first.';
    } else if (title.isEmpty || title.length > 120) {
      problem = 'Give your item a title (up to 120 characters).';
    } else if (price == null || price < 1 || price > _kMaxPriceCoins) {
      problem = 'Price must be between 1 and 1,000,000 coins.';
    }
    if (problem != null) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(problem)));
      return;
    }

    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);
    final api = ref.read(apiClientProvider);
    setState(() => _busy = true);
    try {
      final existing = widget.existing;
      if (existing == null) {
        await api.createStoreItem(
          fileId: _pick!.fileId,
          folderId: _pick!.folderId,
          title: title,
          description: _desc.text.trim(),
          priceCoins: price!,
        );
      } else {
        await api.updateStoreItem(
          existing.id,
          title: title,
          description: _desc.text.trim(),
          priceCoins: price!,
          active: _active,
        );
      }
      if (!mounted) return;
      ref.invalidate(myStoreProvider);
      navigator.pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _busy = false);
      messenger.showSnackBar(SnackBar(
          content: Text(apiErrorMessage(e, fallback: 'Could not save the listing.'))));
    }
  }

  Future<void> _delete() async {
    final existing = widget.existing;
    if (existing == null || _busy) return;
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);
    final api = ref.read(apiClientProvider);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
        title: Text('Remove from store?', style: AppText.title()),
        content: Text('Buyers who already purchased keep their copies.',
            style: AppText.body(color: AppColors.textSecondary)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary)),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text('Remove',
                style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700)),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _busy = true);
    try {
      await api.deleteStoreItem(existing.id);
      if (!mounted) return;
      ref.invalidate(myStoreProvider);
      navigator.pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _busy = false);
      messenger.showSnackBar(SnackBar(
          content: Text(apiErrorMessage(e, fallback: 'Could not remove the item.'))));
    }
  }

  @override
  Widget build(BuildContext context) {
    final cards = <Widget>[
      if (_isEdit) ...[
        _fixedContentCard(widget.existing!),
        GlassCard(
          padding: EdgeInsets.zero,
          child: SwitchListTile(
            value: _active,
            onChanged: _busy ? null : (v) => setState(() => _active = v),
            activeThumbColor: AppColors.primary,
            contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
            title: Text('Active', style: AppText.title()),
            subtitle: Text('Visible in your store', style: AppText.caption()),
          ),
        ),
      ] else
        _pick == null ? _emptyContentCard() : _pickedContentCard(_pick!),
      _FieldCard(
        label: 'Title',
        child: TextField(
          controller: _title,
          maxLength: 120,
          style: AppText.body(),
          cursorColor: AppColors.primary,
          decoration: InputDecoration(
            isDense: true,
            border: InputBorder.none,
            counterText: '',
            hintText: 'What are you selling?',
            hintStyle: AppText.body(color: AppColors.textTertiary),
          ),
        ),
      ),
      _FieldCard(
        label: 'Description',
        child: TextField(
          controller: _desc,
          minLines: 3,
          maxLines: 6,
          maxLength: 2000,
          style: AppText.body(),
          cursorColor: AppColors.primary,
          decoration: InputDecoration(
            isDense: true,
            border: InputBorder.none,
            counterText: '',
            hintText: 'Tell buyers what they get',
            hintStyle: AppText.body(color: AppColors.textTertiary),
          ),
        ),
      ),
      Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _FieldCard(
            label: 'Price in ByteCoins',
            child: Row(
              children: [
                const CoinIcon(size: 20),
                const SizedBox(width: 10),
                Expanded(
                  child: TextField(
                    controller: _price,
                    keyboardType: TextInputType.number,
                    inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                    style: AppText.number(18, weight: FontWeight.w700),
                    cursorColor: AppColors.primary,
                    decoration: InputDecoration(
                      isDense: true,
                      border: InputBorder.none,
                      hintText: '0',
                      hintStyle: AppText.number(18,
                          weight: FontWeight.w700, color: AppColors.textTertiary),
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 10),
          _earningsHelper(),
        ],
      ),
      GradientButton(
        label: _isEdit ? 'Save changes' : 'List item',
        icon: Icons.sell_rounded,
        loading: _busy,
        onPressed: _busy ? null : _submit,
      ),
    ];

    return AuroraScaffold(
      appBar: AppBar(
        title: Text(_isEdit ? 'Edit listing' : 'List an item', style: AppText.title()),
        actions: [
          if (_isEdit)
            IconButton(
              onPressed: _busy ? null : _delete,
              icon: Icon(Icons.delete_outline_rounded, color: AppColors.danger),
            ),
        ],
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

  /// Create mode, nothing picked yet: the tap-to-choose invitation.
  Widget _emptyContentCard() {
    return GlassCard(
      onTap: _busy ? null : _choose,
      padding: const EdgeInsets.all(18),
      child: Row(
        children: [
          const AuroraIconTile(icon: Icons.add_rounded, size: 46, iconSize: 24),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Choose a file or folder to sell', style: AppText.title()),
                const SizedBox(height: 3),
                Text('Buyers get their own copy, delivered instantly.',
                    style: AppText.caption()),
              ],
            ),
          ),
          Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
        ],
      ),
    );
  }

  /// Create mode, content picked: what will be sold + a Change affordance.
  Widget _pickedContentCard(MarketPick pick) {
    return GlassCard(
      padding: const EdgeInsets.all(14),
      child: Row(
        children: [
          AuroraIconTile(icon: marketItemIcon(pick.kind), size: 46, iconSize: 22),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  pick.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.body().copyWith(fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 2),
                Text(
                  pick.folderId != null ? 'Folder' : formatBytes(pick.sizeBytes),
                  style: AppText.tabular(AppText.caption(color: AppColors.textTertiary)),
                ),
              ],
            ),
          ),
          TextButton(
            onPressed: _busy ? null : _choose,
            child: Text('Change',
                style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
          ),
        ],
      ),
    );
  }

  /// Edit mode: the content is fixed — show it, no picker.
  Widget _fixedContentCard(StoreItemView item) {
    return GlassCard(
      padding: const EdgeInsets.all(14),
      child: Row(
        children: [
          AuroraIconTile(icon: marketItemIcon(item.kind), size: 46, iconSize: 22),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  item.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.body().copyWith(fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 2),
                Text(
                  item.isFolder ? 'Folder' : formatBytes(item.sizeBytes),
                  style: AppText.tabular(AppText.caption(color: AppColors.textTertiary)),
                ),
              ],
            ),
          ),
          Icon(Icons.lock_rounded, size: 16, color: AppColors.textTertiary),
        ],
      ),
    );
  }

  /// Live math under the price field: what buyers pay vs the 70% the seller
  /// keeps, recomputed on every keystroke.
  Widget _earningsHelper() {
    final p = int.tryParse(_price.text.trim()) ?? 0;
    final earn = p * 70 ~/ 100;
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.bannerTint,
        borderRadius: BorderRadius.circular(AppRadii.card),
      ),
      child: Text.rich(
        TextSpan(
          style: AppText.caption(color: AppColors.textSecondary),
          children: [
            const TextSpan(text: 'Buyers pay '),
            TextSpan(text: '$p', style: AppText.number(13, weight: FontWeight.w700)),
            const TextSpan(text: ' coins (≈ '),
            TextSpan(
                text: coinsToInr(p),
                style: AppText.number(13, weight: FontWeight.w700)),
            const TextSpan(text: ') · '),
            TextSpan(
                text: 'You earn ',
                style: AppText.caption(color: AppColors.success)),
            TextSpan(
                text: '$earn',
                style: AppText.number(13, weight: FontWeight.w700, color: AppColors.success)),
            TextSpan(
                text: ' coins (70%)',
                style: AppText.caption(color: AppColors.success)),
          ],
        ),
      ),
    );
  }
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
