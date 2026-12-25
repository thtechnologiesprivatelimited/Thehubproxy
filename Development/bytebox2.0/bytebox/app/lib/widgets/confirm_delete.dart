import 'package:flutter/material.dart';

import '../theme/tokens.dart';
import '../theme/typography.dart';

/// The confirmation card shown before anything is deleted.
///
/// One dialog for every delete in the app, for two reasons. The obvious one is
/// that four hand-rolled AlertDialogs drift. The less obvious one is that a
/// destructive confirmation is exactly where inconsistency is dangerous: if the
/// destructive button sits on the left in one place and the right in another,
/// muscle memory deletes something the user meant to keep.
///
/// Colours come from the tokens rather than being hard-coded white, so the card
/// is legible in night mode instead of a white sheet in a dark room.
///
/// [warning] is for consequences the user cannot undo. It renders as a tinted
/// strip rather than another paragraph, because a sentence in the same colour
/// as the rest reads as prose and gets skipped.
Future<bool> confirmDelete(
  BuildContext context, {
  required String title,
  required String message,
  String confirmLabel = 'Delete',
  String? warning,
}) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      backgroundColor: AppColors.surface,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
      titlePadding: const EdgeInsets.fromLTRB(22, 22, 22, 0),
      contentPadding: const EdgeInsets.fromLTRB(22, 12, 22, 8),
      title: Row(children: [
        Container(
          width: 38,
          height: 38,
          decoration: BoxDecoration(
            color: AppColors.danger.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(11),
          ),
          child: Icon(Icons.delete_outline_rounded, color: AppColors.danger, size: 21),
        ),
        const SizedBox(width: 12),
        Expanded(child: Text(title, style: AppText.title())),
      ]),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(message, style: AppText.body(color: AppColors.textSecondary)),
        if (warning != null) ...[
          const SizedBox(height: 14),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: AppColors.danger.withValues(alpha: 0.10),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Icon(Icons.warning_amber_rounded, color: AppColors.danger, size: 18),
              const SizedBox(width: 9),
              Expanded(
                child: Text(warning,
                    style: AppText.caption(color: AppColors.danger).copyWith(fontWeight: FontWeight.w600, height: 1.35)),
              ),
            ]),
          ),
        ],
      ]),
      actionsPadding: const EdgeInsets.fromLTRB(14, 4, 14, 12),
      actions: [
        // Cancel first and unstyled; the destructive action is last and is the
        // only coloured control, so the safe choice is never the loud one.
        TextButton(
          onPressed: () => Navigator.pop(ctx, false),
          child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary)),
        ),
        TextButton(
          onPressed: () => Navigator.pop(ctx, true),
          child: Text(confirmLabel,
              style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700)),
        ),
      ],
    ),
  );
  // Dismissing by tapping outside means "no". Returning a plain bool keeps
  // every caller from having to remember that null is not a yes.
  return ok == true;
}
