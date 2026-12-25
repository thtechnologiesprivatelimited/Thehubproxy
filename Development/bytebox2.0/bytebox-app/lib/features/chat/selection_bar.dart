// Contextual app bar shown while messages/posts are multi-selected: a close
// button, the running count, and caller-supplied action buttons (Copy / Forward
// / Delete). Shared by the chat thread and the channel view.
import 'package:flutter/material.dart';

import 'tg_theme.dart';

class SelectionAppBar extends StatelessWidget implements PreferredSizeWidget {
  final int count;
  final VoidCallback onClose;
  final List<Widget> actions;
  const SelectionAppBar({super.key, required this.count, required this.onClose, required this.actions});

  @override
  Size get preferredSize => const Size.fromHeight(kToolbarHeight);

  @override
  Widget build(BuildContext context) {
    return AppBar(
      backgroundColor: Tg.barBg,
      surfaceTintColor: Tg.barBg,
      elevation: 0.5,
      leading: IconButton(
        icon: const Icon(Icons.close_rounded, color: Tg.title),
        tooltip: 'Cancel selection',
        onPressed: onClose,
      ),
      title: Text('$count', style: tgText(19, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
      actions: actions,
    );
  }
}

/// A round icon action for [SelectionAppBar].
Widget selectionAction(IconData icon, String tooltip, VoidCallback onTap, {Color color = Tg.accent}) =>
    IconButton(icon: Icon(icon, color: color), tooltip: tooltip, onPressed: onTap);
