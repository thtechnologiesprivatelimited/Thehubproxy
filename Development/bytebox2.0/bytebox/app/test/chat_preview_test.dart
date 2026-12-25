import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/core/models.dart';
import 'package:bytebox_app/features/chat/chat_preview.dart';

Conversation conv({
  String? body,
  String kind = '',
  String fileKind = '',
  int attachments = 0,
  bool deleted = false,
  String? at = '2026-08-13T10:00:00Z',
  String? sender,
  int lastSeq = 0,
  int peerReadSeq = 0,
}) =>
    Conversation(
      id: 'c1',
      kind: 'direct',
      lastBody: body,
      lastKind: kind,
      lastFileKind: fileKind,
      lastAttachments: attachments,
      lastDeleted: deleted,
      lastMessageAt: at,
      lastSenderId: sender,
      lastSeq: lastSeq,
      peerReadSeq: peerReadSeq,
    );

void main() {
  group('chatPreviewFor', () {
    test('a captionless photo is never reported as "no messages"', () {
      // The defect this replaced: last_body is empty for any attachment, so the
      // row printed "No messages yet" beside that photo's own timestamp.
      final p = chatPreviewFor(conv(body: '', fileKind: 'image'));
      expect(p.text, 'Photo');
      expect(p.descriptor, isTrue);
      expect(p.icon, isNotNull);
    });

    test('names an album by its size and its cover type', () {
      expect(chatPreviewFor(conv(fileKind: 'image', attachments: 7)).text, '7 photos');
      expect(chatPreviewFor(conv(fileKind: 'video', attachments: 3)).text, '3 videos');
      expect(chatPreviewFor(conv(fileKind: 'doc', attachments: 2)).text, '2 files');
    });

    test('every attachment type gets a name, none fall through to empty', () {
      for (final k in ['image', 'video', 'audio', 'doc', 'archive', 'other']) {
        final p = chatPreviewFor(conv(fileKind: k));
        expect(p.text, isNotEmpty, reason: '$k produced no label');
        expect(p.text, isNot('No messages yet'), reason: '$k fell through to the empty case');
      }
    });

    test('rich message kinds are named', () {
      expect(chatPreviewFor(conv(kind: 'sticker')).text, 'Sticker');
      expect(chatPreviewFor(conv(kind: 'location')).text, 'Location');
      expect(chatPreviewFor(conv(kind: 'poll')).text, 'Poll');
      expect(chatPreviewFor(conv(kind: 'contact')).text, 'Contact');
    });

    test('a caption wins over the descriptor, but keeps the glyph', () {
      // Someone who wrote a caption wants that read, not the word "Photo" —
      // while the album still needs to look like an album.
      final p = chatPreviewFor(conv(body: 'at the beach', fileKind: 'image', attachments: 4));
      expect(p.text, 'at the beach');
      expect(p.descriptor, isFalse);
      expect(p.icon, isNotNull);
    });

    test('plain text is quoted, not described', () {
      final p = chatPreviewFor(conv(body: 'hello'));
      expect(p.text, 'hello');
      expect(p.descriptor, isFalse);
      expect(p.icon, isNull);
    });

    test('a genuinely empty chat still says so, without tinting', () {
      // Absence is not a message description. Tinting "No messages yet" made an
      // empty chat look livelier than one holding real unread words.
      final p = chatPreviewFor(conv(at: null));
      expect(p.text, 'No messages yet');
      expect(p.descriptor, isFalse);
    });

    test('a deleted last message is not quoted, and not tinted', () {
      final p = chatPreviewFor(conv(body: 'secret', deleted: true));
      expect(p.text, 'Message deleted');
      expect(p.descriptor, isFalse);
    });

    test('an old server sending no type still shows the body', () {
      // Every new field defaults empty, so the row degrades to body-only
      // instead of labelling every chat blank.
      expect(chatPreviewFor(conv(body: 'hi')).text, 'hi');
    });
  });

  group('chatRowTick', () {
    test('only our own last message carries a tick', () {
      expect(chatRowTick(conv(sender: 'them', lastSeq: 5), 'me'), ChatRowTick.none);
      expect(chatRowTick(conv(sender: 'me', lastSeq: 5), null), ChatRowTick.none);
    });

    test('sent until the peer has read that far, then seen', () {
      expect(chatRowTick(conv(sender: 'me', lastSeq: 5, peerReadSeq: 4), 'me'), ChatRowTick.sent);
      expect(chatRowTick(conv(sender: 'me', lastSeq: 5, peerReadSeq: 5), 'me'), ChatRowTick.seen);
      expect(chatRowTick(conv(sender: 'me', lastSeq: 5, peerReadSeq: 9), 'me'), ChatRowTick.seen);
    });

    test('no sequence means no claim', () {
      // seq 0 with peerReadSeq 0 would otherwise read as "seen" on a chat that
      // has never had a message.
      expect(chatRowTick(conv(sender: 'me', lastSeq: 0, peerReadSeq: 0), 'me'), ChatRowTick.none);
    });
  });
}
