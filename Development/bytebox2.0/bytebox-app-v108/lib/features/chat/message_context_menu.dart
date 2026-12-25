// Telegram-style message context menu: a floating reactions pill above a
// rounded action card, over a dimmed scrim, growing from the point you pressed.
//
// This is presentation only — the caller owns every action. `showMessageContextMenu`
// resolves with the chosen action key, `'react:<emoji>'` for a quick reaction,
// `'more'` for the expand-reactions chevron, or null when dismissed (tap-outside,
// Back, or Esc).
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'tg_theme.dart';

/// Quick reactions shown in the pill (matches the Telegram reference set).
const List<String> kQuickReactions = ['👍', '👎', '🔥', '🥰', '👏', '😄'];

const _iconGray = Color(0xFF6D7278);
const _labelInk = Color(0xFF1A1A1C);

/// One row in the action card.
class MsgMenuAction {
  final String key;
  final IconData icon;
  final String label;
  final bool danger;
  const MsgMenuAction(this.key, this.icon, this.label, {this.danger = false});
}

/// Presents the context menu anchored at [anchor] (a global touch position).
/// [mine] biases the card toward the side the message sits on. [reacted] holds
/// emojis the caller has already reacted with, which get a highlighted ring.
Future<String?> showMessageContextMenu(
  BuildContext context, {
  required Offset anchor,
  required bool mine,
  required List<MsgMenuAction> actions,
  List<String> reactions = kQuickReactions,
  Set<String> reacted = const {},
}) {
  HapticFeedback.selectionClick();
  final safe = MediaQuery.of(context).padding;
  return showGeneralDialog<String>(
    context: context,
    barrierDismissible: true,
    barrierLabel: MaterialLocalizations.of(context).modalBarrierDismissLabel,
    barrierColor: Colors.transparent, // we paint (and animate) our own scrim
    transitionDuration: const Duration(milliseconds: 180),
    pageBuilder: (_, _, _) => const SizedBox.shrink(),
    transitionBuilder: (ctx, animation, _, _) => _MenuLayer(
      animation: animation,
      anchor: anchor,
      mine: mine,
      actions: actions,
      reactions: reactions,
      reacted: reacted,
      safe: safe,
    ),
  );
}

class _MenuLayer extends StatelessWidget {
  final Animation<double> animation;
  final Offset anchor;
  final bool mine;
  final List<MsgMenuAction> actions;
  final List<String> reactions;
  final Set<String> reacted;
  final EdgeInsets safe;
  const _MenuLayer({
    required this.animation,
    required this.anchor,
    required this.mine,
    required this.actions,
    required this.reactions,
    required this.reacted,
    required this.safe,
  });

  @override
  Widget build(BuildContext context) {
    final fade = CurvedAnimation(parent: animation, curve: Curves.easeOutCubic, reverseCurve: Curves.easeInCubic);
    final pop = CurvedAnimation(parent: animation, curve: Curves.easeOutBack, reverseCurve: Curves.easeIn);
    return Stack(
      children: [
        // Dimmed scrim — taps anywhere off the menu dismiss it.
        Positioned.fill(
          child: FadeTransition(
            opacity: fade,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => Navigator.of(context).maybePop(),
              child: Semantics(
                button: true,
                label: 'Dismiss menu',
                child: const ColoredBox(color: Color(0x52000000)),
              ),
            ),
          ),
        ),
        // Pill + card floated near the pressed message.
        CustomSingleChildLayout(
          delegate: _AnchorDelegate(anchor: anchor, mine: mine, safe: safe),
          child: FadeTransition(
            opacity: fade,
            child: ScaleTransition(
              scale: Tween<double>(begin: 0.88, end: 1.0).animate(pop),
              alignment: Alignment.center,
              child: Material(
                type: MaterialType.transparency,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start,
                  children: [
                    _ReactionsPill(emojis: reactions, reacted: reacted),
                    const SizedBox(height: 10),
                    _MenuCard(actions: actions),
                  ],
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

/// Positions the [pill + card] block near the touch point, always fully on-screen.
class _AnchorDelegate extends SingleChildLayoutDelegate {
  final Offset anchor;
  final bool mine;
  final EdgeInsets safe;
  _AnchorDelegate({required this.anchor, required this.mine, required this.safe});

  static const _margin = 12.0;

  @override
  BoxConstraints getConstraintsForChild(BoxConstraints c) => BoxConstraints.loose(
        Size(c.maxWidth - _margin * 2, c.maxHeight - safe.top - safe.bottom - _margin * 2),
      );

  @override
  Offset getPositionForChild(Size size, Size child) {
    // Hug the side the message is on, then clamp inside the screen margins.
    final left = (mine ? anchor.dx - child.width + 24 : anchor.dx - 24)
        .clamp(_margin, size.width - _margin - child.width)
        .toDouble();
    // Centre the block on the finger so the pill lands above and the card below.
    final top = (anchor.dy - child.height / 2)
        .clamp(safe.top + _margin, size.height - safe.bottom - _margin - child.height)
        .toDouble();
    return Offset(left, top);
  }

  @override
  bool shouldRelayout(_AnchorDelegate old) => old.anchor != anchor || old.mine != mine || old.safe != safe;
}

class _ReactionsPill extends StatelessWidget {
  final List<String> emojis;
  final Set<String> reacted;
  const _ReactionsPill({required this.emojis, required this.reacted});

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(28),
        boxShadow: const [BoxShadow(color: Color(0x1F000000), blurRadius: 18, offset: Offset(0, 6))],
      ),
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 5),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (final e in emojis)
            Semantics(
              button: true,
              label: 'React $e',
              child: InkResponse(
                onTap: () => Navigator.of(context).pop('react:$e'),
                radius: 26,
                child: Container(
                  width: 44,
                  height: 44,
                  alignment: Alignment.center,
                  decoration: reacted.contains(e) ? const BoxDecoration(color: Color(0x1A007AFF), shape: BoxShape.circle) : null,
                  child: Text(e, style: const TextStyle(fontSize: 27)),
                ),
              ),
            ),
          Semantics(
            button: true,
            label: 'More reactions',
            child: InkResponse(
              onTap: () => Navigator.of(context).pop('more'),
              radius: 24,
              child: Container(
                width: 40,
                height: 40,
                margin: const EdgeInsets.only(left: 2),
                alignment: Alignment.center,
                decoration: const BoxDecoration(color: Color(0xFFEDEFF2), shape: BoxShape.circle),
                child: const Icon(Icons.keyboard_arrow_down_rounded, size: 24, color: _iconGray),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _MenuCard extends StatelessWidget {
  final List<MsgMenuAction> actions;
  const _MenuCard({required this.actions});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 232,
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(14),
        boxShadow: const [BoxShadow(color: Color(0x24000000), blurRadius: 22, offset: Offset(0, 8))],
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [for (final a in actions) _MenuRow(action: a)],
      ),
    );
  }
}

class _MenuRow extends StatelessWidget {
  final MsgMenuAction action;
  const _MenuRow({required this.action});

  @override
  Widget build(BuildContext context) {
    final ink = action.danger ? Tg.destructive : _labelInk;
    final iconColor = action.danger ? Tg.destructive : _iconGray;
    return Semantics(
      button: true,
      label: action.label,
      child: InkWell(
        onTap: () => Navigator.of(context).pop(action.key),
        child: Container(
          height: 52,
          padding: const EdgeInsets.symmetric(horizontal: 18),
          child: Row(
            children: [
              Icon(action.icon, size: 23, color: iconColor),
              const SizedBox(width: 16),
              Text(action.label, style: tgText(16.5, color: ink, letterSpacing: -0.2)),
            ],
          ),
        ),
      ),
    );
  }
}
