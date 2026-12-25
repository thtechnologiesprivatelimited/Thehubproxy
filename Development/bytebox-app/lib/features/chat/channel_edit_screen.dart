import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import 'tg_theme.dart';

/// Telegram-style channel edit screen: change the name, description, and photo.
/// Opened by tapping the channel avatar (admins only). Pops the updated
/// [Channel] on save.
class ChannelEditScreen extends ConsumerStatefulWidget {
  final Channel channel;
  const ChannelEditScreen({super.key, required this.channel});

  @override
  ConsumerState<ChannelEditScreen> createState() => _ChannelEditScreenState();
}

class _ChannelEditScreenState extends ConsumerState<ChannelEditScreen> {
  late Channel _ch = widget.channel;
  late final TextEditingController _name = TextEditingController(text: _ch.title);
  late final TextEditingController _about = TextEditingController(text: _ch.about);
  bool _saving = false;

  @override
  void dispose() {
    _name.dispose();
    _about.dispose();
    super.dispose();
  }

  Future<void> _setPhoto() async {
    final res = await FilePicker.platform.pickFiles(type: FileType.image);
    final path = res?.files.single.path;
    if (path == null) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      final ch = await ref.read(apiClientProvider).uploadChannelAvatar(_ch.id, File(path));
      if (mounted) setState(() => _ch = ch);
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not upload photo')));
    }
  }

  Future<void> _save() async {
    final title = _name.text.trim();
    final messenger = ScaffoldMessenger.of(context);
    if (title.isEmpty) {
      messenger.showSnackBar(const SnackBar(content: Text('Channel name can\'t be empty')));
      return;
    }
    final about = _about.text.trim();
    final nav = Navigator.of(context);
    if (title == _ch.title && about == _ch.about) {
      nav.pop(_ch); // nothing changed (photo already saved live)
      return;
    }
    setState(() => _saving = true);
    try {
      final ch = await ref.read(apiClientProvider).updateChannelInfo(_ch.id, title: title, about: about);
      nav.pop(ch);
    } catch (_) {
      if (mounted) setState(() => _saving = false);
      messenger.showSnackBar(const SnackBar(content: Text('Could not save changes')));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: IconButton(icon: const Icon(Icons.arrow_back, color: Tg.title), onPressed: () => Navigator.of(context).pop(_ch)),
        title: Text('Edit', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
        actions: [
          _saving
              ? const Padding(
                  padding: EdgeInsets.only(right: 16),
                  child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))),
                )
              : IconButton(icon: const Icon(Icons.check_rounded, color: Tg.accent), tooltip: 'Save', onPressed: _save),
        ],
      ),
      body: ListView(
        children: [
          const SizedBox(height: 14),
          // Avatar + name row (tap avatar to change photo).
          Container(
            color: Tg.cellBg,
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                GestureDetector(onTap: _setPhoto, child: _avatar()),
                const SizedBox(width: 14),
                Expanded(
                  child: TextField(
                    controller: _name,
                    style: tgText(17, color: Tg.title, letterSpacing: 0),
                    decoration: InputDecoration(
                      hintText: 'Channel name',
                      hintStyle: tgText(17, color: Tg.placeholder, letterSpacing: 0),
                      border: const UnderlineInputBorder(borderSide: BorderSide(color: Tg.separator)),
                      focusedBorder: const UnderlineInputBorder(borderSide: BorderSide(color: Tg.accent)),
                    ),
                  ),
                ),
              ],
            ),
          ),
          // Set Photo affordance (also opens the picker).
          Container(
            color: Tg.cellBg,
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 14),
            child: Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: _setPhoto,
                icon: const Icon(Icons.photo_camera_outlined, color: Tg.accent, size: 20),
                label: Text('Set Photo', style: tgText(15, color: Tg.accent, weight: FontWeight.w500, letterSpacing: 0)),
                style: TextButton.styleFrom(padding: EdgeInsets.zero, minimumSize: const Size(0, 0), tapTargetSize: MaterialTapTargetSize.shrinkWrap),
              ),
            ),
          ),
          const SizedBox(height: 22),
          Container(
            color: Tg.cellBg,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: TextField(
              controller: _about,
              minLines: 1,
              maxLines: 4,
              style: tgText(16, color: Tg.title, letterSpacing: 0),
              decoration: InputDecoration(
                hintText: 'Description (optional)',
                hintStyle: tgText(16, color: Tg.placeholder, letterSpacing: 0),
                border: InputBorder.none,
              ),
            ),
          ),
          const SizedBox(height: 8),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Text('You can provide an optional description for your channel.', style: tgText(13, color: Tg.groupFooter, letterSpacing: 0)),
          ),
        ],
      ),
    );
  }

  Widget _avatar() {
    const size = 60.0;
    final child = !_ch.hasAvatar
        ? TgAvatar(label: _ch.title.isNotEmpty ? _ch.title : '#', size: size)
        : ClipOval(
            child: CachedNetworkImage(
              imageUrl: '${ref.read(apiClientProvider).channelAvatarUrl(_ch.id)}?v=${_ch.avatarVersion ?? ''}',
              width: size,
              height: size,
              fit: BoxFit.cover,
              errorWidget: (_, _, _) => TgAvatar(label: _ch.title, size: size),
            ),
          );
    // Camera badge overlay to signal it's tappable.
    return Stack(
      children: [
        child,
        Positioned(
          right: 0,
          bottom: 0,
          child: Container(
            padding: const EdgeInsets.all(4),
            decoration: const BoxDecoration(color: Tg.accent, shape: BoxShape.circle),
            child: const Icon(Icons.photo_camera, color: Colors.white, size: 13),
          ),
        ),
      ],
    );
  }
}
