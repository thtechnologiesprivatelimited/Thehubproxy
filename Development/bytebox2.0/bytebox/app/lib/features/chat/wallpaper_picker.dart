import 'dart:io';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import 'channel_create.dart' show TgGroup, TgCellDivider;
import 'chat_patterns.dart';
import 'chat_wallpaper.dart';
import 'tg_theme.dart';

/// The wallpaper picker, shared by Appearance (global) and the per-chat screen.
///
/// Extracted rather than duplicated because the two differ only in where the
/// result is stored: the same fills, the same patterns and the same photo flow
/// have to behave identically, and two copies would drift the first time one of
/// them gained an option.
class WallpaperPickerBody extends StatefulWidget {
  final ChatWallpaper paper;
  final ValueChanged<ChatWallpaper> onChanged;

  /// Shown above the swatches. The per-chat screen uses it to say which chat is
  /// being changed, which is the one thing that screen must not leave ambiguous.
  final Widget? header;
  const WallpaperPickerBody({super.key, required this.paper, required this.onChanged, this.header});

  @override
  State<WallpaperPickerBody> createState() => _WallpaperPickerBodyState();
}

class _WallpaperPickerBodyState extends State<WallpaperPickerBody> {
  bool _picking = false;

  Future<void> _pickImage() async {
    if (_picking) return;
    setState(() => _picking = true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final picked = await ImagePicker().pickImage(
        source: ImageSource.gallery,
        maxWidth: 1440,
        imageQuality: 85,
      );
      if (picked == null) return;
      final stored = await importWallpaperImage(picked.path);
      if (stored == null) {
        messenger.showSnackBar(const SnackBar(content: Text('Could not use that photo')));
        return;
      }
      widget.onChanged(widget.paper.copyWith(imagePath: stored, pattern: ChatPattern.none));
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final paper = widget.paper;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (widget.header != null) widget.header!,
      // A live preview with real bubbles: the only thing that matters about a
      // chat background is whether messages stay readable on top of it.
      Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(14),
          child: SizedBox(
            height: 168,
            child: _PreviewFill(
              paper: paper,
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  _bubble('How does this one look?', mine: false),
                  const SizedBox(height: 8),
                  Align(alignment: Alignment.centerRight, child: _bubble('Send a message to see it move', mine: true)),
                ]),
              ),
            ),
          ),
        ),
      ),
      const SizedBox(height: 14),
      SizedBox(
        height: 96,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          itemCount: WallpaperPresets.all.length,
          separatorBuilder: (_, _) => const SizedBox(width: 10),
          itemBuilder: (_, i) {
            final entry = WallpaperPresets.all[i];
            final selected = !paper.isImage &&
                entry.paper.colors.length == paper.colors.length &&
                entry.paper.colors.every(paper.colors.contains);
            return _Tile(
              label: entry.name,
              selected: selected,
              // Picking colours is not a request to undo the pattern choice.
              onTap: () => widget.onChanged(
                entry.paper.copyWith(pattern: paper.pattern, intensity: paper.intensity, clearImage: true),
              ),
              child: WallpaperSwatch(paper: entry.paper, radius: 10),
            );
          },
        ),
      ),
      const SizedBox(height: 16),
      TgGroup(children: [
        ListTile(
          leading: Icon(Icons.image_outlined, color: Tg.accent),
          title: Text(paper.isImage ? 'Change photo' : 'Choose from gallery', style: tgText(16, color: Tg.accent)),
          trailing: _picking ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : null,
          onTap: _picking ? null : _pickImage,
        ),
        if (paper.isImage) ...[
          const TgCellDivider(indent: 52),
          SwitchListTile(
            value: paper.blur,
            onChanged: (v) => widget.onChanged(paper.copyWith(blur: v)),
            activeThumbColor: Colors.white,
            activeTrackColor: Tg.accent,
            secondary: Icon(Icons.blur_on_rounded, color: Tg.accent),
            title: Text('Blur photo', style: tgText(16, color: Tg.title)),
          ),
          const TgCellDivider(indent: 52),
          ListTile(
            leading: Icon(Icons.close_rounded, color: Tg.destructive),
            title: Text('Remove photo', style: tgText(16, color: Tg.destructive)),
            onTap: () => widget.onChanged(paper.copyWith(clearImage: true, pattern: ChatPattern.doodles)),
          ),
        ],
      ]),
      _footnote('A photo you choose stays on this device.'),
      const SizedBox(height: 22),
      _label('PATTERN'),
      SizedBox(
        height: 92,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          itemCount: ChatPattern.values.length,
          separatorBuilder: (_, _) => const SizedBox(width: 10),
          itemBuilder: (_, i) {
            final pattern = ChatPattern.values[i];
            return _Tile(
              label: pattern.label,
              selected: paper.pattern == pattern,
              onTap: () => widget.onChanged(paper.copyWith(pattern: pattern)),
              // Previewed over the CURRENT fill, so the choice is made against
              // the colours it will sit on.
              child: ClipRRect(
                borderRadius: BorderRadius.circular(10),
                child: Stack(fit: StackFit.expand, children: [
                  WallpaperSwatch(paper: paper, radius: 10),
                  CustomPaint(painter: PatternPainter(pattern: pattern, intensity: 100, base: paper.colors.first)),
                ]),
              ),
            );
          },
        ),
      ),
      const SizedBox(height: 12),
      TgGroup(children: [
        ListTile(
          leading: Icon(Icons.pattern_rounded, color: Tg.accent),
          title: Text('Pattern strength', style: tgText(16, color: Tg.title)),
          subtitle: Slider(
            value: paper.intensity.toDouble(),
            max: 100,
            divisions: 10,
            activeColor: Tg.accent,
            label: '${paper.intensity}%',
            onChanged: (v) => widget.onChanged(paper.copyWith(intensity: v.round())),
          ),
        ),
      ]),
    ]);
  }

  Widget _bubble(String text, {required bool mine}) => Container(
        constraints: const BoxConstraints(maxWidth: 230),
        padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 7),
        decoration: BoxDecoration(color: mine ? Tg.outgoing : Tg.incoming, borderRadius: BorderRadius.circular(14)),
        child: Text(text, style: tgText(14.5, color: Tg.bubbleText)),
      );

  Widget _label(String t) => Padding(
        padding: const EdgeInsets.fromLTRB(28, 0, 28, 8),
        child: Text(t, style: tgText(12.5, color: Tg.groupHeader, weight: FontWeight.w500)),
      );

  Widget _footnote(String t) => Padding(
        padding: const EdgeInsets.fromLTRB(28, 8, 28, 0),
        child: Text(t, style: tgText(13, color: Tg.subtitle)),
      );
}

/// Renders a wallpaper for the preview without touching the providers, so the
/// preview shows the wallpaper being EDITED rather than the one in force.
class _PreviewFill extends StatelessWidget {
  final ChatWallpaper paper;
  final Widget child;
  const _PreviewFill({required this.paper, required this.child});

  @override
  Widget build(BuildContext context) {
    return Stack(fit: StackFit.expand, children: [
      WallpaperSwatch(paper: paper, radius: 0),
      if (paper.isImage)
        Image.file(File(paper.imagePath!), fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox.shrink()),
      if (!paper.isImage)
        CustomPaint(painter: PatternPainter(pattern: paper.pattern, intensity: paper.intensity, base: paper.colors.first)),
      child,
    ]);
  }
}

class _Tile extends StatelessWidget {
  final String label;
  final bool selected;
  final VoidCallback onTap;
  final Widget child;
  const _Tile({required this.label, required this.selected, required this.onTap, required this.child});

  @override
  Widget build(BuildContext context) => GestureDetector(
        onTap: onTap,
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Container(
            width: 62,
            height: 62,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: selected ? Tg.accent : Colors.transparent, width: 2.5),
            ),
            padding: const EdgeInsets.all(2),
            child: child,
          ),
          const SizedBox(height: 6),
          Text(label,
              style: tgText(12.5,
                  color: selected ? Tg.accent : Tg.subtitle, weight: selected ? FontWeight.w600 : FontWeight.w400)),
        ]),
      );
}
