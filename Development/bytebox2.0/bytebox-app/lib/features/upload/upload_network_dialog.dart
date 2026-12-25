import 'package:flutter/material.dart';

import '../../core/models.dart' show formatBytes;
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import 'upload_prefs.dart';

/// Asks which network to upload on before an upload starts. Shows the estimated
/// upload size and warns when a large batch would go over mobile data. Returns
/// the chosen [UploadPrefs] (network + whether to remember it), or null if the
/// user backs out without choosing.
Future<UploadPrefs?> showUploadNetworkDialog(
  BuildContext context, {
  required int estimatedBytes,
  required NetClass current,
  required UploadPrefs initial,
}) {
  return showDialog<UploadPrefs>(
    context: context,
    builder: (_) => _UploadNetworkDialog(
      estimatedBytes: estimatedBytes,
      current: current,
      initial: initial,
    ),
  );
}

class _UploadNetworkDialog extends StatefulWidget {
  final int estimatedBytes;
  final NetClass current;
  final UploadPrefs initial;
  const _UploadNetworkDialog({
    required this.estimatedBytes,
    required this.current,
    required this.initial,
  });

  @override
  State<_UploadNetworkDialog> createState() => _UploadNetworkDialogState();
}

class _UploadNetworkDialogState extends State<_UploadNetworkDialog> {
  late UploadNetwork _network = widget.initial.network;
  late bool _remember = widget.initial.remember;

  /// True when this choice would push a large batch over mobile data.
  bool get _warnMobile =>
      widget.estimatedBytes >= kLargeUploadBytes &&
      (_network == UploadNetwork.mobileOnly ||
          (_network == UploadNetwork.auto && widget.current == NetClass.mobile));

  @override
  Widget build(BuildContext context) {
    final size = widget.estimatedBytes > 0 ? formatBytes(widget.estimatedBytes) : null;

    return Dialog(
      backgroundColor: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
      insetPadding: const EdgeInsets.symmetric(horizontal: 28, vertical: 24),
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.8),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 20, 20, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('Upload over which network?', style: AppText.h2()),
              const SizedBox(height: 6),
              Text(
                size != null
                    ? 'About $size to upload. Choose how it should be sent.'
                    : 'Choose how your files should be uploaded.',
                style: AppText.caption(color: AppColors.textSecondary),
              ),
              const SizedBox(height: 16),
              for (final option in UploadNetwork.values) ...[
                _NetworkOption(
                  option: option,
                  selected: _network == option,
                  onTap: () => setState(() => _network = option),
                ),
                const SizedBox(height: 8),
              ],
              if (_warnMobile) ...[
                const SizedBox(height: 4),
                _MobileWarning(size: size),
                const SizedBox(height: 8),
              ],
              const SizedBox(height: 4),
              InkWell(
                borderRadius: BorderRadius.circular(AppRadii.chip),
                onTap: () => setState(() => _remember = !_remember),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Row(
                    children: [
                      SizedBox(
                        width: 24,
                        height: 24,
                        child: Checkbox(
                          value: _remember,
                          onChanged: (v) => setState(() => _remember = v ?? false),
                          activeColor: AppColors.primary,
                          materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Text('Remember my choice', style: AppText.body()),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 8),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(
                    onPressed: () => Navigator.pop(context),
                    child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary)),
                  ),
                  const SizedBox(width: 4),
                  TextButton(
                    onPressed: () => Navigator.pop(
                      context,
                      UploadPrefs(network: _network, remember: _remember),
                    ),
                    child: Text(
                      'Upload',
                      style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _NetworkOption extends StatelessWidget {
  final UploadNetwork option;
  final bool selected;
  final VoidCallback onTap;
  const _NetworkOption({required this.option, required this.selected, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(AppRadii.listRow),
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: BoxDecoration(
          color: selected ? AppColors.primary.withValues(alpha: 0.06) : AppColors.canvas,
          borderRadius: BorderRadius.circular(AppRadii.listRow),
          border: Border.all(
            color: selected ? AppColors.primary : AppColors.borderSubtle,
            width: selected ? 1.5 : 1,
          ),
        ),
        child: Row(
          children: [
            Icon(option.icon, size: 22, color: selected ? AppColors.primary : AppColors.textSecondary),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(option.label, style: AppText.title()),
                  const SizedBox(height: 2),
                  Text(option.description, style: AppText.caption(color: AppColors.textSecondary)),
                ],
              ),
            ),
            const SizedBox(width: 8),
            Icon(
              selected ? Icons.radio_button_checked_rounded : Icons.radio_button_unchecked_rounded,
              size: 20,
              color: selected ? AppColors.primary : AppColors.textTertiary,
            ),
          ],
        ),
      ),
    );
  }
}

class _MobileWarning extends StatelessWidget {
  final String? size;
  const _MobileWarning({this.size});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: AppColors.warning.withValues(alpha: 0.10),
        borderRadius: BorderRadius.circular(AppRadii.listRow),
        border: Border.all(color: AppColors.warning.withValues(alpha: 0.4)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Icon(Icons.warning_amber_rounded, size: 20, color: AppColors.warning),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              size != null
                  ? 'This will use about $size of mobile data.'
                  : 'This will use mobile data.',
              style: AppText.caption(color: AppColors.textPrimary),
            ),
          ),
        ],
      ),
    );
  }
}
