import 'package:flutter/material.dart';

import '../../core/models.dart';

/// What a chat-list row should say about the last message.
///
/// A row that prints only `body` is silent about every message that has no
/// text — a photo, a voice note, a shared location — and so shows "No messages
/// yet" beside that message's own timestamp. [descriptor] marks the cases where
/// this text *describes* the message instead of quoting it, so the row can tint
/// it and the reader can tell the two apart at a glance.
class ChatPreview {
  /// Small glyph before the text: the message's type, when it has one.
  final IconData? icon;
  final String text;

  /// True when [text] names the message ("Photo") rather than quoting it —
  /// and so should be tinted, to separate it from someone literally typing the
  /// word "Photo".
  ///
  /// "No messages yet" and "Message deleted" are deliberately NOT descriptors:
  /// they describe the *absence* of a message, and tinting them makes an empty
  /// chat look livelier than one with real unread words in it.
  final bool descriptor;

  const ChatPreview({this.icon, required this.text, this.descriptor = false});
}

/// Describes [c]'s last message for the chat list.
///
/// A caption wins over the descriptor — someone who wrote something wants that
/// read, not the word "Photo" — but the glyph stays either way, so an album
/// with a caption still looks like an album.
ChatPreview chatPreviewFor(Conversation c) {
  if (c.lastMessageAt == null) return const ChatPreview(text: 'No messages yet');
  if (c.lastDeleted) {
    return const ChatPreview(icon: Icons.block_rounded, text: 'Message deleted');
  }

  final body = (c.lastBody ?? '').trim();
  final (icon, label) = _typeOf(c);
  if (icon == null && label == null) {
    // Plain text, or a server too old to send the type. Falling back to the
    // body keeps an old server working instead of labelling everything blank.
    return ChatPreview(text: body.isEmpty ? 'No messages yet' : body);
  }
  return ChatPreview(
    icon: icon,
    text: body.isEmpty ? (label ?? 'Attachment') : body,
    descriptor: body.isEmpty,
  );
}

/// The glyph and name for a non-text message, or (null, null) for plain text.
(IconData?, String?) _typeOf(Conversation c) {
  switch (c.lastKind) {
    case 'sticker':
      return (Icons.auto_awesome_rounded, 'Sticker');
    case 'location':
      return (Icons.location_on_rounded, 'Location');
    case 'live_location':
      return (Icons.location_on_rounded, 'Live location');
    case 'poll':
      return (Icons.bar_chart_rounded, 'Poll');
    case 'contact':
      return (Icons.person_rounded, 'Contact');
  }

  // An album is named by its size and its cover's type: "7 photos" tells the
  // reader more than "Photo" does, and it is the count they will be looking
  // for when they open it.
  final n = c.lastAttachments;
  if (n > 1) {
    return switch (c.lastFileKind) {
      'image' => (Icons.photo_rounded, '$n photos'),
      'video' => (Icons.videocam_rounded, '$n videos'),
      _ => (Icons.insert_drive_file_rounded, '$n files'),
    };
  }
  return switch (c.lastFileKind) {
    'image' => (Icons.photo_rounded, 'Photo'),
    'video' => (Icons.videocam_rounded, 'Video'),
    'audio' => (Icons.mic_rounded, 'Voice message'),
    'doc' || 'archive' || 'other' => (Icons.insert_drive_file_rounded, 'File'),
    _ => (null, null),
  };
}

/// Delivery state of *our* last message in [c], for the row's tick.
///
/// Only our own outgoing message can carry one: a tick against someone else's
/// message would be claiming to know whether they had read their own words.
enum ChatRowTick { none, sent, seen }

ChatRowTick chatRowTick(Conversation c, String? myId) {
  if (myId == null || c.lastSenderId != myId || c.lastSeq <= 0) return ChatRowTick.none;
  return c.peerReadSeq >= c.lastSeq ? ChatRowTick.seen : ChatRowTick.sent;
}
