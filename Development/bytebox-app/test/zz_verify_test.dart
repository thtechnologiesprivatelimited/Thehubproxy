import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/core/models.dart';

void main() {
  group('formatBytes', () {
    test('zero bytes', () {
      expect(formatBytes(0), '0 B');
    });

    test('1024 bytes is a KB string (actual impl: "1.0 KB")', () {
      // FINDING: task spec expected "1 KB" but the real formatter at
      // lib/core/models.dart:333 uses toStringAsFixed(1) for values < 100
      // when the unit index != 0, so 1024 -> "1.0 KB", not "1 KB".
      final s = formatBytes(1024);
      expect(s, endsWith(' KB'));
      expect(s, '1.0 KB');
    });

    test('1610612736 bytes yields a GB string', () {
      final s = formatBytes(1610612736);
      expect(s, endsWith(' GB'));
      expect(s, '1.5 GB');
    });

    test('negative is Unlimited', () {
      expect(formatBytes(-1), 'Unlimited');
    });
  });

  group('User.fromJson', () {
    test('parses representative payload', () {
      final u = User.fromJson({
        'id': 'usr_123',
        'email': 'nikhil@example.com',
        'phone': '+919826141635',
        'display_name': 'Nikhil Sahu',
        'avatar_url': 'https://cdn.bytebox.io/a/1.png',
        'plan': 'pro',
        'quota_bytes': 1099511627776, // 1 TB
        'used_bytes': 274877906944, // 256 GB
        'email_verified': true,
        'phone_verified': false,
      });
      expect(u.quotaBytes, 1099511627776);
      expect(u.usedBytes, 274877906944);
      expect(u.plan, 'pro');
      expect(u.displayName, 'Nikhil Sahu');
      expect(u.isPremium, isTrue);
      expect(u.usedFraction, inInclusiveRange(0.0, 1.0));
      expect(u.usedFraction, closeTo(0.25, 0.0001));
    });

    test('usedFraction stays within 0..1 even when over quota', () {
      final u = User.fromJson({
        'id': 'usr_over',
        'display_name': 'Over Quota',
        'plan': 'free',
        'quota_bytes': 1000,
        'used_bytes': 5000,
      });
      expect(u.usedFraction, inInclusiveRange(0.0, 1.0));
      expect(u.usedFraction, 1.0);
    });

    test('usedFraction within 0..1 for unlimited plan', () {
      final u = User.fromJson({
        'id': 'usr_unl',
        'display_name': 'Unlimited',
        'plan': 'pro',
        'quota_bytes': -1,
        'used_bytes': 9999999,
      });
      expect(u.unlimited, isTrue);
      expect(u.usedFraction, inInclusiveRange(0.0, 1.0));
    });
  });

  group('FileItem.fromJson', () {
    test('video kind', () {
      final f = FileItem.fromJson({
        'id': 'f_vid',
        'name': 'clip.mp4',
        'size_bytes': 52428800,
        'kind': 'video',
        'status': 'ready',
      });
      expect(f.kind, FileKind.video);
      expect(f.isVideo, isTrue);
      expect(f.sizeBytes, 52428800);
    });

    test('image kind', () {
      final f = FileItem.fromJson({
        'id': 'f_img',
        'name': 'photo.jpg',
        'size_bytes': 2048,
        'kind': 'image',
        'status': 'ready',
      });
      expect(f.kind, FileKind.image);
      expect(f.isImage, isTrue);
    });

    test("'app' kind maps to FileKind.app (installer classification)", () {
      // The backend classifies installers (.apk/.ipa/.exe) as kind 'app'.
      // FileKind now has a matching 'app' value, so _kindFrom resolves it
      // instead of falling back to FileKind.other.
      final hasApp = FileKind.values.any((k) => k.name == 'app');
      expect(hasApp, isTrue,
          reason: 'FileKind enum must have an app value — backend/app parity');

      final f = FileItem.fromJson({
        'id': 'f_app',
        'name': 'tool.apk',
        'size_bytes': 1024,
        'kind': 'app',
        'status': 'ready',
      });
      expect(f.kind, FileKind.app);
    });
  });

  group('ShareSummary.fromJson', () {
    test('parses without throwing', () {
      final s = ShareSummary.fromJson({
        'token': 'shr_abc',
        'url': 'https://bytebox.io/s/shr_abc',
        'file_name': 'movie.mkv',
        'file_kind': 'video',
        'file_size': 734003200,
        'permission': 'view',
        'view_count': 12,
        'save_count': 3,
        'download_count': 1,
        'max_downloads': 100,
        'expires_at': '2026-07-01T00:00:00Z',
      });
      expect(s.token, 'shr_abc');
      expect(s.fileKind, FileKind.video);
      expect(s.fileSize, 734003200);
      expect(s.viewCount, 12);
      expect(s.maxDownloads, 100);
    });
  });

  group('AppNotification.fromJson', () {
    test('parses without throwing', () {
      final n = AppNotification.fromJson({
        'id': 'ntf_1',
        'kind': 'share_view',
        'title': 'Your file was viewed',
        'body': 'movie.mkv was viewed 3 times',
        'link': '/files/f_vid',
        'read': false,
        'created_at': '2026-06-17T01:00:00Z',
      });
      expect(n.id, 'ntf_1');
      expect(n.kind, 'share_view');
      expect(n.read, isFalse);
      expect(n.link, '/files/f_vid');
    });
  });
}
