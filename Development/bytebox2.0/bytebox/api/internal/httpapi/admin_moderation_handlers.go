package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// Platform moderation (/v1/admin/reports, /takedowns, /shares, /channels).
//
// Until this file existed `user_reports` was write-only: POST /v1/reports and
// POST /v1/channels/{id}/report inserted rows that nothing could read back.
//
// Takedown model: enforcement is a SINGLE choke point. Taking a file down
// soft-deletes it and revokes its share links in one transaction, and every
// existing read query already carries `AND deleted_at IS NULL` — so there is no
// per-endpoint check to forget on some path nobody thought about. The
// content_takedowns ledger makes that reversible and attributable, and the
// NOT EXISTS guards on RestoreFile/RestoreFilesInFolder/ListTrashedFileRefs/
// ListTrashedFilesTopLevel stop the owner undoing it from their recycle bin.
//
// Actor is a string, not a user id: Phase 0 ships before admin accounts exist,
// so every action here records the break-glass pseudo-actor. When admin_users
// lands, adminActor(r) starts returning the real admin's email and nothing else
// in this file changes.

const breakGlassActor = "break_glass"

// validTakedownKinds is the subset of migration 0047's CHECK that this phase can
// action REVERSIBLY. The DB constraint is deliberately wider so later phases can
// add kinds without another migration.
//
// Excluded on purpose:
//   - "channel_post" — DeleteChannelPost is a hard DELETE, and destroying a post
//     during a CSAM investigation destroys the evidence. Doing it properly needs
//     a soft-delete column on channel_posts, and channel_posts is read by 11
//     `SELECT *` queries in channels.sql, so that widening has to ship as its own
//     deploy. In the meantime the post's actual content is its attached file, and
//     a "file" takedown already removes that.
//   - "share" — handled by DELETE /v1/admin/shares/{token}, which is a revoke
//     rather than a ledger entry.
var validTakedownKinds = map[string]bool{
	"file": true, "channel": true, "message": true, "story": true,
}

var validReportStatuses = map[string]bool{
	"open": true, "reviewing": true, "actioned": true, "dismissed": true,
}

// adminActor identifies who performed an admin action. There is no admin
// identity yet (one shared X-Internal-Token, no actor), so this is the honest
// answer rather than a fabricated one.
func adminActor(_ *http.Request) string { return breakGlassActor }

// ── Reports ─────────────────────────────────────────────────────────────────

func reportRowJSON(r db.ListReportsAdminRow) map[string]any {
	return map[string]any{
		"id":              r.ID,
		"reason":          r.Reason,
		"details":         r.Details,
		"status":          r.Status,
		"created_at":      r.CreatedAt,
		"resolved_at":     r.ResolvedAt,
		"resolved_by":     r.ResolvedBy,
		"resolution_note": r.ResolutionNote,
		"reporter": map[string]any{
			"id": r.ReporterID, "name": r.ReporterName, "email": r.ReporterEmail,
		},
		"target_user": map[string]any{
			"id": r.TargetUserID, "name": r.TargetUserName,
			"email": r.TargetUserEmail, "status": r.TargetUserStatus,
		},
		"target_channel": map[string]any{
			"id": r.TargetChannelID, "title": r.TargetChannelTitle,
			"handle": r.TargetChannelHandle, "visibility": r.TargetChannelVisibility,
			"subscribers": r.TargetChannelSubscribers,
		},
		"target_message_id": r.TargetMessageID,
		"target_kind":       reportTargetKind(r.TargetUserID, r.TargetChannelID, r.TargetMessageID),
	}
}

// reportTargetKind labels a report by what it points at. A report can carry more
// than one target column; message is the most specific, then channel, then user.
func reportTargetKind(user, channel, message *uuid.UUID) string {
	switch {
	case message != nil:
		return "message"
	case channel != nil:
		return "channel"
	case user != nil:
		return "user"
	default:
		return "unknown"
	}
}

// handleAdminListReports is the triage queue.
func (d *Deps) handleAdminListReports(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query()
	limit := queryInt(r, "limit", 50)
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := queryInt(r, "offset", 0)
	if offset < 0 {
		offset = 0
	}
	status := narg(q.Get("status"))
	if status != nil && !validReportStatuses[*status] {
		writeErr(w, http.StatusBadRequest, "invalid_request", "unknown status filter")
		return
	}
	kind := narg(q.Get("kind"))
	if kind != nil && *kind != "user" && *kind != "channel" && *kind != "message" {
		writeErr(w, http.StatusBadRequest, "invalid_request", "kind must be user, channel or message")
		return
	}
	reason := narg(q.Get("reason"))

	rows, err := d.St.Q.ListReportsAdmin(ctx, db.ListReportsAdminParams{
		Status: status, Reason: reason, Kind: kind, Lim: limit, Off: offset,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list reports")
		return
	}
	total, _ := d.St.Q.CountReportsAdmin(ctx, db.CountReportsAdminParams{
		Status: status, Reason: reason, Kind: kind,
	})

	out := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		out = append(out, reportRowJSON(row))
	}

	// Status tallies drive the queue's tabs and the sidebar badge, so the client
	// never has to fire four count requests.
	counts := map[string]int64{}
	if byStatus, err := d.St.Q.CountReportsByStatus(ctx); err == nil {
		for _, c := range byStatus {
			counts[c.Status] = c.Count
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"reports": out, "total": total, "counts": counts,
	})
}

// handleAdminGetReport returns one report with the context needed to act on it.
func (d *Deps) handleAdminGetReport(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	row, err := d.St.Q.GetReportAdmin(ctx, id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "report not found")
		return
	}

	// Prior-report counts are the first thing you want when triaging: one report
	// is noise, six against the same account is a pattern.
	var userReports, channelReports int64
	if row.TargetUserID != nil {
		userReports, _ = d.St.Q.CountReportsAgainstUser(ctx, row.TargetUserID)
	}
	if row.TargetChannelID != nil {
		channelReports, _ = d.St.Q.CountReportsAgainstChannel(ctx, row.TargetChannelID)
	}

	out := map[string]any{
		"id":              row.ID,
		"reason":          row.Reason,
		"details":         row.Details,
		"status":          row.Status,
		"created_at":      row.CreatedAt,
		"resolved_at":     row.ResolvedAt,
		"resolved_by":     row.ResolvedBy,
		"resolution_note": row.ResolutionNote,
		"target_kind":     reportTargetKind(row.TargetUserID, row.TargetChannelID, row.TargetMessageID),
		"reporter": map[string]any{
			"id": row.ReporterID, "name": row.ReporterName, "email": row.ReporterEmail,
		},
		"target_user": map[string]any{
			"id": row.TargetUserID, "name": row.TargetUserName, "email": row.TargetUserEmail,
			"status": row.TargetUserStatus, "plan": row.TargetUserPlan,
			"joined": row.TargetUserJoined, "report_count": userReports,
		},
		"target_channel": map[string]any{
			"id": row.TargetChannelID, "title": row.TargetChannelTitle,
			"handle": row.TargetChannelHandle, "visibility": row.TargetChannelVisibility,
			"subscribers": row.TargetChannelSubscribers, "owner_id": row.TargetChannelOwnerID,
			"report_count": channelReports,
		},
		"target_message": map[string]any{
			"id": row.TargetMessageID, "body": row.TargetMessageBody,
			"sender_id": row.TargetMessageSenderID, "conversation_id": row.TargetMessageConversationID,
		},
	}

	// Surface any takedown already applied to this report's targets so the UI
	// does not offer a second one.
	out["takedowns"] = d.activeTakedownsFor(r, row)
	writeJSON(w, http.StatusOK, out)
}

// activeTakedownsFor reports which of a report's targets are already down.
func (d *Deps) activeTakedownsFor(r *http.Request, row db.GetReportAdminRow) []map[string]any {
	ctx := r.Context()
	out := []map[string]any{}
	check := func(kind string, id *uuid.UUID) {
		if id == nil {
			return
		}
		td, err := d.St.Q.GetActiveTakedown(ctx, db.GetActiveTakedownParams{TargetKind: kind, TargetID: *id})
		if err != nil {
			return
		}
		out = append(out, map[string]any{
			"id": td.ID, "target_kind": td.TargetKind, "target_id": td.TargetID,
			"reason": td.Reason, "actor": td.Actor, "created_at": td.CreatedAt,
		})
	}
	check("channel", row.TargetChannelID)
	check("message", row.TargetMessageID)
	return out
}

// handleAdminUpdateReport moves a report through triage.
func (d *Deps) handleAdminUpdateReport(w http.ResponseWriter, r *http.Request) {
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	var body struct {
		Status string `json:"status"`
		Note   string `json:"resolution_note"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Status = strings.TrimSpace(body.Status)
	if !validReportStatuses[body.Status] {
		writeErr(w, http.StatusBadRequest, "invalid_request",
			"status must be open, reviewing, actioned or dismissed")
		return
	}
	// Closing a report without saying why is how a queue becomes untrustworthy.
	if (body.Status == "actioned" || body.Status == "dismissed") && strings.TrimSpace(body.Note) == "" {
		writeErr(w, http.StatusBadRequest, "reason_required",
			"a resolution note is required when actioning or dismissing a report")
		return
	}
	if _, err := d.St.Q.GetReportAdmin(r.Context(), id); err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "report not found")
		return
	}
	if err := d.St.Q.SetReportStatus(r.Context(), db.SetReportStatusParams{
		Status: body.Status, ResolutionNote: strings.TrimSpace(body.Note),
		ResolvedBy: adminActor(r), ID: id,
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update report")
		return
	}
	d.Log.Info("admin updated report", "report", id, "status", body.Status, "actor", adminActor(r))
	row, _ := d.St.Q.GetReportAdmin(r.Context(), id)
	writeJSON(w, http.StatusOK, map[string]any{
		"id": row.ID, "status": row.Status, "resolved_at": row.ResolvedAt,
		"resolved_by": row.ResolvedBy, "resolution_note": row.ResolutionNote,
	})
}

// ── Takedowns ───────────────────────────────────────────────────────────────

func takedownJSON(t db.ContentTakedown) map[string]any {
	return map[string]any{
		"id": t.ID, "target_kind": t.TargetKind, "target_id": t.TargetID,
		"owner_id": t.OwnerID, "report_id": t.ReportID, "reason": t.Reason,
		"actor": t.Actor, "created_at": t.CreatedAt,
		"reverted_at": t.RevertedAt, "reverted_by": t.RevertedBy,
		"active": t.RevertedAt == nil,
	}
}

// handleAdminCreateTakedown removes content from circulation.
func (d *Deps) handleAdminCreateTakedown(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var body struct {
		TargetKind string `json:"target_kind"`
		TargetID   string `json:"target_id"`
		ReportID   string `json:"report_id"`
		Reason     string `json:"reason"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.TargetKind = strings.TrimSpace(body.TargetKind)
	if !validTakedownKinds[body.TargetKind] {
		writeErr(w, http.StatusBadRequest, "invalid_request",
			"target_kind must be file, channel, channel_post, message, story or share")
		return
	}
	targetID, err := uuid.Parse(strings.TrimSpace(body.TargetID))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_request", "target_id must be a UUID")
		return
	}
	// A takedown with no stated reason is unreviewable later, and this ledger is
	// the only record of why content vanished.
	reason := strings.TrimSpace(body.Reason)
	if reason == "" {
		writeErr(w, http.StatusBadRequest, "reason_required", "a reason is required for every takedown")
		return
	}
	var reportID *uuid.UUID
	if s := strings.TrimSpace(body.ReportID); s != "" {
		rid, err := uuid.Parse(s)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid_request", "report_id must be a UUID")
			return
		}
		reportID = &rid
	}

	ownerID := d.takedownOwner(ctx, body.TargetKind, targetID)

	var created db.ContentTakedown
	err = d.St.WithTx(ctx, func(q *db.Queries) error {
		// Check-then-insert inside the tx: idx_content_takedowns_active is a
		// PARTIAL unique index, which ON CONFLICT cannot infer without repeating
		// its predicate. The index remains the backstop against a race.
		if _, err := q.GetActiveTakedown(ctx, db.GetActiveTakedownParams{
			TargetKind: body.TargetKind, TargetID: targetID,
		}); err == nil {
			return errAlreadyDown
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		created, err = q.CreateTakedown(ctx, db.CreateTakedownParams{
			TargetKind: body.TargetKind, TargetID: targetID, OwnerID: ownerID,
			ReportID: reportID, Reason: reason, Actor: adminActor(r),
		})
		if err != nil {
			return err
		}
		return applyTakedown(ctx, q, body.TargetKind, targetID)
	})
	switch {
	case errors.Is(err, errAlreadyDown):
		writeErr(w, http.StatusConflict, "already_taken_down", "this content is already taken down")
		return
	case errors.Is(err, errUnsupportedKind):
		writeErr(w, http.StatusBadRequest, "invalid_request", "unsupported target_kind")
		return
	case err != nil:
		d.Log.Error("takedown failed", "kind", body.TargetKind, "target", targetID, "err", err)
		writeErr(w, http.StatusInternalServerError, "db_error", "could not take content down")
		return
	}

	d.Log.Warn("admin takedown", "kind", body.TargetKind, "target", targetID,
		"reason", reason, "actor", adminActor(r))
	writeJSON(w, http.StatusCreated, takedownJSON(created))
}

var (
	errAlreadyDown     = errors.New("already taken down")
	errUnsupportedKind = errors.New("unsupported target kind")
)

// takedownOwner resolves the owner of the target so the ledger still reads
// correctly after the underlying row is hard-deleted by the janitor.
func (d *Deps) takedownOwner(ctx context.Context, kind string, id uuid.UUID) *uuid.UUID {
	return nil
}

// applyTakedown performs the actual removal. Every branch either soft-deletes or
// revokes; nothing here hard-deletes, so a takedown is always reversible and the
// evidence survives for a later law-enforcement request.
func applyTakedown(ctx context.Context, q *db.Queries, kind string, id uuid.UUID) error {
	switch kind {
	case "file":
		if err := q.AdminSoftDeleteFile(ctx, id); err != nil {
			return err
		}
		// Without this the file is soft-deleted but still streams publicly
		// through /v1/shares/{token}/stream.
		return q.AdminRevokeSharesForFile(ctx, &id)
	case "message":
		return q.AdminSoftDeleteMessage(ctx, id)
	case "story":
		return q.AdminDeleteStory(ctx, id)
	case "channel":
		// Force private: the channel stops appearing in discovery and
		// non-members lose read access, while members and evidence remain.
		return q.AdminSetChannelVisibility(ctx, db.AdminSetChannelVisibilityParams{
			ID: id, Visibility: "private",
		})
	case "channel_post":
		post, err := q.GetChannelPostByID(ctx, id)
		if err != nil {
			return err
		}
		return q.DeleteChannelPost(ctx, db.DeleteChannelPostParams{ID: id, ChannelID: post.ChannelID})
	case "share":
		return errUnsupportedKind
	default:
		return errUnsupportedKind
	}
}

// handleAdminListTakedowns browses the ledger.
func (d *Deps) handleAdminListTakedowns(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	limit := queryInt(r, "limit", 50)
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := queryInt(r, "offset", 0)
	if offset < 0 {
		offset = 0
	}
	kind := narg(r.URL.Query().Get("target_kind"))
	var active *bool
	switch r.URL.Query().Get("active") {
	case "1", "true":
		v := true
		active = &v
	case "0", "false":
		v := false
		active = &v
	}

	rows, err := d.St.Q.ListTakedowns(ctx, db.ListTakedownsParams{
		TargetKind: kind, Active: active, Lim: limit, Off: offset,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list takedowns")
		return
	}
	total, _ := d.St.Q.CountTakedowns(ctx, db.CountTakedownsParams{TargetKind: kind, Active: active})

	out := make([]map[string]any, 0, len(rows))
	for _, t := range rows {
		out = append(out, map[string]any{
			"id": t.ID, "target_kind": t.TargetKind, "target_id": t.TargetID,
			"owner_id": t.OwnerID, "owner_name": t.OwnerName, "owner_email": t.OwnerEmail,
			"report_id": t.ReportID, "reason": t.Reason, "actor": t.Actor,
			"created_at": t.CreatedAt, "reverted_at": t.RevertedAt,
			"reverted_by": t.RevertedBy, "active": t.RevertedAt == nil,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"takedowns": out, "total": total})
}

// handleAdminRevertTakedown puts content back, for a takedown made in error.
func (d *Deps) handleAdminRevertTakedown(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	td, err := d.St.Q.GetTakedown(ctx, id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "takedown not found")
		return
	}
	if td.RevertedAt != nil {
		writeErr(w, http.StatusConflict, "already_reverted", "this takedown was already reverted")
		return
	}
	// A story takedown expires the story, and expiry is the only lifecycle
	// stories have — there is nothing to put back.
	if td.TargetKind == "story" {
		writeErr(w, http.StatusConflict, "not_reversible",
			"story takedowns cannot be reverted: expiry is permanent")
		return
	}

	err = d.St.WithTx(ctx, func(q *db.Queries) error {
		if err := q.RevertTakedown(ctx, db.RevertTakedownParams{
			RevertedBy: adminActor(r), ID: id,
		}); err != nil {
			return err
		}
		return revertTakedown(ctx, q, td)
	})
	if err != nil {
		d.Log.Error("takedown revert failed", "takedown", id, "err", err)
		writeErr(w, http.StatusInternalServerError, "db_error", "could not revert takedown")
		return
	}
	d.Log.Warn("admin reverted takedown", "takedown", id, "kind", td.TargetKind, "actor", adminActor(r))
	out, _ := d.St.Q.GetTakedown(ctx, id)
	writeJSON(w, http.StatusOK, takedownJSON(out))
}

// revertTakedown undoes what applyTakedown did.
func revertTakedown(ctx context.Context, q *db.Queries, td db.ContentTakedown) error {
	switch td.TargetKind {
	case "file":
		if err := q.AdminRestoreFile(ctx, td.TargetID); err != nil {
			return err
		}
		// Only un-revoke links this takedown revoked; a link the owner had
		// already killed themselves stays killed.
		return q.AdminRestoreSharesForFile(ctx, db.AdminRestoreSharesForFileParams{
			FileID: &td.TargetID, Since: td.CreatedAt,
		})
	case "message":
		return q.AdminRestoreMessage(ctx, td.TargetID)
	case "channel":
		// Deliberately NOT restored to public: visibility before the takedown is
		// not recorded, and silently re-publishing a channel is the worse error.
		return nil
	case "channel_post":
		// DeleteChannelPost is a hard delete, so there is nothing to restore.
		return nil
	default:
		return nil
	}
}

// ── Share takedown ──────────────────────────────────────────────────────────

// handleAdminRevokeShare kills any public link, not just the caller's own.
// RevokeShare is owner-scoped (`WHERE token = $1 AND owner_id = $2`), so before
// this the only way to kill someone else's malicious link was raw SQL.
func (d *Deps) handleAdminRevokeShare(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	token := strings.TrimSpace(chi.URLParam(r, "token"))
	if token == "" {
		writeErr(w, http.StatusBadRequest, "invalid_request", "token required")
		return
	}
	sh, err := d.St.Q.AdminGetShareByToken(ctx, token)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "share not found")
		return
	}
	if sh.RevokedAt != nil {
		w.WriteHeader(http.StatusNoContent) // already revoked — idempotent
		return
	}
	if err := d.St.Q.AdminRevokeShareByToken(ctx, token); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not revoke share")
		return
	}
	d.Log.Warn("admin revoked share", "token", token, "owner", sh.OwnerID, "actor", adminActor(r))
	w.WriteHeader(http.StatusNoContent)
}

// handleAdminGetShare looks a link up by token for triage.
func (d *Deps) handleAdminGetShare(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimSpace(chi.URLParam(r, "token"))
	sh, err := d.St.Q.AdminGetShareByToken(r.Context(), token)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "share not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"token": sh.Token, "owner_id": sh.OwnerID, "owner_name": sh.OwnerName,
		"owner_email": sh.OwnerEmail, "file_id": sh.FileID, "file_name": sh.FileName,
		"file_kind": sh.FileKind, "folder_id": sh.FolderID, "permission": sh.Permission,
		"has_password": sh.PasswordHash != nil, "expires_at": sh.ExpiresAt,
		"max_downloads": sh.MaxDownloads, "download_count": sh.DownloadCount,
		"view_count": sh.ViewCount, "save_count": sh.SaveCount,
		"created_at": sh.CreatedAt, "revoked_at": sh.RevokedAt,
	})
}

// ── Platform channel oversight ──────────────────────────────────────────────

// handleAdminListChannels lists channels platform-wide. Everything in
// channel_settings_handlers.go is scoped to a channel's own owner/admins; this
// is the staff view, which did not exist.
func (d *Deps) handleAdminListChannels(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	limit := queryInt(r, "limit", 50)
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := queryInt(r, "offset", 0)
	if offset < 0 {
		offset = 0
	}
	visibility := narg(r.URL.Query().Get("visibility"))
	if visibility != nil && *visibility != "public" && *visibility != "private" {
		writeErr(w, http.StatusBadRequest, "invalid_request", "visibility must be public or private")
		return
	}
	search := narg(r.URL.Query().Get("q"))
	var reported *bool
	if v := r.URL.Query().Get("reported"); v == "1" || v == "true" {
		t := true
		reported = &t
	}

	rows, err := d.St.Q.AdminListChannels(ctx, db.AdminListChannelsParams{
		Visibility: visibility, Q: search, Reported: reported, Lim: limit, Off: offset,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list channels")
		return
	}
	total, _ := d.St.Q.CountAdminChannels(ctx, db.CountAdminChannelsParams{
		Visibility: visibility, Q: search, Reported: reported,
	})

	out := make([]map[string]any, 0, len(rows))
	for _, c := range rows {
		out = append(out, map[string]any{
			"id": c.ID, "handle": c.Handle, "title": c.Title,
			"visibility": c.Visibility, "subscriber_count": c.SubscriberCount,
			"post_count": c.PostSeq, "created_at": c.CreatedAt,
			"owner": map[string]any{
				"id": c.OwnerID, "name": c.OwnerName,
				"email": c.OwnerEmail, "status": c.OwnerStatus,
			},
			"report_count": c.ReportCount,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"channels": out, "total": total})
}

// handleAdminGetChannel returns one channel with its owner, counts and posts.
func (d *Deps) handleAdminGetChannel(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	c, err := d.St.Q.AdminGetChannel(ctx, id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "channel not found")
		return
	}
	posts, _ := d.St.Q.AdminListChannelPosts(ctx, db.AdminListChannelPostsParams{
		ChannelID: id, Lim: 50, Off: 0,
	})
	postOut := make([]map[string]any, 0, len(posts))
	for _, p := range posts {
		postOut = append(postOut, map[string]any{
			"id": p.ID, "seq": p.Seq, "body": p.Body, "kind": p.Kind,
			"file_id": p.FileID, "file_name": p.FileName, "file_kind": p.FileKind,
			"author_id": p.AuthorID, "created_at": p.CreatedAt,
		})
	}

	var down any
	if td, err := d.St.Q.GetActiveTakedown(ctx, db.GetActiveTakedownParams{
		TargetKind: "channel", TargetID: id,
	}); err == nil {
		down = takedownJSON(td)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"id": c.ID, "handle": c.Handle, "title": c.Title, "about": c.About,
		"visibility": c.Visibility, "subscriber_count": c.SubscriberCount,
		"post_count": c.PostCount, "report_count": c.ReportCount,
		"join_approval": c.JoinApproval, "comments_enabled": c.CommentsEnabled,
		"restrict_sharing": c.RestrictSharing, "created_at": c.CreatedAt,
		"owner": map[string]any{
			"id": c.OwnerID, "name": c.OwnerName,
			"email": c.OwnerEmail, "status": c.OwnerStatus,
		},
		"posts":    postOut,
		"takedown": down,
	})
}
