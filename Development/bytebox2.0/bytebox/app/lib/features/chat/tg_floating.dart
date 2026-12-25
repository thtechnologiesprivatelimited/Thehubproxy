import 'package:flutter/material.dart';

import '../../theme/brightness.dart';
import 'tg_theme.dart';

/// Chrome that floats over the wallpaper instead of boxing it in.
///
/// A full-width opaque bar top and bottom clips the wallpaper at two hard
/// lines, so a background the user deliberately chose is only ever visible in
/// the middle band of the screen. These pieces are cards with margins: the
/// wallpaper runs edge to edge behind them and shows through the gaps between
/// them, which is the whole point of letting someone pick one.
///
/// The cards are opaque rather than translucent. Content is padded to start
/// below the header, so nothing scrolls underneath — a translucent card would
/// only smear whatever passed behind it, and a blur to fix that costs a
/// full-screen filter on every frame of every scroll.
class TgFloat {
  const TgFloat._();

  /// Height of a floating card, and of the header's own gaps around it.
  static const double bar = 48;
  static const double topGap = 6;
  static const double bottomGap = 6;

  /// What a floating header occupies, excluding the status bar. This is the
  /// value a header returns from `preferredSize`; Scaffold adds the status bar
  /// on top of it.
  static const double headerHeight = topGap + bar + bottomGap;

  /// Side margin, and the gap between adjacent cards.
  static const double side = 8;
  static const double gap = 7;

  static const double radius = 24;

  /// Where body content has to start so the floating header does not cover it.
  static double headerInset(BuildContext context) => MediaQuery.of(context).padding.top + headerHeight;

  /// Floating cards are near-white, and take a trace of the wallpaper.
  ///
  /// Three colours were tried here. `Tg.barBg` (#F7F7F7) is a grey-tinted
  /// off-white meant to sit flush against page content, where the tint reads
  /// as a soft edge; floating on a wallpaper it has nothing to sit against and
  /// just reads as grubby. Flat #FFFFFF fixed that but went the other way —
  /// a card that shares no colour at all with what it floats on looks pasted
  /// onto the screen rather than resting on it.
  ///
  /// So: white at 94%, which lets roughly a sixteenth of the wallpaper through
  /// and ties the card to it. The alpha stays high deliberately — the pattern
  /// behind must not become legible through the card, and at this value a
  /// pattern stroke moves the fill by about a percent.
  ///
  /// Nothing scrolls behind these cards (content is padded below the header),
  /// so the translucency only ever picks up the wallpaper — never smeared text.
  static Color get cardBg =>
      (AppBrightness.dark ? const Color(0xFF1E2A38) : const Color(0xFFFFFFFF)).withValues(alpha: 0.94);

  static List<BoxShadow> get shadow => [
        BoxShadow(
          color: Colors.black.withValues(alpha: AppBrightness.dark ? 0.34 : 0.10),
          blurRadius: 10,
          offset: const Offset(0, 2),
        ),
      ];

  static BoxDecoration decoration({double? r}) => BoxDecoration(
        color: cardBg,
        borderRadius: BorderRadius.circular(r ?? radius),
        boxShadow: shadow,
      );
}

/// A circular floating button — the back arrow, and anything else that stands
/// alone rather than living inside a card with siblings.
class TgChipButton extends StatelessWidget {
  final IconData icon;
  final VoidCallback? onTap;
  final String? tooltip;
  final Color? color;
  const TgChipButton({super.key, required this.icon, this.onTap, this.tooltip, this.color});

  @override
  Widget build(BuildContext context) {
    final button = Material(
      color: TgFloat.cardBg,
      shape: const CircleBorder(),
      child: InkWell(
        customBorder: const CircleBorder(),
        onTap: onTap,
        child: SizedBox(
          width: TgFloat.bar,
          height: TgFloat.bar,
          child: Icon(icon, color: color ?? Tg.title, size: 22),
        ),
      ),
    );
    final shadowed = DecoratedBox(
      decoration: BoxDecoration(shape: BoxShape.circle, boxShadow: TgFloat.shadow),
      child: button,
    );
    return tooltip == null ? shadowed : Tooltip(message: tooltip!, child: shadowed);
  }
}

/// The floating header: a back chip, a card carrying the identity, and a card
/// holding the trailing actions.
///
/// [actions] share one card rather than getting a circle each — three or four
/// separate circles in a row read as clutter, and the reference keeps the
/// right-hand side to a single shape.
class TgFloatingHeader extends StatelessWidget implements PreferredSizeWidget {
  final Widget avatar;
  final String title;
  final String subtitle;

  /// Tints the subtitle — "online", "typing…", anything live.
  final bool subtitleHighlight;
  final VoidCallback? onTitleTap;
  final VoidCallback? onBack;

  /// Rendered inside the trailing card, in order. Empty means no card at all.
  final List<Widget> actions;

  const TgFloatingHeader({
    super.key,
    required this.avatar,
    required this.title,
    this.subtitle = '',
    this.subtitleHighlight = false,
    this.onTitleTap,
    this.onBack,
    this.actions = const [],
  });

  @override
  Size get preferredSize => const Size.fromHeight(TgFloat.headerHeight);

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(
        TgFloat.side,
        MediaQuery.of(context).padding.top + TgFloat.topGap,
        TgFloat.side,
        TgFloat.bottomGap,
      ),
      child: Row(
        children: [
          TgChipButton(
            icon: Icons.arrow_back_rounded,
            tooltip: 'Back',
            onTap: onBack ?? () => Navigator.of(context).maybePop(),
          ),
          const SizedBox(width: TgFloat.gap),
          Expanded(
            child: DecoratedBox(
              decoration: BoxDecoration(borderRadius: BorderRadius.circular(TgFloat.radius), boxShadow: TgFloat.shadow),
              child: Material(
                color: TgFloat.cardBg,
                borderRadius: BorderRadius.circular(TgFloat.radius),
                child: InkWell(
                  borderRadius: BorderRadius.circular(TgFloat.radius),
                  onTap: onTitleTap,
                  child: SizedBox(
                    height: TgFloat.bar,
                    child: Row(
                      children: [
                        const SizedBox(width: 5),
                        avatar,
                        const SizedBox(width: 9),
                        Expanded(
                          child: Column(
                            mainAxisAlignment: MainAxisAlignment.center,
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                title,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: tgText(16.5, color: Tg.title, weight: FontWeight.w600, height: 1.15, letterSpacing: 0),
                              ),
                              if (subtitle.isNotEmpty) ...[
                                const SizedBox(height: 1),
                                Text(
                                  subtitle,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: tgText(12.5,
                                      color: subtitleHighlight ? Tg.subtitleOnline : Tg.subtitle,
                                      height: 1.15,
                                      letterSpacing: 0),
                                ),
                              ],
                            ],
                          ),
                        ),
                        const SizedBox(width: 12),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
          if (actions.isNotEmpty) ...[
            const SizedBox(width: TgFloat.gap),
            DecoratedBox(
              decoration: BoxDecoration(borderRadius: BorderRadius.circular(TgFloat.radius), boxShadow: TgFloat.shadow),
              child: Material(
                color: TgFloat.cardBg,
                borderRadius: BorderRadius.circular(TgFloat.radius),
                child: SizedBox(
                  height: TgFloat.bar,
                  child: Row(mainAxisSize: MainAxisSize.min, children: actions),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// One icon inside a [TgFloatingHeader]'s trailing card.
class TgHeaderAction extends StatelessWidget {
  final IconData icon;
  final VoidCallback? onTap;
  final String? tooltip;
  const TgHeaderAction({super.key, required this.icon, this.onTap, this.tooltip});

  @override
  Widget build(BuildContext context) {
    final w = InkResponse(
      onTap: onTap,
      radius: 22,
      child: SizedBox(width: 42, height: TgFloat.bar, child: Icon(icon, color: Tg.title, size: 22)),
    );
    return tooltip == null ? w : Tooltip(message: tooltip!, child: w);
  }
}

/// The floating composer: a pill carrying everything that feeds the text
/// field, plus one detached accent button for the primary action.
///
/// The accent button sits outside the pill and stays filled whatever it does
/// (send, record, camera) so the primary action never changes visual weight — only
/// its icon changes.
class TgComposerShell extends StatelessWidget {
  /// Inside the pill, before the field.
  final List<Widget> leading;
  final Widget field;

  /// Inside the pill, after the field.
  final List<Widget> trailing;

  /// The detached circle. Null renders the pill alone, full width.
  final Widget? action;

  const TgComposerShell({
    super.key,
    this.leading = const [],
    required this.field,
    this.trailing = const [],
    this.action,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(
        TgFloat.side,
        4,
        TgFloat.side,
        MediaQuery.of(context).viewPadding.bottom + 8,
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Expanded(
            child: Container(
              constraints: const BoxConstraints(minHeight: TgFloat.bar),
              decoration: TgFloat.decoration(),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  ...leading,
                  Expanded(child: field),
                  ...trailing,
                ],
              ),
            ),
          ),
          if (action != null) ...[
            const SizedBox(width: TgFloat.gap),
            action!,
          ],
        ],
      ),
    );
  }
}

/// The detached accent circle at the end of a [TgComposerShell].
class TgComposerAction extends StatelessWidget {
  final IconData icon;
  final VoidCallback? onTap;
  final bool busy;
  final String? tooltip;
  final Color? color;
  const TgComposerAction({super.key, required this.icon, this.onTap, this.busy = false, this.tooltip, this.color});

  @override
  Widget build(BuildContext context) {
    final w = GestureDetector(
      onTap: busy ? null : onTap,
      child: Container(
        width: TgFloat.bar,
        height: TgFloat.bar,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: color ?? Tg.accent,
          boxShadow: TgFloat.shadow,
        ),
        child: busy
            ? const Padding(padding: EdgeInsets.all(14), child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
            : Icon(icon, color: Colors.white, size: 22),
      ),
    );
    return tooltip == null ? w : Tooltip(message: tooltip!, child: w);
  }
}
