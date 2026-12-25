package httpapi

import (
	"net/http"
	"slices"
	"strings"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// maxStickersPerUser caps a personal pack. Not a plan limit — a ceiling that
// keeps the picker usable and stops a runaway client filling the table. Well
// above what anyone assembles by hand.
const maxStickersPerUser = 200

// stickerJSON is the one shape a sticker is described in, so the add response
// and the list rows cannot drift apart.
// [name] is the stored file name, which is how the client tells a Lottie
// sticker from a picture. Animated stickers are Lottie JSON — a fiftieth the
// size of the equivalent GIF — and JSON handed to an image widget renders as
// nothing at all, so the format has to travel with the sticker.
func stickerJSON(id, fileID uuid.UUID, emoji, name string) map[string]any {
	return map[string]any{"id": id, "file_id": fileID, "emoji": emoji, "name": name}
}

// handleListStickers returns the caller's stickers.
func (d *Deps) handleListStickers(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	rows, err := d.St.Q.ListMyStickers(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load stickers")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, s := range rows {
		out = append(out, stickerJSON(s.ID, s.FileID, s.Emoji, s.Name))
	}
	writeJSON(w, http.StatusOK, map[string]any{"stickers": out})
}

// handleAddSticker marks an owned file as a sticker. Body: {file_id, emoji}.
//
// The file must already belong to the caller, which is what makes a sticker
// sendable: the send path authorizes by ownership, so a personal sticker needs
// no exemption there. It also means "add a sticker" is an upload the client has
// already done, not a second transfer.
func (d *Deps) handleAddSticker(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		FileID string `json:"file_id"`
		Emoji  string `json:"emoji"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	fid, err := uuid.Parse(body.FileID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "a file is required")
		return
	}
	f, err := d.St.Q.GetFile(r.Context(), db.GetFileParams{ID: fid, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "file not found")
		return
	}
	// A sticker is a picture. Letting a PDF through would produce a picker cell
	// that renders nothing and a message that cannot be displayed.
	if f.Kind != "image" {
		writeErr(w, http.StatusBadRequest, "invalid_kind", "a sticker has to be an image")
		return
	}
	// Counted before inserting, but AddSticker upserts — so re-adding an
	// existing sticker at the cap succeeds instead of being refused for a row
	// it is not actually adding.
	if n, e := d.St.Q.CountMyStickers(r.Context(), uid); e == nil && int(n) >= maxStickersPerUser {
		rows, _ := d.St.Q.ListMyStickers(r.Context(), uid)
		already := slices.ContainsFunc(rows, func(s db.ListMyStickersRow) bool { return s.FileID == fid })
		if !already {
			writeErr(w, http.StatusConflict, "sticker_limit",
				"You can keep up to 200 stickers. Remove one first.")
			return
		}
	}
	emoji := strings.TrimSpace(body.Emoji)
	if len([]rune(emoji)) > 8 {
		emoji = string([]rune(emoji)[:8])
	}
	s, err := d.St.Q.AddSticker(r.Context(), db.AddStickerParams{OwnerID: uid, FileID: fid, Emoji: emoji})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not add sticker")
		return
	}
	// The add path already fetched the file to check ownership and kind, so the
	// name comes from there rather than a second round trip.
	writeJSON(w, http.StatusCreated, stickerJSON(s.ID, s.FileID, s.Emoji, f.Name))
}

// handleDeleteSticker removes one of the caller's stickers. The underlying file
// is left alone — it is the user's upload and may be in messages already sent.
func (d *Deps) handleDeleteSticker(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	sid, ok := urlID(w, r)
	if !ok {
		return
	}
	n, err := d.St.Q.DeleteSticker(r.Context(), db.DeleteStickerParams{ID: sid, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not remove sticker")
		return
	}
	if n == 0 {
		writeErr(w, http.StatusNotFound, "not_found", "sticker not found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
