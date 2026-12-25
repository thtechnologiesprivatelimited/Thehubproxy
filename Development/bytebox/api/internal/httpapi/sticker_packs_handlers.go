package httpapi

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// packPreviewItems is how many stickers a catalogue row shows before you open
// the pack. Five is what fits a phone row without shrinking them to thumbnails.
const packPreviewItems = 5

// handleListStickerPacks returns the catalogue: every pack with its size, its
// install count, whether the caller has it, and a few stickers to show.
//
// Trending and search are the same endpoint because they are the same query
// with a different WHERE — splitting them would mean two code paths that have
// to agree about ordering and about what "installed" means.
func (d *Deps) handleListStickerPacks(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	rows, err := d.St.Q.ListStickerPacks(r.Context(), db.ListStickerPacksParams{UserID: uid, Q: q})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load sticker packs")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, p := range rows {
		items, _ := d.St.Q.ListStickerPackItems(r.Context(), db.ListStickerPackItemsParams{
			PackID: p.ID,
			Lim:    packPreviewItems,
		})
		preview := make([]map[string]any, 0, len(items))
		for _, i := range items {
			preview = append(preview, stickerJSON(i.ID, i.FileID, i.Emoji, i.Name))
		}
		out = append(out, map[string]any{
			"id":         p.ID,
			"slug":       p.Slug,
			"title":      p.Title,
			"author":     p.Author,
			"licence":    p.Licence,
			"item_count": p.ItemCount,
			"installs":   p.Installs,
			"installed":  p.Installed,
			"preview":    preview,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"packs": out})
}

// handleGetStickerPack returns one pack with ALL of its stickers.
func (d *Deps) handleGetStickerPack(w http.ResponseWriter, r *http.Request) {
	pid, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "bad pack id")
		return
	}
	pack, err := d.St.Q.GetStickerPack(r.Context(), pid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no such sticker pack")
		return
	}
	// Lim is required by the query; a pack larger than this is a seeding bug,
	// not something to paginate.
	items, err := d.St.Q.ListStickerPackItems(r.Context(), db.ListStickerPackItemsParams{PackID: pid, Lim: 500})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load pack")
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, i := range items {
		out = append(out, stickerJSON(i.ID, i.FileID, i.Emoji, i.Name))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id": pack.ID, "slug": pack.Slug, "title": pack.Title,
		"author": pack.Author, "licence": pack.Licence, "stickers": out,
	})
}

// handleInstallStickerPack adds a pack to the caller's picker.
//
// Idempotent: the client's Add button can be double-tapped, and a second
// install is the same state as the first, not a conflict to report.
func (d *Deps) handleInstallStickerPack(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	pid, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "bad pack id")
		return
	}
	if _, err := d.St.Q.GetStickerPack(r.Context(), pid); err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no such sticker pack")
		return
	}
	if err := d.St.Q.InstallStickerPack(r.Context(), db.InstallStickerPackParams{UserID: uid, PackID: pid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not add that pack")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"installed": true})
}

// handleUninstallStickerPack removes a pack from the caller's picker. Deleting
// something they never had is success, for the same reason install is.
func (d *Deps) handleUninstallStickerPack(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	pid, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "bad pack id")
		return
	}
	if err := d.St.Q.UninstallStickerPack(r.Context(), db.UninstallStickerPackParams{UserID: uid, PackID: pid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not remove that pack")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"installed": false})
}

// handleListInstalledPackStickers returns every sticker the caller has through
// packs, grouped by pack, for the picker's drawer.
func (d *Deps) handleListInstalledPackStickers(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	rows, err := d.St.Q.ListInstalledPackStickers(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load your packs")
		return
	}
	// Grouped server-side: the client would otherwise re-derive pack boundaries
	// from a flat list on every rebuild of the picker.
	type group struct {
		id, title string
		items     []map[string]any
	}
	order := make([]string, 0, 8)
	byPack := make(map[string]*group, 8)
	for _, s := range rows {
		k := s.PackID.String()
		g, ok := byPack[k]
		if !ok {
			g = &group{id: k, title: s.PackTitle}
			byPack[k] = g
			order = append(order, k)
		}
		g.items = append(g.items, stickerJSON(s.ID, s.FileID, s.Emoji, s.Name))
	}
	out := make([]map[string]any, 0, len(order))
	for _, k := range order {
		g := byPack[k]
		out = append(out, map[string]any{"id": g.id, "title": g.title, "stickers": g.items})
	}
	writeJSON(w, http.StatusOK, map[string]any{"packs": out})
}

// handleStickerContent serves a sticker that belongs to a pack.
//
// Separate from the vault's content route on purpose. That route resolves files
// by owner, which is exactly right for someone's own files and exactly wrong
// here: pack stickers belong to the system account, so every other user got a
// 404 and the catalogue drew rows of broken images. Widening the vault route
// instead would have loosened access to every file in the app to fix stickers.
func (d *Deps) handleStickerContent(w http.ResponseWriter, r *http.Request) {
	fid, err := uuid.Parse(chi.URLParam(r, "fileId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "bad file id")
		return
	}
	f, err := d.St.Q.GetPackStickerFile(r.Context(), fid)
	if err != nil || f.BlobSha256 == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no such sticker")
		return
	}
	blob, err := d.St.Q.GetBlob(r.Context(), *f.BlobSha256)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "blob missing")
		return
	}
	rsc, _, err := d.Blobs.Open(r.Context(), blob.ObjectKey)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "content unavailable")
		return
	}
	defer rsc.Close()
	w.Header().Set("Content-Type", blob.Mime)
	w.Header().Set("Content-Disposition", "inline; filename=\""+sanitizeFilename(f.Name)+"\"")
	// Catalogue content is the same bytes for everyone and effectively never
	// changes, so it is worth caching hard.
	w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
	http.ServeContent(w, r, f.Name, f.UpdatedAt, rsc)
}
