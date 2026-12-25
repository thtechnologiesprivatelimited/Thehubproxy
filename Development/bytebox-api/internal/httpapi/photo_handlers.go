package httpapi

import (
	"net/http"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

const maxPhotoBytes = 8 << 20 // 8 MiB

// ── Channel avatar + banner ─────────────────────────────────────────────────

func (d *Deps) handleUploadChannelAvatar(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.channelAdminOr403(w, r)
	if !ok {
		return
	}
	prev, _ := d.St.Q.GetChannel(r.Context(), cid)
	sha, ok := d.storeUploadedImage(w, r, maxPhotoBytes)
	if !ok {
		return
	}
	if err := d.St.Q.SetChannelAvatar(r.Context(), db.SetChannelAvatarParams{ID: cid, AvatarBlob: &sha}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not set channel photo")
		return
	}
	if prev.AvatarBlob != nil && *prev.AvatarBlob != sha {
		d.releaseBlob(r.Context(), *prev.AvatarBlob)
	}
	c, _ := d.St.Q.GetChannel(r.Context(), cid)
	writeJSON(w, http.StatusOK, channelJSON(c))
}

func (d *Deps) handleUploadChannelBanner(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.channelAdminOr403(w, r)
	if !ok {
		return
	}
	prev, _ := d.St.Q.GetChannel(r.Context(), cid)
	sha, ok := d.storeUploadedImage(w, r, maxPhotoBytes)
	if !ok {
		return
	}
	if err := d.St.Q.SetChannelBanner(r.Context(), db.SetChannelBannerParams{ID: cid, BannerBlob: &sha}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not set channel banner")
		return
	}
	if prev.BannerBlob != nil && *prev.BannerBlob != sha {
		d.releaseBlob(r.Context(), *prev.BannerBlob)
	}
	c, _ := d.St.Q.GetChannel(r.Context(), cid)
	writeJSON(w, http.StatusOK, channelJSON(c))
}

func (d *Deps) handleChannelAvatar(w http.ResponseWriter, r *http.Request) {
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	c, err := d.St.Q.GetChannel(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no such channel")
		return
	}
	d.serveBlobImage(w, r, c.AvatarBlob)
}

func (d *Deps) handleChannelBanner(w http.ResponseWriter, r *http.Request) {
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	c, err := d.St.Q.GetChannel(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no such channel")
		return
	}
	d.serveBlobImage(w, r, c.BannerBlob)
}

// ── Group photo ─────────────────────────────────────────────────────────────

func (d *Deps) handleUploadGroupAvatar(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.groupAdminOr403(w, r)
	if !ok {
		return
	}
	prev, _ := d.St.Q.GetConversation(r.Context(), cid)
	sha, ok := d.storeUploadedImage(w, r, maxPhotoBytes)
	if !ok {
		return
	}
	if err := d.St.Q.SetConversationAvatar(r.Context(), db.SetConversationAvatarParams{ID: cid, AvatarBlob: &sha}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not set group photo")
		return
	}
	if prev.AvatarBlob != nil && *prev.AvatarBlob != sha {
		d.releaseBlob(r.Context(), *prev.AvatarBlob)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleGroupAvatar(w http.ResponseWriter, r *http.Request) {
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	c, err := d.St.Q.GetConversation(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no such conversation")
		return
	}
	d.serveBlobImage(w, r, c.AvatarBlob)
}
