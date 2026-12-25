class User {
  final String id;
  final String? email;
  final String? phone;
  final String? username;

  /// True when the @handle was generated for this account (the identity
  /// backfill) and the user has never chosen one. This — not `username == null`
  /// — is what the "pick a username" gate keys off: after the backfill every
  /// account has a handle, so a null check could never fire again. Defaults to
  /// false so an older server (no such field) never triggers the prompt.
  final bool usernameIsAuto;
  final String displayName;
  final String? avatarUrl;
  final String plan;
  final int quotaBytes;
  final int usedBytes;
  final bool emailVerified;
  final bool phoneVerified;

  /// Account creation time. Used to tell a pre-existing account (which may skip
  /// the username prompt) from a brand-new signup (which may not). Null on a
  /// server that doesn't send it.
  final DateTime? createdAt;

  User({
    required this.id,
    this.email,
    this.phone,
    this.username,
    this.usernameIsAuto = false,
    required this.displayName,
    this.avatarUrl,
    required this.plan,
    required this.quotaBytes,
    required this.usedBytes,
    this.emailVerified = false,
    this.phoneVerified = false,
    this.createdAt,
  });

  bool get isPremium => plan != 'free';
  bool get unlimited => quotaBytes < 0;
  double get usedFraction => unlimited || quotaBytes == 0 ? 0.04 : (usedBytes / quotaBytes).clamp(0.0, 1.0);
  String get initial => displayName.isNotEmpty ? displayName[0].toUpperCase() : '?';

  factory User.fromJson(Map<String, dynamic> j) => User(
        id: j['id'] as String,
        email: j['email'] as String?,
        phone: j['phone'] as String?,
        username: j['username'] as String?,
        usernameIsAuto: (j['username_is_auto'] as bool?) ?? false,
        displayName: (j['display_name'] as String?) ?? '',
        avatarUrl: j['avatar_url'] as String?,
        plan: (j['plan'] as String?) ?? 'free',
        quotaBytes: (j['quota_bytes'] as num?)?.toInt() ?? 0,
        usedBytes: (j['used_bytes'] as num?)?.toInt() ?? 0,
        emailVerified: (j['email_verified'] as bool?) ?? false,
        phoneVerified: (j['phone_verified'] as bool?) ?? false,
        createdAt: DateTime.tryParse((j['created_at'] as String?) ?? ''),
      );
}

class AuthResult {
  final String accessToken;
  final String refreshToken;
  final User user;

  AuthResult({required this.accessToken, required this.refreshToken, required this.user});

  factory AuthResult.fromJson(Map<String, dynamic> j) => AuthResult(
        accessToken: j['access_token'] as String,
        refreshToken: j['refresh_token'] as String,
        user: User.fromJson(j['user'] as Map<String, dynamic>),
      );
}

class Folder {
  final String id;
  final String name;
  final String? parentId;
  Folder({required this.id, required this.name, this.parentId});
  factory Folder.fromJson(Map<String, dynamic> j) => Folder(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? '',
        parentId: j['parent_id'] as String?,
      );
}

enum FileKind { video, image, doc, audio, archive, app, other }

FileKind _kindFrom(String s) => FileKind.values.firstWhere(
      (k) => k.name == s,
      orElse: () => FileKind.other,
    );

class FileItem {
  final String id;
  final String name;
  final String? folderId;
  final String? blobSha256;
  final int sizeBytes;
  final FileKind kind;
  final String status;
  final bool starred;
  final String? createdAt;
  final bool hasStream; // a transcoded 720p playback copy exists (video)
  final bool hasSubtitle; // a user-uploaded .srt/.vtt caption track exists

  FileItem({
    required this.id,
    required this.name,
    this.folderId,
    this.blobSha256,
    required this.sizeBytes,
    required this.kind,
    required this.status,
    this.starred = false,
    this.createdAt,
    this.hasStream = false,
    this.hasSubtitle = false,
  });

  bool get isVideo => kind == FileKind.video;
  bool get isImage => kind == FileKind.image;
  bool get processing => status == 'processing';

  factory FileItem.fromJson(Map<String, dynamic> j) => FileItem(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? '',
        folderId: j['folder_id'] as String?,
        blobSha256: j['blob_sha256'] as String?,
        sizeBytes: (j['size_bytes'] as num?)?.toInt() ?? 0,
        kind: _kindFrom((j['kind'] as String?) ?? 'other'),
        status: (j['status'] as String?) ?? 'ready',
        starred: (j['starred'] as bool?) ?? false,
        createdAt: j['created_at'] as String?,
        hasStream: (j['has_stream'] as bool?) ?? false,
        hasSubtitle: (j['has_subtitle'] as bool?) ?? false,
      );
}

class Listing {
  final List<Folder> folders;
  final List<FileItem> files;
  Listing({required this.folders, required this.files});

  factory Listing.fromJson(Map<String, dynamic> j) => Listing(
        folders: ((j['folders'] as List?) ?? [])
            .map((e) => Folder.fromJson(e as Map<String, dynamic>))
            .toList(),
        files: ((j['files'] as List?) ?? [])
            .map((e) => FileItem.fromJson(e as Map<String, dynamic>))
            .toList(),
      );
}

class ShareView {
  final String token;
  final String permission;
  final bool hasPassword;
  final String ownerName;

  /// The owner's @handle, when the server sends one alongside the (guarded)
  /// owner name. Nullable — the public share payload may omit it.
  final String? ownerUsername;
  final String previewUrl;
  final int previewSeconds;
  // Full-video stream (the ad-gated watch path) and the poster frame shown
  // behind the play button. Either may be empty on older servers.
  final String streamUrl;
  final String posterUrl;
  final FileItem file;

  ShareView({
    required this.token,
    required this.permission,
    required this.hasPassword,
    required this.ownerName,
    this.ownerUsername,
    required this.previewUrl,
    required this.previewSeconds,
    required this.streamUrl,
    required this.posterUrl,
    required this.file,
  });

  factory ShareView.fromJson(Map<String, dynamic> j) {
    final f = j['file'] as Map<String, dynamic>;
    return ShareView(
      token: j['token'] as String,
      permission: (j['permission'] as String?) ?? 'view',
      hasPassword: (j['has_password'] as bool?) ?? false,
      ownerName: (j['owner_name'] as String?) ?? '',
      ownerUsername: j['owner_username'] as String?,
      previewUrl: (j['preview_url'] as String?) ?? '',
      previewSeconds: (j['preview_seconds'] as num?)?.toInt() ?? 5,
      streamUrl: (j['stream_url'] as String?) ?? '',
      posterUrl: (j['poster_url'] as String?) ?? '',
      file: FileItem(
        id: f['id'] as String,
        name: (f['name'] as String?) ?? '',
        sizeBytes: (f['size_bytes'] as num?)?.toInt() ?? 0,
        kind: _kindFrom((f['kind'] as String?) ?? 'other'),
        status: (f['status'] as String?) ?? 'ready',
      ),
    );
  }
}

class Plan {
  final String id;
  final String name;
  final int quotaBytes;
  final int maxFileBytes;
  final bool speedUnthrottled;
  final int priceInr;

  Plan({
    required this.id,
    required this.name,
    required this.quotaBytes,
    required this.maxFileBytes,
    required this.speedUnthrottled,
    required this.priceInr,
  });

  factory Plan.fromJson(Map<String, dynamic> j) => Plan(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? '',
        quotaBytes: (j['quota_bytes'] as num?)?.toInt() ?? 0,
        maxFileBytes: (j['max_file_bytes'] as num?)?.toInt() ?? 0,
        speedUnthrottled: (j['speed_unthrottled'] as bool?) ?? false,
        priceInr: (j['price_inr'] as num?)?.toInt() ?? 0,
      );
}

class ShareSummary {
  final String token;
  final String url;
  final String fileName;
  final FileKind fileKind;
  final int fileSize;
  final String permission;
  final int viewCount;
  final int saveCount;
  final int downloadCount;
  final int? maxDownloads;
  final String? expiresAt;

  ShareSummary({
    required this.token,
    required this.url,
    required this.fileName,
    required this.fileKind,
    required this.fileSize,
    required this.permission,
    required this.viewCount,
    required this.saveCount,
    this.downloadCount = 0,
    this.maxDownloads,
    this.expiresAt,
  });

  factory ShareSummary.fromJson(Map<String, dynamic> j) => ShareSummary(
        token: j['token'] as String,
        url: (j['url'] as String?) ?? '',
        fileName: (j['file_name'] as String?) ?? '',
        fileKind: _kindFrom((j['file_kind'] as String?) ?? 'other'),
        fileSize: (j['file_size'] as num?)?.toInt() ?? 0,
        permission: (j['permission'] as String?) ?? 'view',
        viewCount: (j['view_count'] as num?)?.toInt() ?? 0,
        saveCount: (j['save_count'] as num?)?.toInt() ?? 0,
        downloadCount: (j['download_count'] as num?)?.toInt() ?? 0,
        maxDownloads: (j['max_downloads'] as num?)?.toInt(),
        expiresAt: j['expires_at'] as String?,
      );
}

class AppNotification {
  final String id;
  final String kind;
  final String title;
  final String body;
  final String? link;
  final bool read;
  final String? createdAt;

  AppNotification({
    required this.id,
    required this.kind,
    required this.title,
    required this.body,
    this.link,
    required this.read,
    this.createdAt,
  });

  factory AppNotification.fromJson(Map<String, dynamic> j) => AppNotification(
        id: j['id'] as String,
        kind: (j['kind'] as String?) ?? 'info',
        title: (j['title'] as String?) ?? '',
        body: (j['body'] as String?) ?? '',
        link: j['link'] as String?,
        read: (j['read'] as bool?) ?? false,
        createdAt: j['created_at'] as String?,
      );
}

class ReferralStats {
  final String code;
  final int invited;
  final int earnedBytes;
  final int rewardBytes;
  final String shareUrl;

  ReferralStats({
    required this.code,
    required this.invited,
    required this.earnedBytes,
    required this.rewardBytes,
    required this.shareUrl,
  });

  factory ReferralStats.fromJson(Map<String, dynamic> j) => ReferralStats(
        code: (j['code'] as String?) ?? '',
        invited: (j['invited'] as num?)?.toInt() ?? 0,
        earnedBytes: (j['earned_bytes'] as num?)?.toInt() ?? 0,
        rewardBytes: (j['reward_bytes'] as num?)?.toInt() ?? 0,
        shareUrl: (j['share_url'] as String?) ?? '',
      );
}

class SessionInfo {
  final String id;
  final String? userAgent;
  final String? createdAt;
  final String? expiresAt;

  SessionInfo({required this.id, this.userAgent, this.createdAt, this.expiresAt});

  factory SessionInfo.fromJson(Map<String, dynamic> j) => SessionInfo(
        id: j['id'] as String,
        userAgent: j['user_agent'] as String?,
        createdAt: j['created_at'] as String?,
        expiresAt: j['expires_at'] as String?,
      );
}

class DuplicateReport {
  final int reclaimableBytes;
  final int groups;

  DuplicateReport({required this.reclaimableBytes, required this.groups});

  factory DuplicateReport.fromJson(Map<String, dynamic> j) => DuplicateReport(
        reclaimableBytes: (j['reclaimable_bytes'] as num?)?.toInt() ?? 0,
        groups: ((j['groups'] as List?) ?? const []).length,
      );
}

// ── Chat + Channels ──────────────────────────────────────────────────────────

class UserLite {
  final String id;
  final String name;

  /// The public @handle, when the server sends one. Absent-tolerant: an older
  /// cached response simply has no handle to show.
  final String? username;
  final String? avatarUrl;
  UserLite({required this.id, required this.name, this.username, this.avatarUrl});
  factory UserLite.fromJson(Map<String, dynamic> j) => UserLite(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? '',
        username: j['username'] as String?,
        avatarUrl: j['avatar_url'] as String?,
      );
}

class ChatMember {
  final String id;
  final String name;

  /// The member's @handle. Nullable + absent-tolerant — older servers and
  /// cached conversation payloads carry only a name.
  final String? username;
  final String? avatarUrl;
  final String role;
  final bool online;
  final int lastReadSeq;
  final int lastDeliveredSeq;
  ChatMember({
    required this.id,
    required this.name,
    this.username,
    this.avatarUrl,
    required this.role,
    this.online = false,
    this.lastReadSeq = 0,
    this.lastDeliveredSeq = 0,
  });

  /// '@handle' when there is one, otherwise null — so callers can drop the
  /// whole subtitle line rather than render a bare '@'.
  String? get handle => (username?.isNotEmpty ?? false) ? '@$username' : null;

  factory ChatMember.fromJson(Map<String, dynamic> j) => ChatMember(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? '',
        username: j['username'] as String?,
        avatarUrl: j['avatar_url'] as String?,
        role: (j['role'] as String?) ?? 'member',
        online: j['online'] == true,
        lastReadSeq: (j['last_read_seq'] as num?)?.toInt() ?? 0,
        lastDeliveredSeq: (j['last_delivered_seq'] as num?)?.toInt() ?? 0,
      );
}

/// A channel member with their role (for the Administrators screen).
/// Per-admin permission flags (F3). A null map means "legacy admin" (all rights).
class ChannelPerms {
  final bool post;
  final bool edit;
  final bool delete;
  final bool invite;
  final bool members;
  const ChannelPerms({this.post = true, this.edit = true, this.delete = true, this.invite = true, this.members = true});
  factory ChannelPerms.fromJson(Map<String, dynamic> j) => ChannelPerms(
        post: (j['post'] as bool?) ?? true,
        edit: (j['edit'] as bool?) ?? true,
        delete: (j['delete'] as bool?) ?? true,
        invite: (j['invite'] as bool?) ?? true,
        members: (j['members'] as bool?) ?? true,
      );
  Map<String, dynamic> toJson() => {'post': post, 'edit': edit, 'delete': delete, 'invite': invite, 'members': members};
  ChannelPerms copyWith({bool? post, bool? edit, bool? delete, bool? invite, bool? members}) => ChannelPerms(
        post: post ?? this.post,
        edit: edit ?? this.edit,
        delete: delete ?? this.delete,
        invite: invite ?? this.invite,
        members: members ?? this.members,
      );
}

class ChannelMember {
  final String id;
  final String displayName;
  final String? username;
  final bool hasAvatar;
  final String role; // owner | admin | subscriber
  final ChannelPerms? perms; // set only for admins with explicit permissions
  ChannelMember({required this.id, required this.displayName, this.username, this.hasAvatar = false, this.role = 'subscriber', this.perms});

  bool get isOwner => role == 'owner';
  bool get isAdmin => role == 'owner' || role == 'admin';

  ChannelMember copyWith({String? role, ChannelPerms? perms}) => ChannelMember(
        id: id,
        displayName: displayName,
        username: username,
        hasAvatar: hasAvatar,
        role: role ?? this.role,
        perms: perms ?? this.perms,
      );

  factory ChannelMember.fromJson(Map<String, dynamic> j) => ChannelMember(
        id: j['id'] as String,
        displayName: (j['display_name'] as String?) ?? '',
        username: j['username'] as String?,
        hasAvatar: (j['has_avatar'] as bool?) ?? false,
        role: (j['role'] as String?) ?? 'subscriber',
        perms: j['perms'] is Map ? ChannelPerms.fromJson((j['perms'] as Map).cast<String, dynamic>()) : null,
      );
}

/// A pending join request or a banned user (minimal profile + timestamp).
class ChannelPersonRef {
  final String id;
  final String displayName;
  final String? username;
  final bool hasAvatar;
  ChannelPersonRef({required this.id, required this.displayName, this.username, this.hasAvatar = false});
  factory ChannelPersonRef.fromJson(Map<String, dynamic> j) => ChannelPersonRef(
        id: j['id'] as String,
        displayName: (j['display_name'] as String?) ?? '',
        username: j['username'] as String?,
        hasAvatar: (j['has_avatar'] as bool?) ?? false,
      );
  String get initial => displayName.isNotEmpty ? displayName[0].toUpperCase() : '?';
}

/// An emoji reaction tally on a message or channel post.
class Reaction {
  final String emoji;
  final int count;
  final bool reacted; // whether the current user reacted with this emoji
  Reaction({required this.emoji, required this.count, this.reacted = false});
  factory Reaction.fromJson(Map<String, dynamic> j) => Reaction(
        emoji: (j['emoji'] as String?) ?? '',
        count: (j['count'] as num?)?.toInt() ?? 0,
        reacted: j['reacted'] == true,
      );
  static List<Reaction> listFrom(dynamic v) =>
      ((v as List?) ?? const []).map((e) => Reaction.fromJson(e as Map<String, dynamic>)).toList();
}

/// A compact preview of the message a reply points at (no full hydration).
class ReplyPreview {
  final String id;
  final String? senderId;
  final String body;
  final bool isDeleted;
  ReplyPreview({required this.id, this.senderId, required this.body, this.isDeleted = false});
  factory ReplyPreview.fromJson(Map<String, dynamic> j) => ReplyPreview(
        id: j['id'] as String,
        senderId: j['sender_id'] as String?,
        body: (j['body'] as String?) ?? '',
        isDeleted: j['is_deleted'] == true,
      );
}

/// Who/what a forwarded message originated from.
class ForwardInfo {
  final String? messageId;
  final String? userId;
  ForwardInfo({this.messageId, this.userId});
  factory ForwardInfo.fromJson(Map<String, dynamic> j) =>
      ForwardInfo(messageId: j['message_id'] as String?, userId: j['user_id'] as String?);
}

/// A contact or blocked user (relationships). `since` is the ISO timestamp.
class RelationUser {
  final String id;
  final String name;
  final String? username;
  final String? avatarUrl;

  /// The caller's saved name for this contact (phone-book name / Add Contact
  /// form), Telegram-style. Show [displayName] in lists.
  final String? alias;
  RelationUser({required this.id, required this.name, this.username, this.avatarUrl, this.alias});
  factory RelationUser.fromJson(Map<String, dynamic> j) => RelationUser(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? '',
        username: j['username'] as String?,
        avatarUrl: j['avatar_url'] as String?,
        alias: j['alias'] as String?,
      );
  String get displayName => (alias?.isNotEmpty == true) ? alias! : name;
  String get initial => displayName.isNotEmpty ? displayName[0].toUpperCase() : '?';
}

/// A user surfaced by search, with how the caller relates to them
/// (none | requested | incoming | contact | blocked) so the UI can pick the
/// right action button.
class PublicUser {
  final String id;
  final String name;
  final String? username;
  final String? avatarUrl;
  final String? bio;
  final String relation;

  /// Set on contact-sync matches: the matched E.164 number and the phone-book
  /// name it was saved under.
  final String? phone;
  final String? alias;
  PublicUser({required this.id, required this.name, this.username, this.avatarUrl, this.bio, this.relation = 'none', this.phone, this.alias});
  factory PublicUser.fromJson(Map<String, dynamic> j) => PublicUser(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? '',
        username: j['username'] as String?,
        avatarUrl: j['avatar_url'] as String?,
        bio: j['bio'] as String?,
        relation: (j['relation'] as String?) ?? 'none',
        phone: j['phone'] as String?,
        alias: j['alias'] as String?,
      );
  String get initial => name.isNotEmpty ? name[0].toUpperCase() : '?';
}

/// User privacy controls. Visibility fields are
/// 'everyone' | 'contacts' | 'contacts_except' | 'nobody'.
class PrivacySettings {
  final String lastSeen;
  final String onlineStatus;
  final String profilePhoto;
  final bool readReceipts;
  final bool phoneDiscoverable;
  final bool discoverable;
  final String phoneVisibility; // who can see my number: everyone/contacts/nobody
  final String phoneFindable; // who can find me by number: everyone/contacts/nobody

  /// User IDs excluded from last-seen/online under the "my contacts except…" mode.
  final List<String> lastSeenExcept;
  const PrivacySettings({
    this.lastSeen = 'everyone',
    this.onlineStatus = 'everyone',
    this.profilePhoto = 'everyone',
    this.readReceipts = true,
    this.phoneDiscoverable = true,
    this.discoverable = true,
    this.phoneVisibility = 'contacts',
    this.phoneFindable = 'everyone',
    this.lastSeenExcept = const [],
  });
  factory PrivacySettings.fromJson(Map<String, dynamic> j) => PrivacySettings(
        lastSeen: (j['last_seen'] as String?) ?? 'everyone',
        onlineStatus: (j['online_status'] as String?) ?? 'everyone',
        profilePhoto: (j['profile_photo'] as String?) ?? 'everyone',
        readReceipts: (j['read_receipts'] as bool?) ?? true,
        phoneDiscoverable: (j['phone_discoverable'] as bool?) ?? true,
        discoverable: (j['discoverable'] as bool?) ?? true,
        phoneVisibility: (j['phone_visibility'] as String?) ?? 'contacts',
        phoneFindable: (j['phone_findable'] as String?) ?? 'everyone',
        lastSeenExcept: ((j['last_seen_except'] as List?) ?? const [])
            .map((e) => e.toString())
            .toList(),
      );
  PrivacySettings copyWith({
    String? lastSeen,
    String? onlineStatus,
    String? profilePhoto,
    bool? readReceipts,
    bool? phoneDiscoverable,
    bool? discoverable,
    String? phoneVisibility,
    String? phoneFindable,
    List<String>? lastSeenExcept,
  }) =>
      PrivacySettings(
        lastSeen: lastSeen ?? this.lastSeen,
        onlineStatus: onlineStatus ?? this.onlineStatus,
        profilePhoto: profilePhoto ?? this.profilePhoto,
        readReceipts: readReceipts ?? this.readReceipts,
        phoneDiscoverable: phoneDiscoverable ?? this.phoneDiscoverable,
        discoverable: discoverable ?? this.discoverable,
        phoneVisibility: phoneVisibility ?? this.phoneVisibility,
        phoneFindable: phoneFindable ?? this.phoneFindable,
        lastSeenExcept: lastSeenExcept ?? this.lastSeenExcept,
      );
}

/// A pending connection request (incoming or outgoing).
class ContactRequest {
  final String id;
  final PublicUser user;
  final String message;
  final String status;
  ContactRequest({required this.id, required this.user, this.message = '', this.status = 'pending'});
  factory ContactRequest.fromJson(Map<String, dynamic> j) => ContactRequest(
        id: j['id'] as String,
        user: PublicUser.fromJson((j['user'] as Map).cast<String, dynamic>()),
        message: (j['message'] as String?) ?? '',
        status: (j['status'] as String?) ?? 'pending',
      );
}

class Conversation {
  final String id;
  final String kind; // direct | group
  final String? title;
  final int unread;
  final String? lastBody;
  final String? lastSenderId;
  final String? lastMessageAt;
  final List<ChatMember> members;
  final bool pinned;
  final bool archived;
  final bool muted;
  final bool hasAvatar;

  /// What the last message *was*, so a captionless attachment can still be
  /// described. `lastKind` is the message type (text/sticker/poll/…),
  /// `lastFileKind` the cover file's type (image/video/audio/doc/…), and
  /// `lastAttachments` the album size.
  final String lastKind;
  final String lastFileKind;
  final int lastAttachments;
  final bool lastDeleted;

  /// Sequence of the last message, and how far anyone else has read. Together
  /// they say whether our own last message has landed and been seen.
  final int lastSeq;
  final int peerReadSeq;

  Conversation({
    required this.id,
    required this.kind,
    this.title,
    this.unread = 0,
    this.lastBody,
    this.lastSenderId,
    this.lastMessageAt,
    this.members = const [],
    this.pinned = false,
    this.archived = false,
    this.muted = false,
    this.hasAvatar = false,
    this.lastKind = '',
    this.lastFileKind = '',
    this.lastAttachments = 0,
    this.lastDeleted = false,
    this.lastSeq = 0,
    this.peerReadSeq = 0,
  });

  factory Conversation.fromJson(Map<String, dynamic> j) => Conversation(
        id: j['id'] as String,
        kind: (j['kind'] as String?) ?? 'direct',
        title: j['title'] as String?,
        unread: (j['unread'] as num?)?.toInt() ?? 0,
        lastBody: j['last_body'] as String?,
        lastSenderId: j['last_sender_id'] as String?,
        lastMessageAt: j['last_message_at'] as String?,
        // Absent on a server older than this field — the empty defaults fall
        // back to body-only previews rather than throwing.
        lastKind: (j['last_kind'] as String?) ?? '',
        lastFileKind: (j['last_file_kind'] as String?) ?? '',
        lastAttachments: (j['last_attachments'] as num?)?.toInt() ?? 0,
        lastDeleted: (j['last_deleted'] as bool?) ?? false,
        lastSeq: (j['last_seq'] as num?)?.toInt() ?? 0,
        peerReadSeq: (j['peer_read_seq'] as num?)?.toInt() ?? 0,
        members: ((j['members'] as List?) ?? const [])
            .map((e) => ChatMember.fromJson(e as Map<String, dynamic>))
            .toList(),
        pinned: (j['pinned'] as bool?) ?? false,
        archived: (j['archived'] as bool?) ?? false,
        muted: (j['muted'] as bool?) ?? false,
        hasAvatar: (j['has_avatar'] as bool?) ?? false,
      );

  ChatMember? other(String myId) {
    final others = members.where((m) => m.id != myId).toList();
    return others.isEmpty ? null : others.first;
  }

  bool get isGroup => kind == 'group';

  /// For a 1:1 chat, whether the other member is currently online.
  bool peerOnline(String myId) => other(myId)?.online ?? false;

  bool get isSaved => kind == 'saved';

  String displayTitle(String myId) {
    if (kind == 'saved') return 'Saved Messages';
    if (kind == 'group') return (title?.isNotEmpty ?? false) ? title! : 'Group chat';
    return other(myId)?.name ?? 'Chat';
  }

  String get initial {
    final t = title ?? (members.isNotEmpty ? members.first.name : '?');
    return t.isNotEmpty ? t[0].toUpperCase() : '?';
  }
}

class Attachment {
  final String id;
  final String name;
  final int sizeBytes;
  final FileKind kind;

  /// Video length in seconds, 0 when unknown — an older server omits the field,
  /// and the transcode worker only probes it for video. Drives the duration
  /// badge; callers must treat 0 as "don't show" rather than "0:00".
  final double durationS;
  /// Presigned poster URL supplied inline by the server (video attachments).
  ///
  /// When present the thumbnail paints with NO extra round trip. Without it a
  /// poster costs a resolve call per tile, which left channel feeds showing
  /// black play-badge placeholders for seconds. Null on an older server, or
  /// before the transcode worker has produced one — the widget then falls back
  /// to resolving the scoped poster endpoint.
  final String? posterUrl;
  Attachment({required this.id, required this.name, required this.sizeBytes, required this.kind, this.durationS = 0, this.posterUrl});
  bool get isImage => kind == FileKind.image;
  bool get isAudio => kind == FileKind.audio;
  bool get isVideo => kind == FileKind.video;

  /// mm:ss (or h:mm:ss past an hour); null when there is no duration to show.
  String? get durationLabel {
    if (durationS <= 0) return null;
    final t = durationS.round();
    final h = t ~/ 3600, m = (t % 3600) ~/ 60, s = t % 60;
    final ss = s.toString().padLeft(2, '0');
    return h > 0 ? '$h:${m.toString().padLeft(2, '0')}:$ss' : '$m:$ss';
  }

  factory Attachment.fromJson(Map<String, dynamic> j) => Attachment(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? 'file',
        sizeBytes: (j['size_bytes'] as num?)?.toInt() ?? 0,
        kind: _kindFrom((j['kind'] as String?) ?? 'other'),
        durationS: (j['duration_s'] as num?)?.toDouble() ?? 0,
        posterUrl: j['poster_url'] as String?,
      );

  /// Parses an album: prefers the `attachments` array; falls back to wrapping a
  /// single legacy `attachment` object so old servers still render.
  static List<Attachment> listFrom(dynamic attachments, dynamic single) {
    if (attachments is List) {
      return attachments
          .whereType<Map>()
          .map((e) => Attachment.fromJson(e.cast<String, dynamic>()))
          .toList();
    }
    if (single is Map) return [Attachment.fromJson(single.cast<String, dynamic>())];
    return const [];
  }
}

class Message {
  final String id;
  final String conversationId;
  final String? senderId;
  final int seq;
  final String body;
  final String? fileId;
  final Attachment? attachment;
  final List<Attachment> attachments;
  final String? createdAt;
  final String? replyToId;
  final ReplyPreview? replyTo;
  final ForwardInfo? forwardFrom;
  final String? editedAt;
  final bool isDeleted;
  final List<Reaction> reactions;
  final String kind; // text | location | poll | contact
  final Map<String, dynamic>? meta; // type-specific payload
  final PollState? poll; // live tally for poll messages

  Message({
    required this.id,
    required this.conversationId,
    this.senderId,
    required this.seq,
    required this.body,
    this.fileId,
    this.attachment,
    this.attachments = const [],
    this.createdAt,
    this.replyToId,
    this.replyTo,
    this.forwardFrom,
    this.editedAt,
    this.isDeleted = false,
    this.reactions = const [],
    this.kind = 'text',
    this.meta,
    this.poll,
  });

  bool get isEdited => editedAt != null;
  bool get isForwarded => forwardFrom != null;

  /// First attachment, preferring the album list, else the legacy single.
  Attachment? get firstAttachment => attachments.isNotEmpty ? attachments.first : attachment;

  /// True when this message carries a multi-file album (render as a grid).
  bool get isAlbum => attachments.length > 1;

  factory Message.fromJson(Map<String, dynamic> j) => Message(
        id: j['id'] as String,
        conversationId: (j['conversation_id'] as String?) ?? '',
        senderId: j['sender_id'] as String?,
        seq: (j['seq'] as num?)?.toInt() ?? 0,
        body: (j['body'] as String?) ?? '',
        fileId: j['file_id'] as String?,
        attachment: j['attachment'] != null ? Attachment.fromJson(j['attachment'] as Map<String, dynamic>) : null,
        attachments: Attachment.listFrom(j['attachments'], j['attachment']),
        createdAt: j['created_at'] as String?,
        replyToId: j['reply_to_id'] as String?,
        replyTo: j['reply_to'] != null ? ReplyPreview.fromJson(j['reply_to'] as Map<String, dynamic>) : null,
        forwardFrom: j['forward_from'] != null ? ForwardInfo.fromJson(j['forward_from'] as Map<String, dynamic>) : null,
        editedAt: j['edited_at'] as String?,
        isDeleted: j['is_deleted'] == true,
        reactions: Reaction.listFrom(j['reactions']),
        kind: (j['kind'] as String?) ?? 'text',
        meta: (j['meta'] as Map?)?.cast<String, dynamic>(),
        poll: j['poll'] != null ? PollState.fromJson((j['poll'] as Map).cast<String, dynamic>()) : null,
      );

  Message copyWith({
    String? body,
    String? editedAt,
    bool? isDeleted,
    List<Reaction>? reactions,
    PollState? poll,
  }) =>
      Message(
        id: id,
        conversationId: conversationId,
        senderId: senderId,
        seq: seq,
        body: body ?? this.body,
        fileId: isDeleted == true ? null : fileId,
        attachment: isDeleted == true ? null : attachment,
        attachments: isDeleted == true ? const [] : attachments,
        createdAt: createdAt,
        replyToId: replyToId,
        replyTo: replyTo,
        forwardFrom: forwardFrom,
        editedAt: editedAt ?? this.editedAt,
        isDeleted: isDeleted ?? this.isDeleted,
        reactions: reactions ?? this.reactions,
        kind: kind,
        meta: meta,
        poll: poll ?? this.poll,
      );
}

/// One channel invite link. `expired` and `usedUp` are computed by the SERVER,
/// not re-derived here — a handset with a wrong clock would otherwise disagree
/// with the API about whether a link still works, and show a live link as dead
/// (or worse, a dead one as live).
class ChannelInvite {
  final String token;
  final String url;

  /// 0 = unlimited.
  final int maxUses;
  final int uses;

  /// null = never expires.
  final DateTime? expiresAt;
  final DateTime? createdAt;
  final String? creator;
  final bool expired;
  final bool usedUp;

  /// Optional label, so an admin can tell three links apart at a glance.
  final String name;

  /// Joiners through THIS link are queued for admin review, independently of
  /// the channel-wide join-approval switch.
  final bool approveNewMembers;

  const ChannelInvite({
    required this.token,
    required this.url,
    this.maxUses = 0,
    this.uses = 0,
    this.expiresAt,
    this.createdAt,
    this.creator,
    this.expired = false,
    this.usedUp = false,
    this.name = '',
    this.approveNewMembers = false,
  });

  /// True for the channel's permanent link — no expiry, no member cap. This is
  /// the one the profile shares by default, shown in its own card.
  bool get isPrimary => maxUses == 0 && expiresAt == null;

  /// A link that can no longer admit anyone, for either reason.
  bool get isDead => expired || usedUp;

  /// "3 of 10 used · expires 12 Aug" — the two limits in one line, omitting
  /// whichever is not set rather than printing "unlimited · never".
  String get summary {
    final parts = <String>[
      if (maxUses > 0) '$uses of $maxUses used' else '$uses joined',
      if (expiresAt != null) (expired ? 'expired' : 'expires ${_shortDate(expiresAt!)}'),
    ];
    return parts.join('  ·  ');
  }

  static String _shortDate(DateTime d) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return '${d.day} ${months[d.month - 1]}';
  }

  factory ChannelInvite.fromJson(Map<String, dynamic> j) => ChannelInvite(
        token: (j['token'] as String?) ?? '',
        url: (j['url'] as String?) ?? '',
        maxUses: (j['max_uses'] as num?)?.toInt() ?? 0,
        uses: (j['uses'] as num?)?.toInt() ?? 0,
        expiresAt: j['expires_at'] == null ? null : DateTime.tryParse(j['expires_at'] as String)?.toLocal(),
        createdAt: j['created_at'] == null ? null : DateTime.tryParse(j['created_at'] as String)?.toLocal(),
        creator: j['creator'] as String?,
        expired: (j['expired'] as bool?) ?? false,
        usedUp: (j['used_up'] as bool?) ?? false,
        name: (j['name'] as String?) ?? '',
        approveNewMembers: (j['approve_new_members'] as bool?) ?? false,
      );
}

class Channel {
  final String id;
  final String ownerId;
  final String? handle;
  final String title;
  final String about;
  final String visibility; // public | private
  final int subscribers;
  final bool subscribed;
  final bool hasAvatar;
  final bool hasBanner;
  final bool muted; // caller has muted this channel's push notifications
  final bool archived; // caller has archived this channel (hidden from main list)

  /// Caller keeps this channel at the top of their list. Theirs alone — one
  /// subscriber's ordering says nothing about anyone else's.
  final bool pinned;

  final int unread; // posts since the caller last opened (My Channels badge)
  final String? avatarVersion; // content hash — cache-busts the avatar URL
  final int autoDeleteSeconds; // 0 = off; posts auto-purged after this window
  final bool joinApproval; // public channels: subscribing needs admin approval
  final bool commentsEnabled; // channel-wide comments switch
  final bool restrictSharing; // subscribers can't save/forward/share media
  final String myRole; // '', owner, admin, subscriber — caller's role
  final int pendingRequests; // admins: count of pending join requests

  Channel({
    required this.id,
    required this.ownerId,
    this.handle,
    required this.title,
    this.about = '',
    required this.visibility,
    this.subscribers = 0,
    this.subscribed = false,
    this.hasAvatar = false,
    this.hasBanner = false,
    this.muted = false,
    this.archived = false,
    this.pinned = false,
    this.unread = 0,
    this.avatarVersion,
    this.autoDeleteSeconds = 0,
    this.joinApproval = false,
    this.commentsEnabled = true,
    this.restrictSharing = false,
    this.myRole = '',
    this.pendingRequests = 0,
  });

  bool get isPublic => visibility == 'public';

  Channel copyWith({
    bool? subscribed,
    bool? muted,
    bool? archived,
    bool? pinned,
    int? subscribers,
    bool? joinApproval,
    bool? commentsEnabled,
    bool? restrictSharing,
    int? autoDeleteSeconds,
    int? pendingRequests,
  }) =>
      Channel(
        id: id,
        ownerId: ownerId,
        handle: handle,
        title: title,
        about: about,
        visibility: visibility,
        subscribers: subscribers ?? this.subscribers,
        subscribed: subscribed ?? this.subscribed,
        hasAvatar: hasAvatar,
        hasBanner: hasBanner,
        muted: muted ?? this.muted,
        archived: archived ?? this.archived,
        pinned: pinned ?? this.pinned,
        avatarVersion: avatarVersion,
        autoDeleteSeconds: autoDeleteSeconds ?? this.autoDeleteSeconds,
        joinApproval: joinApproval ?? this.joinApproval,
        commentsEnabled: commentsEnabled ?? this.commentsEnabled,
        restrictSharing: restrictSharing ?? this.restrictSharing,
        myRole: myRole,
        pendingRequests: pendingRequests ?? this.pendingRequests,
      );

  factory Channel.fromJson(Map<String, dynamic> j) => Channel(
        id: j['id'] as String,
        ownerId: (j['owner_id'] as String?) ?? '',
        handle: j['handle'] as String?,
        title: (j['title'] as String?) ?? '',
        about: (j['about'] as String?) ?? '',
        visibility: (j['visibility'] as String?) ?? 'public',
        subscribers: (j['subscribers'] as num?)?.toInt() ?? 0,
        subscribed: (j['subscribed'] as bool?) ?? false,
        hasAvatar: (j['has_avatar'] as bool?) ?? false,
        hasBanner: (j['has_banner'] as bool?) ?? false,
        muted: (j['muted'] as bool?) ?? false,
        archived: (j['archived'] as bool?) ?? false,
        pinned: (j['pinned'] as bool?) ?? false,
        unread: (j['unread'] as num?)?.toInt() ?? 0,
        avatarVersion: j['avatar_version'] as String?,
        autoDeleteSeconds: (j['auto_delete_seconds'] as num?)?.toInt() ?? 0,
        joinApproval: (j['join_approval'] as bool?) ?? false,
        commentsEnabled: (j['comments_enabled'] as bool?) ?? true,
        restrictSharing: (j['restrict_sharing'] as bool?) ?? false,
        myRole: (j['role'] as String?) ?? '',
        pendingRequests: (j['pending_requests'] as num?)?.toInt() ?? 0,
      );
}

/// Outcome of joining a channel via an invite link/token.
///
/// Either the caller is now a subscriber ([channel] set → open it), or the
/// channel is approval-gated and a join request was queued for the admin
/// ([pending] true → show "request sent"). Distinguishing the two is what keeps
/// an approval-gated join from being mis-read as a channel: the server answers a
/// pending join with `202 {"status":"requested"}` (no `id`), and blindly parsing
/// that as a [Channel] used to throw / yield an id-less channel the app then
/// failed to open — surfacing as "channel not found" while the admin had in fact
/// received the request.
class ChannelJoinResult {
  final Channel? channel;
  final bool pending;
  const ChannelJoinResult.joined(this.channel) : pending = false;
  const ChannelJoinResult.requested()
      : channel = null,
        pending = true;
}

class ChannelPost {
  final String id;
  final String channelId;
  final String? authorId;
  final int seq;
  final String body;
  final String? fileId;
  final Attachment? attachment;
  final List<Attachment> attachments;
  final int views;
  final int shares;
  final int comments;
  final bool pinned;
  final String? createdAt;
  final List<Reaction> reactions;
  final String kind; // text | file | location | poll | contact
  final Map<String, dynamic>? meta; // type-specific payload
  final PollState? poll; // live tally for poll posts

  ChannelPost({
    required this.id,
    required this.channelId,
    this.authorId,
    required this.seq,
    required this.body,
    this.fileId,
    this.attachment,
    this.attachments = const [],
    this.views = 0,
    this.shares = 0,
    this.comments = 0,
    this.pinned = false,
    this.createdAt,
    this.reactions = const [],
    this.kind = 'text',
    this.meta,
    this.poll,
  });

  /// First attachment, preferring the album list, else the legacy single.
  Attachment? get firstAttachment => attachments.isNotEmpty ? attachments.first : attachment;

  /// True when this post carries a multi-file album (render as a grid).
  bool get isAlbum => attachments.length > 1;

  factory ChannelPost.fromJson(Map<String, dynamic> j) => ChannelPost(
        id: j['id'] as String,
        channelId: (j['channel_id'] as String?) ?? '',
        authorId: j['author_id'] as String?,
        seq: (j['seq'] as num?)?.toInt() ?? 0,
        body: (j['body'] as String?) ?? '',
        fileId: j['file_id'] as String?,
        attachment: j['attachment'] != null ? Attachment.fromJson(j['attachment'] as Map<String, dynamic>) : null,
        attachments: Attachment.listFrom(j['attachments'], j['attachment']),
        views: (j['views'] as num?)?.toInt() ?? 0,
        shares: (j['shares'] as num?)?.toInt() ?? 0,
        comments: (j['comments'] as num?)?.toInt() ?? 0,
        pinned: (j['pinned'] as bool?) ?? false,
        createdAt: j['created_at'] as String?,
        reactions: Reaction.listFrom(j['reactions']),
        kind: (j['kind'] as String?) ?? 'text',
        meta: (j['meta'] as Map?)?.cast<String, dynamic>(),
        poll: j['poll'] != null ? PollState.fromJson((j['poll'] as Map).cast<String, dynamic>()) : null,
      );

  ChannelPost copyWith({List<Reaction>? reactions, int? shares, bool? pinned, PollState? poll, String? body}) => ChannelPost(
        id: id,
        channelId: channelId,
        authorId: authorId,
        seq: seq,
        body: body ?? this.body,
        fileId: fileId,
        attachment: attachment,
        attachments: attachments,
        views: views,
        shares: shares ?? this.shares,
        comments: comments,
        pinned: pinned ?? this.pinned,
        createdAt: createdAt,
        reactions: reactions ?? this.reactions,
        kind: kind,
        meta: meta,
        poll: poll ?? this.poll,
      );
}

/// Live poll tally for a poll post: per-option vote counts, total, my choice.
class PollState {
  final Map<int, int> tally; // option index → votes
  final int total;
  final int? myVote;
  PollState({this.tally = const {}, this.total = 0, this.myVote});
  factory PollState.fromJson(Map<String, dynamic> j) {
    final raw = (j['tally'] as Map?)?.cast<String, dynamic>() ?? const {};
    final t = <int, int>{};
    raw.forEach((k, v) => t[int.tryParse(k) ?? -1] = (v as num).toInt());
    return PollState(
      tally: t,
      total: (j['total'] as num?)?.toInt() ?? 0,
      myVote: (j['my_vote'] as num?)?.toInt(),
    );
  }
  int votesFor(int option) => tally[option] ?? 0;
}

/// A comment on a channel post.
class PostComment {
  final String id;
  final String body;
  final String authorName;
  final String? authorUsername;
  final String? authorId;
  final String? createdAt;
  PostComment({required this.id, required this.body, this.authorName = '', this.authorUsername, this.authorId, this.createdAt});
  factory PostComment.fromJson(Map<String, dynamic> j) {
    final a = (j['author'] as Map?)?.cast<String, dynamic>() ?? const {};
    return PostComment(
      id: j['id'] as String,
      body: (j['body'] as String?) ?? '',
      authorName: (a['name'] as String?) ?? '',
      authorUsername: a['username'] as String?,
      authorId: a['id'] as String?,
      createdAt: j['created_at'] as String?,
    );
  }
  String get initial => authorName.isNotEmpty ? authorName[0].toUpperCase() : '?';
}

/// A channel post queued to publish at a future time.
class ScheduledPost {
  final String id;
  final String body;
  final String? scheduledAt;
  final String status;
  ScheduledPost({required this.id, this.body = '', this.scheduledAt, this.status = 'pending'});
  factory ScheduledPost.fromJson(Map<String, dynamic> j) => ScheduledPost(
        id: j['id'] as String,
        body: (j['body'] as String?) ?? '',
        scheduledAt: j['scheduled_at'] as String?,
        status: (j['status'] as String?) ?? 'pending',
      );
}

String formatBytes(int bytes) {
  if (bytes < 0) return 'Unlimited';
  if (bytes == 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  var i = 0;
  double v = bytes.toDouble();
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return '${v >= 100 || i == 0 ? v.round() : v.toStringAsFixed(1)} ${units[i]}';
}

/// One item in a user's story (an ephemeral photo/video, 24h expiry).
class StoryItem {
  final String id;
  final String kind; // image | video
  final String caption;
  final String? createdAt;
  final bool seen;

  /// Whether the VIEWER may delete this story, as decided by the server.
  /// Not the same as "is this my ring": a channel story is authored by an admin
  /// but rings under the channel, so the admin who posted it must still be able
  /// to take it down. Defaults false so an older server hides the control
  /// rather than showing one that 404s.
  final bool canDelete;
  StoryItem({required this.id, required this.kind, this.caption = '', this.createdAt, this.seen = false, this.canDelete = false});
  bool get isVideo => kind == 'video';
  factory StoryItem.fromJson(Map<String, dynamic> j) => StoryItem(
        id: j['id'] as String,
        kind: (j['kind'] as String?) ?? 'image',
        caption: (j['caption'] as String?) ?? '',
        createdAt: j['created_at'] as String?,
        seen: (j['seen'] as bool?) ?? false,
        canDelete: (j['can_delete'] as bool?) ?? false,
      );
}

/// One sticker in the caller's personal pack. [fileId] is the image, served by
/// the usual authed file route — a sticker is an ordinary owned file that has
/// been marked sendable as a sticker.
class StickerItem {
  final String id;
  final String fileId;
  final String emoji;

  /// The stored file name, which is how the format is known. Animated stickers
  /// are Lottie JSON — a fraction of the size of the same frame as a GIF — and
  /// JSON handed to an image widget draws nothing at all.
  final String name;
  const StickerItem({required this.id, required this.fileId, this.emoji = '', this.name = ''});

  bool get isLottie => name.toLowerCase().endsWith('.json');

  factory StickerItem.fromJson(Map<String, dynamic> j) => StickerItem(
        id: j['id'] as String,
        fileId: j['file_id'] as String,
        emoji: (j['emoji'] as String?) ?? '',
        name: (j['name'] as String?) ?? '',
      );
}

/// A pack in the sticker catalogue.
///
/// [preview] is the handful the browse row draws; [itemCount] is how many the
/// pack actually holds, so the row can say "40 stickers" without shipping forty.
class StickerPack {
  final String id;
  final String slug;
  final String title;

  /// Who made it and under what terms. Carried on the pack rather than kept in
  /// a document, because every set worth seeding is licensed on credit.
  final String author;
  final String licence;
  final int itemCount;
  final int installs;
  final bool installed;
  final List<StickerItem> preview;

  const StickerPack({
    required this.id,
    required this.slug,
    required this.title,
    this.author = '',
    this.licence = '',
    this.itemCount = 0,
    this.installs = 0,
    this.installed = false,
    this.preview = const [],
  });

  factory StickerPack.fromJson(Map<String, dynamic> j) => StickerPack(
        id: j['id'] as String,
        slug: (j['slug'] as String?) ?? '',
        title: (j['title'] as String?) ?? 'Stickers',
        author: (j['author'] as String?) ?? '',
        licence: (j['licence'] as String?) ?? '',
        itemCount: (j['item_count'] as num?)?.toInt() ?? 0,
        installs: (j['installs'] as num?)?.toInt() ?? 0,
        installed: (j['installed'] as bool?) ?? false,
        preview: ((j['preview'] as List?) ?? const [])
            .whereType<Map>()
            .map((e) => StickerItem.fromJson(e.cast<String, dynamic>()))
            .toList(),
      );

  StickerPack copyWith({bool? installed}) => StickerPack(
        id: id,
        slug: slug,
        title: title,
        author: author,
        licence: licence,
        itemCount: itemCount,
        installs: installs,
        installed: installed ?? this.installed,
        preview: preview,
      );
}

/// An installed pack and the stickers it contributes to the picker.
class InstalledStickerPack {
  final String id;
  final String title;
  final List<StickerItem> stickers;
  const InstalledStickerPack({required this.id, required this.title, this.stickers = const []});

  factory InstalledStickerPack.fromJson(Map<String, dynamic> j) => InstalledStickerPack(
        id: j['id'] as String,
        title: (j['title'] as String?) ?? 'Stickers',
        stickers: ((j['stickers'] as List?) ?? const [])
            .whereType<Map>()
            .map((e) => StickerItem.fromJson(e.cast<String, dynamic>()))
            .toList(),
      );
}

/// A user's stories, grouped for the stories bar + viewer.
class StoryGroup {
  final String authorId;
  final String authorName;

  /// The author's @handle when the server sends one. Nullable + absent-tolerant.
  final String? authorUsername;
  final bool hasAvatar;
  final bool isSelf;
  final bool allSeen;

  /// Set when this ring belongs to a CHANNEL rather than a person. The avatar
  /// then comes from the channel, not from authorId — which is the posting
  /// admin and must not be shown to subscribers.
  final String? channelId;
  final bool isChannel;

  /// Set when the ring belongs to a GROUP. The group row wears it, the same way
  /// a channel ring wears the channel.
  final String? conversationId;
  final bool isGroup;
  final List<StoryItem> items;
  StoryGroup({
    required this.authorId,
    required this.authorName,
    this.authorUsername,
    this.hasAvatar = false,
    this.isSelf = false,
    this.allSeen = false,
    this.channelId,
    this.isChannel = false,
    this.conversationId,
    this.isGroup = false,
    this.items = const [],
  });
  factory StoryGroup.fromJson(Map<String, dynamic> j) => StoryGroup(
        authorId: j['author_id'] as String,
        authorName: (j['author_name'] as String?) ?? '',
        authorUsername: j['author_username'] as String?,
        hasAvatar: (j['has_avatar'] as bool?) ?? false,
        isSelf: (j['is_self'] as bool?) ?? false,
        allSeen: (j['all_seen'] as bool?) ?? false,
        channelId: j['channel_id'] as String?,
        isChannel: (j['is_channel'] as bool?) ?? false,
        conversationId: j['conversation_id'] as String?,
        isGroup: (j['is_group'] as bool?) ?? false,
        items: ((j['items'] as List?) ?? const [])
            .map((e) => StoryItem.fromJson((e as Map).cast<String, dynamic>()))
            .toList(),
      );
}

// ── Marketplace + ByteCoin wallet ──────────────────────────────────────────

/// The caller's own store (management surface: token + share URL included).
class Store {
  final String id;
  final String name;
  final String description;
  final bool hasAvatar;
  final bool hasCover;
  final String token;
  final String url;
  Store({
    required this.id,
    required this.name,
    this.description = '',
    this.hasAvatar = false,
    this.hasCover = false,
    this.token = '',
    this.url = '',
  });
  factory Store.fromJson(Map<String, dynamic> j) => Store(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? '',
        description: (j['description'] as String?) ?? '',
        hasAvatar: (j['has_avatar'] as bool?) ?? false,
        hasCover: (j['has_cover'] as bool?) ?? false,
        token: (j['token'] as String?) ?? '',
        url: (j['url'] as String?) ?? '',
      );
}

/// One listed item (file or folder) as either surface sees it.
class StoreItemView {
  final String id;
  final String title;
  final String description;
  final int priceCoins;
  final bool active;
  final int salesCount;
  final String kind; // file kind, or 'folder'
  final int sizeBytes;
  final bool hasPoster;
  StoreItemView({
    required this.id,
    required this.title,
    this.description = '',
    required this.priceCoins,
    this.active = true,
    this.salesCount = 0,
    this.kind = 'file',
    this.sizeBytes = 0,
    this.hasPoster = false,
  });
  bool get isFolder => kind == 'folder';
  factory StoreItemView.fromJson(Map<String, dynamic> j) => StoreItemView(
        id: j['id'] as String,
        title: (j['title'] as String?) ?? '',
        description: (j['description'] as String?) ?? '',
        priceCoins: (j['price_coins'] as num?)?.toInt() ?? 0,
        active: (j['active'] as bool?) ?? true,
        salesCount: (j['sales_count'] as num?)?.toInt() ?? 0,
        kind: (j['kind'] as String?) ?? 'file',
        sizeBytes: (j['size_bytes'] as num?)?.toInt() ?? 0,
        hasPoster: (j['has_poster'] as bool?) ?? false,
      );
}

/// GET /v1/market/me/store: my store + my items + sales stats.
class MyStore {
  final Store store;
  final List<StoreItemView> items;
  final int orders;
  final int earnedCoins;
  MyStore({required this.store, this.items = const [], this.orders = 0, this.earnedCoins = 0});
  factory MyStore.fromJson(Map<String, dynamic> j) {
    final stats = (j['stats'] as Map?)?.cast<String, dynamic>() ?? const {};
    return MyStore(
      store: Store.fromJson((j['store'] as Map).cast<String, dynamic>()),
      items: ((j['items'] as List?) ?? const [])
          .map((e) => StoreItemView.fromJson((e as Map).cast<String, dynamic>()))
          .toList(),
      orders: (stats['orders'] as num?)?.toInt() ?? 0,
      earnedCoins: (stats['earned_coins'] as num?)?.toInt() ?? 0,
    );
  }
}

/// A storefront opened by token (public surface — no owner secrets).
class MarketStoreView {
  final String id;
  final String name;
  final String description;
  final bool hasAvatar;
  final bool hasCover;
  final String ownerName;

  /// The seller's @handle when the storefront payload carries one. Nullable —
  /// the public store JSON may only have the (guarded) owner name.
  final String? ownerUsername;
  final int itemCount;
  final String token;
  final List<StoreItemView> items;
  MarketStoreView({
    required this.id,
    required this.name,
    this.description = '',
    this.hasAvatar = false,
    this.hasCover = false,
    this.ownerName = '',
    this.ownerUsername,
    this.itemCount = 0,
    required this.token,
    this.items = const [],
  });
  factory MarketStoreView.fromJson(Map<String, dynamic> j) {
    final s = (j['store'] as Map).cast<String, dynamic>();
    return MarketStoreView(
      id: s['id'] as String,
      name: (s['name'] as String?) ?? '',
      description: (s['description'] as String?) ?? '',
      hasAvatar: (s['has_avatar'] as bool?) ?? false,
      hasCover: (s['has_cover'] as bool?) ?? false,
      ownerName: (s['owner_name'] as String?) ?? '',
      ownerUsername: s['owner_username'] as String?,
      itemCount: (s['item_count'] as num?)?.toInt() ?? 0,
      token: (s['token'] as String?) ?? '',
      items: ((j['items'] as List?) ?? const [])
          .map((e) => StoreItemView.fromJson((e as Map).cast<String, dynamic>()))
          .toList(),
    );
  }
}

/// A store the user opened via link (the Marketplace tab's "Unlocked" list).
class UnlockedStore {
  final String id;
  final String name;
  final bool hasAvatar;
  final bool hasCover;
  final String token;
  UnlockedStore({required this.id, required this.name, this.hasAvatar = false, this.hasCover = false, required this.token});
  factory UnlockedStore.fromJson(Map<String, dynamic> j) => UnlockedStore(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? '',
        hasAvatar: (j['has_avatar'] as bool?) ?? false,
        hasCover: (j['has_cover'] as bool?) ?? false,
        token: (j['token'] as String?) ?? '',
      );
}

/// GET /v1/wallet. 1 INR = 2 coins, fixed server-side.
class Wallet {
  final int balance;

  /// Promotional coins (ad rewards, referral bonuses): spendable in any store,
  /// never withdrawable.
  final int bonusBalance;

  /// What the user can actually spend right now (0 while a refund clawback
  /// holds the real balance negative).
  final int spendableCoins;
  final int totalEarned;
  final int totalSpent;
  final int pendingWithdrawalCoins;

  /// Only SALE EARNINGS cash out (purchased coins are spend-only) — this is
  /// the server-computed amount currently eligible for withdrawal.
  final int withdrawableCoins;
  final int minWithdrawalCoins;
  final int coinsPerInr;
  final bool canWithdraw;
  Wallet({
    this.balance = 0,
    this.bonusBalance = 0,
    this.spendableCoins = 0,
    this.totalEarned = 0,
    this.totalSpent = 0,
    this.pendingWithdrawalCoins = 0,
    this.withdrawableCoins = 0,
    this.minWithdrawalCoins = 1000,
    this.coinsPerInr = 2,
    this.canWithdraw = false,
  });
  bool get inDebt => balance < 0;
  factory Wallet.fromJson(Map<String, dynamic> j) => Wallet(
        balance: (j['balance'] as num?)?.toInt() ?? 0,
        bonusBalance: (j['bonus_balance'] as num?)?.toInt() ?? 0,
        // Older servers don't send it: fall back to the real balance so the
        // buy flow never under-reports what the user can spend.
        spendableCoins: (j['spendable_coins'] as num?)?.toInt() ??
            ((j['balance'] as num?)?.toInt() ?? 0),
        totalEarned: (j['total_earned'] as num?)?.toInt() ?? 0,
        totalSpent: (j['total_spent'] as num?)?.toInt() ?? 0,
        pendingWithdrawalCoins: (j['pending_withdrawal_coins'] as num?)?.toInt() ?? 0,
        withdrawableCoins: (j['withdrawable_coins'] as num?)?.toInt() ?? 0,
        minWithdrawalCoins: (j['min_withdrawal_coins'] as num?)?.toInt() ?? 1000,
        coinsPerInr: (j['coins_per_inr'] as num?)?.toInt() ?? 2,
        canWithdraw: (j['can_withdraw'] as bool?) ?? false,
      );
}

/// One signed wallet mutation (append-only server ledger).
class CoinLedgerEntry {
  final int id;
  final int delta;
  final String kind;
  final String? createdAt;
  CoinLedgerEntry({required this.id, required this.delta, required this.kind, this.createdAt});
  factory CoinLedgerEntry.fromJson(Map<String, dynamic> j) => CoinLedgerEntry(
        id: (j['id'] as num).toInt(),
        delta: (j['delta'] as num?)?.toInt() ?? 0,
        kind: (j['kind'] as String?) ?? '',
        createdAt: j['created_at'] as String?,
      );
}

/// A sellable coin pack (server-truth catalog; price_inr is in PAISE).
class CoinPack {
  final String productId;
  final int coins;
  final int priceInrPaise;
  CoinPack({required this.productId, required this.coins, required this.priceInrPaise});
  String get fallbackPrice => '₹${priceInrPaise ~/ 100}';
  factory CoinPack.fromJson(Map<String, dynamic> j) => CoinPack(
        productId: j['product_id'] as String,
        coins: (j['coins'] as num?)?.toInt() ?? 0,
        priceInrPaise: (j['price_inr'] as num?)?.toInt() ?? 0,
      );
}

/// POST /v1/market/items/{id}/buy response.
class PurchaseReceipt {
  final String orderId;
  final String itemTitle;
  final int priceCoins;
  final int balance;
  final String? deliveredFolderId;
  final List<String> fileIds;
  PurchaseReceipt({
    required this.orderId,
    required this.itemTitle,
    required this.priceCoins,
    required this.balance,
    this.deliveredFolderId,
    this.fileIds = const [],
  });
  factory PurchaseReceipt.fromJson(Map<String, dynamic> j) {
    final o = (j['order'] as Map).cast<String, dynamic>();
    return PurchaseReceipt(
      orderId: o['id'] as String,
      itemTitle: (o['item_title'] as String?) ?? '',
      priceCoins: (o['price_coins'] as num?)?.toInt() ?? 0,
      balance: (j['balance'] as num?)?.toInt() ?? 0,
      deliveredFolderId: j['delivered_folder_id'] as String?,
      fileIds: ((j['file_ids'] as List?) ?? const []).map((e) => e as String).toList(),
    );
  }
}

/// A delivered file inside a purchase (for "open what I bought").
class PurchasedFile {
  final String id;
  final String name;
  final String kind;
  final int sizeBytes;
  PurchasedFile({required this.id, required this.name, this.kind = 'other', this.sizeBytes = 0});
  factory PurchasedFile.fromJson(Map<String, dynamic> j) => PurchasedFile(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? '',
        kind: (j['kind'] as String?) ?? 'other',
        sizeBytes: (j['size_bytes'] as num?)?.toInt() ?? 0,
      );
}

/// One of my purchases (GET /v1/market/purchases).
class MarketOrderItem {
  final String id;
  final String itemId;
  final String itemTitle;
  final int priceCoins;
  final String storeName;
  final String storeToken;
  final String? deliveredFolderId;
  final List<PurchasedFile> files;
  final String? createdAt;
  MarketOrderItem({
    required this.id,
    required this.itemId,
    required this.itemTitle,
    required this.priceCoins,
    this.storeName = '',
    this.storeToken = '',
    this.deliveredFolderId,
    this.files = const [],
    this.createdAt,
  });
  factory MarketOrderItem.fromJson(Map<String, dynamic> j) => MarketOrderItem(
        id: j['id'] as String,
        itemId: (j['item_id'] as String?) ?? '',
        itemTitle: (j['item_title'] as String?) ?? '',
        priceCoins: (j['price_coins'] as num?)?.toInt() ?? 0,
        storeName: (j['store_name'] as String?) ?? '',
        storeToken: (j['store_token'] as String?) ?? '',
        deliveredFolderId: j['delivered_folder_id'] as String?,
        files: ((j['files'] as List?) ?? const [])
            .map((e) => PurchasedFile.fromJson((e as Map).cast<String, dynamic>()))
            .toList(),
        createdAt: j['created_at'] as String?,
      );
}

/// One sale of mine (GET /v1/market/me/store/orders).
class StoreSale {
  final String id;
  final String itemTitle;
  final int priceCoins;
  final int sellerCoins;
  final int feeCoins;
  final String buyerName;

  /// The buyer's @handle when the sales payload carries one. Nullable +
  /// absent-tolerant.
  final String? buyerUsername;
  final String? createdAt;
  StoreSale({
    required this.id,
    required this.itemTitle,
    required this.priceCoins,
    required this.sellerCoins,
    required this.feeCoins,
    this.buyerName = '',
    this.buyerUsername,
    this.createdAt,
  });
  factory StoreSale.fromJson(Map<String, dynamic> j) => StoreSale(
        id: j['id'] as String,
        itemTitle: (j['item_title'] as String?) ?? '',
        priceCoins: (j['price_coins'] as num?)?.toInt() ?? 0,
        sellerCoins: (j['seller_coins'] as num?)?.toInt() ?? 0,
        feeCoins: (j['fee_coins'] as num?)?.toInt() ?? 0,
        buyerName: (j['buyer_name'] as String?) ?? '',
        buyerUsername: j['buyer_username'] as String?,
        createdAt: j['created_at'] as String?,
      );
}

/// GET /v1/earn/status — Watch & Earn + Refer & Earn state.
class EarnStatus {
  final bool enabled;
  final int rewardPerAd;
  final int dailyCap;
  final int watchedToday;
  final int coinsToday;
  final int nextReward;
  final int milestoneEvery;
  final int milestoneBonus;
  final int streakDays;
  final int streakMaxBonus;
  final int adCoinsTotal;
  final DateTime? dayResetsAt;
  final ReferralEarn referral;

  EarnStatus({
    this.enabled = false,
    this.rewardPerAd = 0,
    this.dailyCap = 0,
    this.watchedToday = 0,
    this.coinsToday = 0,
    this.nextReward = 0,
    this.milestoneEvery = 0,
    this.milestoneBonus = 0,
    this.streakDays = 0,
    this.streakMaxBonus = 0,
    this.adCoinsTotal = 0,
    this.dayResetsAt,
    required this.referral,
  });

  int get remainingToday => (dailyCap - watchedToday).clamp(0, dailyCap);
  bool get capReached => watchedToday >= dailyCap;

  /// Ads left until the next milestone chest (0 when the NEXT ad is the chest).
  int get adsToMilestone {
    if (milestoneEvery <= 0) return -1;
    return milestoneEvery - 1 - (watchedToday % milestoneEvery);
  }

  factory EarnStatus.fromJson(Map<String, dynamic> j) => EarnStatus(
        enabled: (j['enabled'] as bool?) ?? false,
        rewardPerAd: (j['reward_per_ad'] as num?)?.toInt() ?? 0,
        dailyCap: (j['daily_cap'] as num?)?.toInt() ?? 0,
        watchedToday: (j['watched_today'] as num?)?.toInt() ?? 0,
        coinsToday: (j['coins_today'] as num?)?.toInt() ?? 0,
        nextReward: (j['next_reward'] as num?)?.toInt() ?? 0,
        milestoneEvery: (j['milestone_every'] as num?)?.toInt() ?? 0,
        milestoneBonus: (j['milestone_bonus'] as num?)?.toInt() ?? 0,
        streakDays: (j['streak_days'] as num?)?.toInt() ?? 0,
        streakMaxBonus: (j['streak_max_bonus'] as num?)?.toInt() ?? 0,
        adCoinsTotal: (j['ad_coins_total'] as num?)?.toInt() ?? 0,
        dayResetsAt: DateTime.tryParse((j['day_resets_at'] as String?) ?? ''),
        referral: ReferralEarn.fromJson(
            ((j['referral'] as Map?) ?? const {}).cast<String, dynamic>()),
      );
}

/// The Refer & Earn half of the earn status.
class ReferralEarn {
  final String code;
  final int inviteeCoins;
  final int inviterCoins;
  final int feePct;
  final int packPct;
  final int invited;
  final int commission;
  final int bonusEarned;
  final String shareUrl;

  ReferralEarn({
    this.code = '',
    this.inviteeCoins = 0,
    this.inviterCoins = 0,
    this.feePct = 0,
    this.packPct = 0,
    this.invited = 0,
    this.commission = 0,
    this.bonusEarned = 0,
    this.shareUrl = '',
  });

  int get totalEarned => commission + bonusEarned;

  factory ReferralEarn.fromJson(Map<String, dynamic> j) => ReferralEarn(
        code: (j['code'] as String?) ?? '',
        inviteeCoins: (j['invitee_coins'] as num?)?.toInt() ?? 0,
        inviterCoins: (j['inviter_coins'] as num?)?.toInt() ?? 0,
        feePct: (j['fee_pct'] as num?)?.toInt() ?? 0,
        packPct: (j['pack_pct'] as num?)?.toInt() ?? 0,
        invited: (j['invited'] as num?)?.toInt() ?? 0,
        commission: (j['commission'] as num?)?.toInt() ?? 0,
        bonusEarned: (j['bonus_earned'] as num?)?.toInt() ?? 0,
        shareUrl: (j['share_url'] as String?) ?? '',
      );
}

/// A crypto withdrawal request (hold-at-request; reject refunds).
class Withdrawal {
  final String id;
  final int amountCoins;
  final String cryptoAddress;
  final String cryptoNetwork;
  final String status; // pending | paid | rejected
  final String? adminNote;
  final String? createdAt;
  final String? decidedAt;
  Withdrawal({
    required this.id,
    required this.amountCoins,
    required this.cryptoAddress,
    required this.cryptoNetwork,
    required this.status,
    this.adminNote,
    this.createdAt,
    this.decidedAt,
  });
  factory Withdrawal.fromJson(Map<String, dynamic> j) => Withdrawal(
        id: j['id'] as String,
        amountCoins: (j['amount_coins'] as num?)?.toInt() ?? 0,
        cryptoAddress: (j['crypto_address'] as String?) ?? '',
        cryptoNetwork: (j['crypto_network'] as String?) ?? '',
        status: (j['status'] as String?) ?? 'pending',
        adminNote: j['admin_note'] as String?,
        createdAt: j['created_at'] as String?,
        decidedAt: j['decided_at'] as String?,
      );
}
