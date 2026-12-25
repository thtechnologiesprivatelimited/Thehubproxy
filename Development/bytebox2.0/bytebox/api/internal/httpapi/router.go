// Package httpapi wires the chi router. Handlers stay thin on the Deps struct;
// domain logic lives in the feature packages.
package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/httprate"
	"github.com/google/uuid"
	"github.com/hibiken/asynq"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/auth"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/blobstore"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/email"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/ingest"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/msg91widget"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/notify"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/push"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/realtime"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/revenuecat"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/store"
)

type Deps struct {
	Log             *slog.Logger
	Pool            *pgxpool.Pool
	St              *store.Store
	JWT             *auth.Manager
	OTP             *auth.OTPService
	Social          *auth.SocialVerifier
	MSG91Widget     *msg91widget.Verifier // verifies MSG91 OTP-widget access tokens (phone auth)
	Blobs           blobstore.Store
	Tasks           *asynq.Client
	Push            *push.Sender       // nil when FCM is not configured
	Notify          *notify.Dispatcher // admin notification-campaign delivery
	Email           *email.Sender      // transactional email (verification codes)
	RT              *realtime.Hub      // WebSocket fan-out hub (chat + channels)
	RC              *revenuecat.Client // RevenueCat REST (server-authoritative entitlement reads)
	RCWebhookToken  string             // Bearer secret RevenueCat sends on webhook deliveries
	InternalToken   string
	BotToken        string       // X-Bot-Token secret for the /bot ingest surface
	TeraboxJobs     *ingest.Repo // TeraBox ingest job ledger (nil disables /bot)
	PublicWebURL    string
	PublicAPIURL    string
	MediaPublicBase string
	// Redirect large downloads/playback to presigned R2 URLs (bytes bypass the box).
	PresignDownloads bool
	PreviewSeconds   int
	Origins          []string

	// Mobile app version gate (GET /v1/version).
	AppMinBuild      int
	AppLatestBuild   int
	AppLatestName    string
	AppStoreURL      string
	AppUpdateMessage string

	// Group / channel member caps (0 = unlimited).
	MaxGroupMembers   int
	MaxChannelMembers int

	// Channels every account is auto-subscribed to on session issuance (the
	// official content channel). Empty = disabled.
	AutoJoinChannels []uuid.UUID

	// Phones exempt from AutoJoinChannels (store-review / demo accounts). Keyed
	// on the normalised phone so it applies even before the account exists.
	AutoJoinExcludePhones map[string]bool

	// Throttle for the webhook-silence canary (touched only by the hourly
	// sweeper goroutine — see checkWebhookFreshness).
	lastWebhookAlert time.Time
}

func NewRouter(d Deps) http.Handler {
	// Route client→server WebSocket frames (typing) through the API layer, which
	// holds the store for membership-checked fan-out.
	if d.RT != nil {
		d.RT.SetInboundHandler(d.handleRealtimeInbound)
	}

	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(middleware.RealIP)
	r.Use(middleware.Recoverer)
	// No global request timeout: uploads and video streaming are legitimately
	// long-lived and a fixed handler deadline would 500/cut them mid-transfer.
	// Slowloris is covered by the server's ReadHeaderTimeout.
	r.Use(corsMiddleware(d.Origins))

	r.Get("/readyz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ready"})
	})
	r.Get("/healthz", func(w http.ResponseWriter, req *http.Request) {
		ctx, cancel := context.WithTimeout(req.Context(), 500*time.Millisecond)
		defer cancel()
		if err := d.Pool.Ping(ctx); err != nil {
			d.Log.Warn("healthz: db ping failed", "err", err)
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "degraded", "db": "down"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "db": "up"})
	})
	r.Get("/", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"service": "bytebox-api"})
	})

	r.Route("/v1", func(r chi.Router) {
		// ── Public: auth + plans + public share resolution ──────────────────
		r.Route("/auth", func(r chi.Router) {
			r.With(httprate.LimitByIP(20, time.Hour)).Post("/register", d.handleRegister)
			r.With(httprate.LimitByIP(30, time.Hour)).Post("/login", d.handleLogin)
			r.With(httprate.LimitByIP(10, time.Hour)).Post("/otp/request", d.handleOTPRequest)
			r.With(httprate.LimitByIP(30, time.Hour)).Post("/otp/verify", d.handleOTPVerify)
			r.With(httprate.LimitByIP(30, time.Hour)).Post("/msg91/verify", d.handleMSG91Verify)
			r.With(httprate.LimitByIP(30, time.Hour)).Post("/google", d.handleGoogle)
			r.With(httprate.LimitByIP(30, time.Hour)).Post("/apple", d.handleApple)
			r.Post("/refresh", d.handleRefresh)
			r.Post("/logout", d.handleLogout)
		})

		r.Get("/plans", d.handleListPlans)

		// Public client runtime config (no auth): ad kill-switch + frequency caps.
		r.Get("/config", d.handleConfig)

		// Public app-version gate (no auth): clients call this at boot to learn
		// the minimum supported build and force-update when too old.
		r.Get("/version", d.handleVersion)

		// Public notification banner images (no auth): FCM fetches the image
		// server-side, so it must be reachable without a bearer token.
		r.Get("/notify-media/{name}", d.handleNotifyMedia)

		// Public avatar image (low-sensitivity; served without auth so <img> tags
		// and cached image loaders don't need a bearer header).
		r.Get("/users/{id}/avatar", d.handleUserAvatar)
		// Channel/group images are public too (shown in lists by cached loaders).
		r.Get("/channels/{id}/avatar", d.handleChannelAvatar)
		r.Get("/channels/{id}/banner", d.handleChannelBanner)
		r.Get("/conversations/{id}/avatar", d.handleGroupAvatar)

		// Public share view (no auth). Save-to-ByteBox is on the authed surface.
		r.Get("/shares/{token}", d.handleViewShare)
		r.Get("/shares/{token}/teaser", d.handleShareTeaser) // public teaser clip
		r.Head("/shares/{token}/teaser", d.handleShareTeaser)
		r.Get("/shares/{token}/poster", d.handleSharePoster) // public poster image
		r.Head("/shares/{token}/poster", d.handleSharePoster)

		// Public post thumbnail for PUBLIC channels only, so FCM can fetch the
		// big-picture image on a new-content push (Google's fetcher cannot send
		// an Authorization header). SQL enforces visibility = 'public'; the file
		// bytes remain on the authed /channels/{id}/files/{fileId} route.
		r.Get("/channels/{id}/posts/{postId}/poster", d.handlePublicChannelPostPoster)
		r.Head("/channels/{id}/posts/{postId}/poster", d.handlePublicChannelPostPoster)
		// Public full-video stream. Rate-limited per IP: on R2 this 302-redirects to
		// a presigned URL so a playback session hits us once (then streams from R2),
		// making a modest per-IP cap safe against token-scraping bandwidth abuse.
		r.With(httprate.LimitByIP(60, time.Minute)).Get("/shares/{token}/stream", d.handleShareStream)
		r.With(httprate.LimitByIP(60, time.Minute)).Head("/shares/{token}/stream", d.handleShareStream)

		// AdMob rewarded-ad SSV callback (Google-signed; the ONLY path that
		// credits Watch & Earn coins). Public by contract; rate-limited to
		// blunt junk floods — real callbacks are far below this.
		r.With(httprate.LimitByIP(120, time.Minute)).Get("/ads/ssv", d.handleEarnSSV)

		// Public storefront: the token is the whole gate (link-only stores, no
		// directory). Rate-limited like the share surface.
		r.With(httprate.LimitByIP(60, time.Minute)).Get("/market/stores/{token}", d.handlePublicStoreView)
		r.Get("/market/stores/{token}/avatar", d.handleStoreAvatar)
		r.Get("/market/stores/{token}/cover", d.handleStoreCover)
		r.With(httprate.LimitByIP(120, time.Minute)).Get("/market/stores/{token}/items/{itemId}/poster", d.handleStoreItemPoster)

		// ── Bot ingest surface (X-Bot-Token). Mounted only when the shared bot
		// secret is configured, so the ingest surface is truly off until then.
		if d.BotToken != "" && d.TeraboxJobs != nil {
			r.Route("/bot", func(r chi.Router) {
				r.Use(d.botAuth)
				r.Post("/ingest/terabox", d.handleIngestTerabox)    // link in -> {job_id} or cached share_url
				r.Get("/ingest/jobs/{id}", d.handleIngestJobStatus) // polling fallback
			})
		}

		// ── Authenticated surface ───────────────────────────────────────────
		r.Group(func(r chi.Router) {
			r.Use(d.JWT.Authed)
			// First-party activity tracking (throttled per user) → DAU/retention.
			r.Use(d.trackActivity)

			r.Get("/me", d.handleMe)
			r.Patch("/me", d.handleUpdateMe)
			r.Delete("/me", d.handleDeleteAccount)              // permanent self-delete
			r.Get("/users/lookup", d.handleLookupUser)          // find a user by email/referral to start a chat
			r.Get("/users/search-phone", d.handleSearchByPhone) // find a user by phone number (privacy-gated)
			r.Get("/users/{id}/presence", d.handleUserPresence) // online / last-seen for chat headers
			r.Post("/me/push-bonus", d.handleClaimPushBonus) // one-time +5 GB for enabling notifications
			r.Post("/me/password", d.handleChangePassword)
			r.Post("/me/email/verify", d.handleVerifyEmail)                                            // confirm 6-digit email code
			r.With(httprate.LimitByIP(5, time.Hour)).Post("/me/email/resend", d.handleResendEmailCode) // re-send the code
			r.Post("/me/avatar", d.handleUploadAvatar)
			r.Post("/me/avatar/remove", d.handleRemoveAvatar)
			r.Get("/me/privacy", d.handleGetPrivacy)
			r.Put("/me/privacy", d.handleUpdatePrivacy)
			r.Get("/me/notification-prefs", d.handleGetNotificationPrefs) // retention push opt-out
			r.Put("/me/notification-prefs", d.handleUpdateNotificationPrefs)
			// Per-user storage breakdown (one GROUP BY, so clients do not have to
			// download every file row to total it themselves).
			r.Get("/me/storage", d.handleMyStorage)
			r.Get("/me/sessions", d.handleListSessions)
			r.Delete("/me/sessions/{id}", d.handleRevokeSession)
			r.Post("/me/sessions/revoke_all", d.handleRevokeAllSessions)

			// Browse (static segments registered before /files/{id}).
			r.Get("/files", d.handleListFiles)
			r.Get("/files/recent", d.handleRecentFiles)
			r.Get("/files/starred", d.handleStarredFiles)
			r.Get("/files/media", d.handleMediaFiles)
			r.Get("/files/trash", d.handleTrash)
			r.Post("/files/trash/empty", d.handleEmptyTrash)
			r.Get("/files/search", d.handleSearchFiles)
			r.Get("/files/duplicates", d.handleDuplicateFiles)
			r.Get("/search/global", d.handleGlobalSearch) // unified search: users/messages/channel-posts/public-channels
			r.Get("/search/media", d.handleSearchMedia)   // search bar Media/Files/Music/Voice/Links tabs
			r.Get("/files/{id}", d.handleGetFile)
			r.Get("/files/{id}/content", d.handleFileContent) // download / stream (range)
			r.Head("/files/{id}/content", d.handleFileContent)
			r.Get("/files/{id}/stream", d.handleFileStream) // transcoded playback copy
			r.Head("/files/{id}/stream", d.handleFileStream)
			r.Get("/files/{id}/poster", d.handleFilePoster) // video thumbnail
			r.Head("/files/{id}/poster", d.handleFilePoster)
			// Small preview for ANY file that can have one: serves the video
			// poster, or builds and caches an image thumbnail on first request so
			// clients never download a full photo to draw an icon.
			r.Get("/files/{id}/thumb", d.handleFileThumb)
			r.Head("/files/{id}/thumb", d.handleFileThumb)
			r.Put("/files/{id}/subtitle", d.handleUploadSubtitle) // user-uploaded .srt/.vtt captions
			r.Get("/files/{id}/subtitle", d.handleGetSubtitle)
			r.Delete("/files/{id}/subtitle", d.handleDeleteSubtitle)
			r.Patch("/files/{id}/star", d.handleStarFile)
			r.Patch("/files/{id}", d.handleUpdateFile)               // rename / move
			r.Post("/files/{id}/copy", d.handleCopyFile)             // zero-copy duplicate
			r.Post("/files/{id}/restore", d.handleRestoreFile)       // out of recycle bin
			r.Delete("/files/{id}/backup", d.handleRemoveFromBackup) // remove from permanent backup vault
			r.Delete("/files/{id}", d.handleDeleteFile)              // ?permanent=1 to purge

			r.Get("/folders", d.handleListFolders)
			r.Post("/folders", d.handleCreateFolder)
			r.Patch("/folders/{id}", d.handleUpdateFolder)         // rename / move
			r.Post("/folders/{id}/restore", d.handleRestoreFolder) // out of recycle bin
			r.Delete("/folders/{id}", d.handleDeleteFolder)

			// Notifications inbox (FCM push is delivery; these rows are history).
			r.Get("/notifications", d.handleListNotifications)
			r.Get("/notifications/unread", d.handleNotificationsUnread)
			r.Post("/notifications/read_all", d.handleMarkAllNotificationsRead)
			r.Delete("/notifications", d.handleClearNotifications) // clear the whole inbox
			r.Patch("/notifications/{id}/read", d.handleMarkNotificationRead)
			r.Delete("/notifications/{id}", d.handleDeleteNotification)

			// Referrals
			r.Get("/referrals", d.handleReferralStats)

			// Contacts + block list (load-bearing for presence privacy + trust & safety).
			r.Get("/contacts", d.handleListContacts)
			r.Post("/contacts", d.handleAddContact)
			r.Post("/contacts/match", d.handleMatchContacts)         // device phone-book sync
			r.Get("/contacts/requests", d.handleListContactRequests) // ?direction=incoming|outgoing
			r.Post("/contacts/requests", d.handleSendContactRequest)
			r.Post("/contacts/requests/{id}/accept", d.handleAcceptContactRequest)
			r.Post("/contacts/requests/{id}/reject", d.handleRejectContactRequest)
			r.Delete("/contacts/requests/{id}", d.handleCancelContactRequest)
			r.Delete("/contacts/{id}", d.handleRemoveContact)
			r.Get("/blocks", d.handleListBlocks)
			r.Post("/blocks", d.handleAddBlock)
			r.Delete("/blocks/{id}", d.handleRemoveBlock)

			// User discovery + trust & safety.
			r.Get("/users/search", d.handleSearchUsers)
			r.Get("/users/suggested", d.handleSuggestedUsers)
			r.Get("/users/check-username", d.handleCheckUsername)    // live availability while typing
			r.Get("/users/{id}/mutual-groups", d.handleMutualGroups) // groups in common (user profile)
			r.Get("/users/{id}", d.handleGetUserProfile)             // resolve a scanned QR (user id) → profile
			r.Post("/reports", d.handleReportUser)

			// Realtime feed (chat + channel posts) over WebSocket (JWT via header).
			r.Get("/ws", d.handleWS)

			// Group management: invite links + member/role admin.
			r.Post("/conversations/join", d.handleJoinGroupByInvite)
			r.Post("/conversations/{id}/invites", d.handleCreateGroupInvite)
			r.Post("/conversations/{id}/members", d.handleAddGroupMember)
			r.Delete("/conversations/{id}/members/{userId}", d.handleRemoveGroupMember)
			r.Post("/conversations/{id}/members/{userId}/role", d.handleSetGroupMemberRole)
			r.Post("/conversations/{id}/avatar", d.handleUploadGroupAvatar)

			// Chat: 1:1 + group conversations.
			r.Get("/conversations", d.handleListConversations)
			r.Post("/conversations", d.handleCreateConversation)
			r.Post("/conversations/saved", d.handleSavedConversation)             // Telegram-style Saved Messages (self-chat)
			r.Delete("/conversations/{id}", d.handleDeleteConversation)           // delete chat (group owner, or either party in a 1:1)
			r.Post("/conversations/{id}/clear", d.handleClearConversationHistory) // Telegram "Clear history"
			// Ephemeral stories (24h photo/video, visible to contacts).
			// Personal stickers: an owned image marked sendable as a sticker.
			r.Get("/stickers", d.handleListStickers)
			r.Post("/stickers", d.handleAddSticker)
			r.Delete("/stickers/{id}", d.handleDeleteSticker)
			// Sticker PACKS: the catalogue, and what the caller has installed.
			// Pinning a channel is the caller's own ordering, like pinning a chat.
			r.Post("/channels/{id}/pin", d.handlePinChannel)
			r.Delete("/channels/{id}/pin", d.handleUnpinChannel)
			r.Get("/sticker-packs", d.handleListStickerPacks)
			r.Get("/sticker-packs/installed", d.handleListInstalledPackStickers)
			r.Get("/sticker-packs/sticker/{fileId}", d.handleStickerContent)
			r.Get("/sticker-packs/{id}", d.handleGetStickerPack)
			r.Post("/sticker-packs/{id}/install", d.handleInstallStickerPack)
			r.Delete("/sticker-packs/{id}/install", d.handleUninstallStickerPack)
			r.Post("/stories", d.handleCreateStory)
			r.Get("/stories", d.handleListStories)
			r.Get("/stories/{id}/media", d.handleStoryMedia)
			r.Post("/stories/{id}/view", d.handleViewStory)
			r.Delete("/stories/{id}", d.handleDeleteStory)
			r.Get("/stories/{id}/viewers", d.handleStoryViewers)

			r.Get("/conversations/{id}/messages", d.handleGetMessages)
			r.Get("/conversations/{id}/shared", d.handleConversationShared) // group profile tabs: media|files|audio|links|polls
			r.Post("/conversations/{id}/messages", d.handleSendMessage)
			r.Patch("/conversations/{id}/messages/{messageId}", d.handleEditMessage)
			r.Delete("/conversations/{id}/messages/{messageId}", d.handleDeleteMessage)
			r.Post("/conversations/{id}/messages/{messageId}/live", d.handleUpdateLiveLocation) // live-location pin move / stop
			r.Post("/conversations/{id}/messages/{messageId}/react", d.handleReactMessage)
			r.Post("/conversations/{id}/messages/{messageId}/vote", d.handleVoteMessagePoll) // poll message vote
			r.Post("/conversations/{id}/messages/{messageId}/pin", d.handlePinMessage)
			r.Delete("/conversations/{id}/messages/{messageId}/pin", d.handlePinMessage)
			r.Post("/conversations/{id}/forward", d.handleForwardMessage)
			r.Get("/conversations/{id}/pins", d.handleListPins)
			r.Get("/conversations/{id}/messages/search", d.handleSearchConversationMessages) // in-chat search
			r.Post("/conversations/{id}/pin", d.handlePinConversation)                       // pin chat in the list
			r.Delete("/conversations/{id}/pin", d.handleUnpinConversation)
			r.Post("/conversations/{id}/archive", d.handleArchiveConversation)
			r.Delete("/conversations/{id}/archive", d.handleUnarchiveConversation)
			r.Post("/conversations/{id}/read", d.handleMarkConversationRead)
			r.Post("/conversations/{id}/mute", d.handleMuteConversation)          // DM/group push mute (profile)
			r.Get("/conversations/{id}/media", d.handleConversationMedia)         // shared media (profile Media tab)
			r.Get("/conversations/{id}/files/{fileId}", d.handleConversationFile) // attachment (membership-authorized)
			r.Head("/conversations/{id}/files/{fileId}", d.handleConversationFile)
			r.Get("/conversations/{id}/files/{fileId}/poster", d.handleConversationFilePoster) // video thumbnail
			r.Head("/conversations/{id}/files/{fileId}/poster", d.handleConversationFilePoster)

			// Channels: broadcast, public/private.
			r.Get("/channels", d.handleListChannels)
			r.Post("/channels", d.handleCreateChannel)
			r.Get("/channels/check-handle", d.handleCheckChannelHandle) // live public-link availability
			r.Post("/channels/join", d.handleJoinChannelByInvite)       // join via invite token
			r.Get("/channels/{id}", d.handleGetChannel)
			r.Patch("/channels/{id}", d.handleUpdateChannel)  // set type/handle (create-early flow) — admin
			r.Delete("/channels/{id}", d.handleDeleteChannel) // owner deletes the channel
			r.Post("/channels/{id}/subscribe", d.handleSubscribeChannel)
			r.Post("/channels/{id}/unsubscribe", d.handleUnsubscribeChannel)        // leave channel (member)
			r.Get("/channels/{id}/invites", d.handleListChannelInvites)             // list invite links (invite perm)
			r.Post("/channels/{id}/invites", d.handleCreateChannelInvite)           // mint an invite link (admin)
			r.Post("/channels/{id}/invites/revoke", d.handleRevokeChannelInvite)    // revoke + regenerate (admin)
			r.Delete("/channels/{id}/invites/{token}", d.handleDeleteChannelInvite) // delete ONE link, mints nothing (invite perm)
			r.Get("/channels/{id}/members", d.handleListChannelMembers)             // list members + roles (viewer)
			r.Post("/channels/{id}/members", d.handleAddChannelMembers)             // directly add subscribers (admin)
			r.Post("/channels/{id}/read", d.handleMarkChannelRead)                  // clear unread badge (member)
			r.Post("/channels/{id}/posts/views", d.handleRecordPostViews)           // batch "these posts were seen"
			r.Post("/channels/{id}/mute", d.handleSetChannelMute)                   // mute/unmute notifications (member)
			r.Post("/channels/{id}/archive", d.handleSetChannelArchived)            // archive/unarchive for the caller
			r.Post("/channels/{id}/avatar", d.handleUploadChannelAvatar)
			r.Post("/channels/{id}/banner", d.handleUploadChannelBanner)
			r.Post("/channels/{id}/members/{userId}/role", d.handleSetChannelMemberRole) // promote/demote (owner)
			// F3 channel settings: moderation + permissions.
			r.Patch("/channels/{id}/settings", d.handleUpdateChannelSettings)              // join-approval / comments toggles (admin)
			r.Post("/channels/{id}/members/{userId}/perms", d.handleSetChannelAdminPerms)  // per-admin permission flags (owner)
			r.Post("/channels/{id}/transfer", d.handleTransferChannelOwnership)            // hand over ownership (owner)
			r.Delete("/channels/{id}/members/{userId}", d.handleRemoveChannelMember)       // remove without ban (members perm)
			r.Post("/channels/{id}/members/{userId}/ban", d.handleBanChannelMember)        // ban + remove (members perm)
			r.Delete("/channels/{id}/members/{userId}/ban", d.handleUnbanChannelMember)    // lift a ban (members perm)
			r.Get("/channels/{id}/bans", d.handleListChannelBans)                          // banned list (members perm)
			r.Get("/channels/{id}/requests", d.handleListJoinRequests)                     // pending join requests (members perm)
			r.Post("/channels/{id}/requests/{userId}/approve", d.handleApproveJoinRequest) // admit a requester
			r.Post("/channels/{id}/requests/{userId}/reject", d.handleRejectJoinRequest)   // decline a requester
			r.Post("/channels/{id}/report", d.handleReportChannel)                         // report a channel (any viewer)
			r.Get("/channels/{id}/posts", d.handleGetChannelPosts)
			r.Get("/channels/{id}/shared", d.handleChannelShared)            // profile tabs: media|files|audio|links|polls
			r.Get("/channels/{id}/stats", d.handleChannelStats)              // channel statistics (admin)
			r.Get("/channels/{id}/admin-log", d.handleChannelAdminLog)       // recent admin actions (admin)
			r.Get("/channels/{id}/posts/search", d.handleSearchChannelPosts) // search channel content
			r.Post("/channels/{id}/posts/schedule", d.handleSchedulePost)    // schedule a future post (admin)
			r.Get("/channels/{id}/posts/scheduled", d.handleListScheduledPosts)
			r.Delete("/channels/{id}/posts/scheduled/{schedId}", d.handleCancelScheduledPost)
			r.Post("/channels/{id}/posts", d.handleCreateChannelPost)
			r.Post("/channels/{id}/posts/{postId}/react", d.handleReactPost)
			r.Post("/channels/{id}/posts/{postId}/vote", d.handleVoteChannelPoll) // poll vote
			r.Post("/channels/{id}/posts/{postId}/pin", d.handlePinChannelPost)
			r.Delete("/channels/{id}/posts/{postId}/pin", d.handleUnpinChannelPost)
			r.Delete("/channels/{id}/posts/{postId}", d.handleDeleteChannelPost) // owner/admin delete a post
			r.Patch("/channels/{id}/posts/{postId}", d.handleEditChannelPost)    // owner/admin edit a post (≤15 min)
			r.Post("/channels/{id}/posts/{postId}/share", d.handleShareChannelPost)
			r.Get("/channels/{id}/posts/{postId}/comments", d.handleListComments)
			r.Post("/channels/{id}/posts/{postId}/comments", d.handleCreateComment)
			r.Delete("/channels/{id}/posts/{postId}/comments/{commentId}", d.handleDeleteComment)
			r.Get("/channels/{id}/files/{fileId}", d.handleChannelFile) // post attachment
			r.Head("/channels/{id}/files/{fileId}", d.handleChannelFile)
			r.Get("/channels/{id}/files/{fileId}/poster", d.handleChannelFilePoster) // video thumbnail
			r.Head("/channels/{id}/files/{fileId}/poster", d.handleChannelFilePoster)

			// Uploads: hash-first instant-upload probe + direct multipart upload
			// (content-addressed dedup + quota). Resumable tus lands in Phase 2.
			r.Post("/uploads/probe", d.handleUploadProbe)
			r.Post("/uploads/check-batch", d.handleCheckBatch) // incremental: skip already-backed-up files in one round-trip
			r.Post("/uploads/direct", d.handleDirectUpload)
			r.Post("/uploads/presign", d.handleUploadPresign) // direct-to-R2: hand back a presigned PUT URL (bytes bypass the box)
			r.Post("/uploads/commit", d.handleUploadCommit)   // finalise a presigned upload (verify hash → record blob + file)

			// Sharing
			r.Get("/shares", d.handleListShares)
			r.Post("/shares", d.handleCreateShare)
			r.Delete("/shares/{token}", d.handleRevokeShare)  // owner revokes a link
			r.Post("/shares/{token}/save", d.handleSaveShare) // the growth loop

			// Billing
			r.Post("/billing/razorpay/subscribe", d.handleRazorpaySubscribe)
			// Post-purchase reconcile. Body is ignored by design; state is
			// re-fetched server-side with the RevenueCat secret key.
			//
			// Per-user rate limited: every call fans out to RevenueCat REST, so
			// one scripted user could exhaust the RC API quota and stall
			// everyone's post-purchase grants. 10/min comfortably covers the
			// app's 6-attempt post-purchase poll plus launch/resume reconciles.
			r.With(httprate.Limit(10, time.Minute, httprate.WithKeyFuncs(
				func(req *http.Request) (string, error) {
					if uid, ok := userID(req); ok {
						return uid.String(), nil
					}
					return httprate.KeyByIP(req)
				}))).Post("/billing/revenuecat/sync", d.handleRevenueCatSync)

			// Marketplace: my store (one per user, so no {id} on this surface).
			r.Get("/market/me/store", d.handleMyStore)
			r.Post("/market/me/store", d.handleCreateStore)
			r.Patch("/market/me/store", d.handleUpdateStore)
			r.Post("/market/me/store/avatar", d.handleUploadStoreAvatar)
			r.Post("/market/me/store/cover", d.handleUploadStoreCover)
			r.Post("/market/me/store/items", d.handleCreateStoreItem)
			r.Get("/market/me/store/orders", d.handleStoreSales)
			r.Patch("/market/items/{id}", d.handleUpdateStoreItem)
			r.Delete("/market/items/{id}", d.handleDeleteStoreItem)
			r.Post("/market/items/{id}/buy", d.handleBuyItem) // the money moment
			r.Post("/market/stores/{token}/unlock", d.handleUnlockStore)
			r.Get("/market/unlocked", d.handleListUnlockedStores)
			r.Get("/market/purchases", d.handleMyPurchases)

			// Watch & Earn / Refer & Earn state for the earn screens.
			r.Get("/earn/status", d.handleEarnStatus)

			// ByteCoin wallet. Credits come ONLY from the RevenueCat webhook;
			// the client polls /wallet after a pack purchase.
			r.Get("/wallet", d.handleGetWallet)
			r.Get("/wallet/ledger", d.handleWalletLedger)
			r.Get("/wallet/packs", d.handleCoinPacks)
			r.Get("/wallet/withdrawals", d.handleListWithdrawals)
			r.Post("/wallet/withdrawals", d.handleCreateWithdrawal)

			// Push notifications: register this device's FCM token.
			r.Post("/devices", d.handleRegisterDevice)

			// First-party client analytics ingest (whitelisted, batched).
			r.Post("/events", d.handleIngestEvents)
		})

		// ── Admin surface (gated by INTERNAL_API_TOKEN, not JWT) ─────────────
		r.Route("/admin", func(r chi.Router) {
			r.Use(d.internalAuth)
			r.Get("/ping", d.handleAdminPing) // token validation for the admin SPA

			r.Post("/notify", d.handleAdminNotify) // legacy one-shot broadcast (kept)

			// Force-update / version-gate config.
			r.Get("/app-config", d.handleGetAppConfig)
			r.Put("/app-config", d.handleUpdateAppConfig)

			// Recurring retention push: kill switch, cadence, quiet hours.
			r.Get("/retention", d.handleGetRetentionConfig)
			r.Put("/retention", d.handleUpdateRetentionConfig)

			// Backfill: re-queue videos left without a poster (blank thumbnail).
			r.Post("/videos/retranscode-missing", d.handleAdminRetranscodeMissing)

			// Marketplace withdrawals (payout happens off-platform; this is the
			// ledger side: list what is owed, mark paid, or reject-and-refund).
			r.Get("/withdrawals", d.handleAdminListWithdrawals)
			r.Post("/withdrawals/{id}/paid", d.handleAdminMarkWithdrawalPaid)
			r.Post("/withdrawals/{id}/reject", d.handleAdminRejectWithdrawal)

			// Notification campaigns (compose / target / schedule / track).
			r.Get("/notifications", d.handleListCampaigns)
			r.Post("/notifications", d.handleCreateCampaign)
			r.Get("/notifications/audience", d.handleAudiencePreview)
			r.Get("/notifications/{id}", d.handleGetCampaign)
			r.Put("/notifications/{id}", d.handleUpdateCampaign)
			r.Delete("/notifications/{id}", d.handleDeleteCampaign)
			r.Post("/notifications/{id}/send", d.handleSendCampaign)
			r.Post("/notifications/{id}/resend", d.handleResendCampaign)

			// User picker for the "selected users" segment.
			r.Get("/users", d.handleAdminSearchUsers)

			// User management: list / detail / plan / status / delete. The static
			// /users/list is registered before /users/{id} so chi matches it first.
			r.Get("/users/list", d.handleAdminListUsers)
			r.Get("/users/{id}", d.handleAdminGetUser)
			r.Patch("/users/{id}/plan", d.handleAdminSetUserPlan)
			r.Patch("/users/{id}/status", d.handleAdminSetUserStatus)
			r.Delete("/users/{id}", d.handleAdminDeleteUser)

			// Notification banner upload → returns a public URL for the campaign.
			r.Post("/uploads/image", d.handleAdminUploadImage)

			// Analytics (first-party): rollup trends + live "right now" reads.
			r.Route("/analytics", func(r chi.Router) {
				r.Get("/overview", d.handleAnalyticsOverview)
				r.Get("/timeseries", d.handleAnalyticsTimeseries)
				r.Get("/storage", d.handleAnalyticsStorage)
				r.Get("/files", d.handleAnalyticsFiles)
				r.Get("/users/top", d.handleAnalyticsTopUsers)
				r.Get("/funnel", d.handleAnalyticsFunnel)
				r.Get("/upgrade-funnel", d.handleAnalyticsUpgradeFunnel)
				r.Get("/feature-adoption", d.handleAnalyticsFeatureAdoption)
				r.Get("/events", d.handleAnalyticsEvents)
				r.Get("/system", d.handleAnalyticsSystem)

				// Retention, notifications and the ad economy. These answer the
				// questions the storage-era endpoints above cannot: whether
				// anyone comes back, whether push reaches them, and which ad
				// placement actually earns.
				r.Get("/cohorts", d.handleAnalyticsCohorts)
				r.Get("/retention", d.handleAnalyticsRetention)
				r.Get("/push", d.handleAnalyticsPush)
				r.Get("/ads", d.handleAnalyticsAds)
				r.Get("/event-props", d.handleAnalyticsEventProps)
			})
		})
	})

	// Provider webhooks (signature-verified, not JWT).
	r.Post("/webhooks/razorpay", d.handleRazorpayWebhook)
	// RevenueCat is the grant authority for store purchases. Bearer-authed,
	// fail-closed. Registered for ALL environments in RevenueCat (not
	// PRODUCTION-only) because Play classifies licensed-tester purchases as
	// sandbox, and those are how a release gets verified before rollout.
	r.Post("/webhooks/revenuecat", d.handleRevenueCatWebhook)

	// Internal/admin bootstrap surface (gated by INTERNAL_API_TOKEN).
	r.Route("/internal", func(r chi.Router) {
		r.Use(d.internalAuth)
		r.Get("/stats", d.handleInternalStats)
	})

	return r
}

func (d *Deps) internalAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if d.InternalToken == "" || r.Header.Get("X-Internal-Token") != d.InternalToken {
			writeErr(w, http.StatusUnauthorized, "unauthorized", "internal token required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func corsMiddleware(origins []string) func(http.Handler) http.Handler {
	allow := map[string]bool{}
	for _, o := range origins {
		allow[o] = true
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if origin != "" && allow[origin] {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Vary", "Origin")
				w.Header().Set("Access-Control-Allow-Credentials", "true")
				w.Header().Set("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Authorization,Content-Type,X-Internal-Token")
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
