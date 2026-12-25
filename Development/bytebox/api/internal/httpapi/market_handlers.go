package httpapi

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// Marketplace: link-only stores selling files/folders for ByteCoins.
//
// A store's token is its ONLY gate (no public directory), minted with the same
// crypto as share tokens. The purchase is one transaction: lock both wallets in
// ascending-UUID order, re-check balance under the lock, order row, debit,
// credit (70% floor to the seller; the 30% fee is recorded on the order and
// credited to no wallet), then zero-copy delivery into the buyer's Purchases
// folder via blob refcount clones. Any failure -- quota, gone content, cap --
// rolls the whole thing back: no debit ever survives without delivery.

const (
	maxStoreImageBytes = 8 << 20
	maxItemPriceCoins  = 1_000_000 // = Rs 5,00,000; sanity cap, not a business rule
	maxDeliveryFolders = 10_000
	maxDeliveryFiles   = 20_000
	purchasesRootName  = "Purchases"
)

var (
	errEmptyItem        = errors.New("item has no deliverable files")
	errItemGone         = errors.New("item content is gone")
	errItemTooLarge     = errors.New("item exceeds delivery caps")
	errQuotaExceeded    = errors.New("buyer quota exceeded")
	errAlreadyPurchased = errors.New("already purchased")
)

// sellerSplit is THE split. seller + fee == price for every price >= 1.
func sellerSplit(price int64) (seller, fee int64) {
	seller = price * 70 / 100
	return seller, price - seller
}

func (d *Deps) storeURL(token string) string {
	return strings.TrimRight(d.PublicWebURL, "/") + "/store/" + token
}

func ownerStoreJSON(d *Deps, s db.Store) map[string]any {
	return map[string]any{
		"id":          s.ID,
		"name":        s.Name,
		"description": s.Description,
		"has_avatar":  s.AvatarBlob != nil,
		"has_cover":   s.CoverBlob != nil,
		"token":       s.Token,
		"url":         d.storeURL(s.Token),
		"created_at":  s.CreatedAt.Format(time.RFC3339),
	}
}

func publicStoreJSON(s db.Store, ownerName string, itemCount int64) map[string]any {
	return map[string]any{
		"id":          s.ID,
		"name":        s.Name,
		"description": s.Description,
		"has_avatar":  s.AvatarBlob != nil,
		"has_cover":   s.CoverBlob != nil,
		"owner_name":  ownerName,
		"item_count":  itemCount,
		"token":       s.Token,
	}
}

func marketItemJSON(id uuid.UUID, title, desc string, price int64, active bool, sales int32,
	isFolder bool, fileKind *string, fileSize *int64, hasPoster bool, createdAt time.Time) map[string]any {
	kind := "folder"
	var size int64
	if !isFolder {
		kind = "file"
		if fileKind != nil {
			kind = *fileKind
		}
		if fileSize != nil {
			size = *fileSize
		}
	}
	return map[string]any{
		"id":          id,
		"title":       title,
		"description": desc,
		"price_coins": price,
		"active":      active,
		"sales_count": sales,
		"kind":        kind,
		"size_bytes":  size,
		"has_poster":  hasPoster,
		"created_at":  createdAt.Format(time.RFC3339),
	}
}

func publicItemJSON(it db.ListStoreItemsPublicRow) map[string]any {
	return marketItemJSON(it.ID, it.Title, it.Description, it.PriceCoins, it.Active, it.SalesCount,
		it.FolderID != nil, it.FileKind, it.FileSizeBytes, it.HasPoster, it.CreatedAt)
}

func ownerItemJSON(it db.ListStoreItemsOwnerRow) map[string]any {
	return marketItemJSON(it.ID, it.Title, it.Description, it.PriceCoins, it.Active, it.SalesCount,
		it.FolderID != nil, it.FileKind, it.FileSizeBytes, it.HasPoster, it.CreatedAt)
}

func orderJSON(o db.MarketOrder) map[string]any {
	out := map[string]any{
		"id":           o.ID,
		"item_id":      o.ItemID,
		"store_id":     o.StoreID,
		"price_coins":  o.PriceCoins,
		"seller_coins": o.SellerCoins,
		"fee_coins":    o.FeeCoins,
		"item_title":   o.ItemTitle,
		"created_at":   o.CreatedAt.Format(time.RFC3339),
	}
	if o.DeliveredFolderID != nil {
		out["delivered_folder_id"] = *o.DeliveredFolderID
	}
	return out
}

// requireMarket 503s (and returns false) unless the marketplace flag is on.
// Server-enforced dark launch: hiding the UI is not the gate, this is.
func (d *Deps) requireMarket(w http.ResponseWriter, r *http.Request) bool {
	market, _ := d.marketFlags(r.Context())
	if !market {
		writeErr(w, http.StatusServiceUnavailable, "market_disabled", "the marketplace is not available right now")
		return false
	}
	return true
}

// ---- My store (owner surface; one store per user, so no {id} in the path) ----

func (d *Deps) handleCreateStore(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	if !d.requireMarket(w, r) {
		return
	}
	var body struct {
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	body.Description = strings.TrimSpace(body.Description)
	if l := len([]rune(body.Name)); l < 2 || l > 60 {
		writeErr(w, http.StatusBadRequest, "invalid_name", "store name must be 2-60 characters")
		return
	}
	if len([]rune(body.Description)) > 500 {
		writeErr(w, http.StatusBadRequest, "invalid_description", "description is too long")
		return
	}
	ctx := r.Context()
	if _, err := d.St.Q.GetStoreByOwner(ctx, uid); err == nil {
		writeErr(w, http.StatusConflict, "store_exists", "you already have a store")
		return
	}
	s, err := d.St.Q.CreateStore(ctx, db.CreateStoreParams{
		OwnerID: uid, Token: randomToken(16), Name: body.Name, Description: body.Description,
	})
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			writeErr(w, http.StatusConflict, "store_exists", "you already have a store")
			return
		}
		d.Log.Error("create store failed", "err", err, "user", uid)
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create store")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"store": ownerStoreJSON(d, s)})
}

func (d *Deps) handleMyStore(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	ctx := r.Context()
	s, err := d.St.Q.GetStoreByOwner(ctx, uid)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusNotFound, "no_store", "you have not created a store yet")
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read store")
		return
	}
	items, err := d.St.Q.ListStoreItemsOwner(ctx, s.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read items")
		return
	}
	totals, err := d.St.Q.StoreSalesTotals(ctx, s.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read sales")
		return
	}
	outItems := make([]map[string]any, 0, len(items))
	for _, it := range items {
		outItems = append(outItems, ownerItemJSON(it))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"store": ownerStoreJSON(d, s),
		"items": outItems,
		"stats": map[string]any{
			"orders":       totals.Orders,
			"earned_coins": totals.EarnedCoins,
		},
	})
}

func (d *Deps) handleUpdateStore(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	if !d.requireMarket(w, r) {
		return
	}
	var body struct {
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	body.Description = strings.TrimSpace(body.Description)
	if l := len([]rune(body.Name)); l < 2 || l > 60 {
		writeErr(w, http.StatusBadRequest, "invalid_name", "store name must be 2-60 characters")
		return
	}
	if len([]rune(body.Description)) > 500 {
		writeErr(w, http.StatusBadRequest, "invalid_description", "description is too long")
		return
	}
	s, err := d.St.Q.UpdateStore(r.Context(), db.UpdateStoreParams{
		OwnerID: uid, Name: body.Name, Description: body.Description,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusNotFound, "no_store", "you have not created a store yet")
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update store")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"store": ownerStoreJSON(d, s)})
}

func (d *Deps) uploadStoreImage(w http.ResponseWriter, r *http.Request, cover bool) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	ctx := r.Context()
	if _, err := d.St.Q.GetStoreByOwner(ctx, uid); err != nil {
		writeErr(w, http.StatusNotFound, "no_store", "create your store first")
		return
	}
	sha, ok := d.storeUploadedImage(w, r, maxStoreImageBytes)
	if !ok {
		return // storeUploadedImage already wrote the error
	}
	var err error
	if cover {
		err = d.St.Q.SetStoreCoverBlob(ctx, db.SetStoreCoverBlobParams{OwnerID: uid, CoverBlob: &sha})
	} else {
		err = d.St.Q.SetStoreAvatarBlob(ctx, db.SetStoreAvatarBlobParams{OwnerID: uid, AvatarBlob: &sha})
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not save image")
		return
	}
	s, err := d.St.Q.GetStoreByOwner(ctx, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read store")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"store": ownerStoreJSON(d, s)})
}

func (d *Deps) handleUploadStoreAvatar(w http.ResponseWriter, r *http.Request) {
	d.uploadStoreImage(w, r, false)
}

func (d *Deps) handleUploadStoreCover(w http.ResponseWriter, r *http.Request) {
	d.uploadStoreImage(w, r, true)
}

// ---- Items (owner) ----

func (d *Deps) handleCreateStoreItem(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	if !d.requireMarket(w, r) {
		return
	}
	var body struct {
		FileID      string `json:"file_id"`
		FolderID    string `json:"folder_id"`
		Title       string `json:"title"`
		Description string `json:"description"`
		PriceCoins  int64  `json:"price_coins"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Title = strings.TrimSpace(body.Title)
	body.Description = strings.TrimSpace(body.Description)
	if l := len([]rune(body.Title)); l < 1 || l > 120 {
		writeErr(w, http.StatusBadRequest, "invalid_title", "title must be 1-120 characters")
		return
	}
	if len([]rune(body.Description)) > 2000 {
		writeErr(w, http.StatusBadRequest, "invalid_description", "description is too long")
		return
	}
	if body.PriceCoins < 1 || body.PriceCoins > maxItemPriceCoins {
		writeErr(w, http.StatusBadRequest, "invalid_price", "price must be between 1 and 1,000,000 coins")
		return
	}
	if (body.FileID == "") == (body.FolderID == "") {
		writeErr(w, http.StatusBadRequest, "invalid_target", "list exactly one file or folder")
		return
	}

	ctx := r.Context()
	s, err := d.St.Q.GetStoreByOwner(ctx, uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "no_store", "create your store first")
		return
	}

	var fileID, folderID *uuid.UUID
	if body.FileID != "" {
		id, err := uuid.Parse(body.FileID)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid_target", "bad file id")
			return
		}
		f, err := d.St.Q.GetFile(ctx, db.GetFileParams{ID: id, OwnerID: uid})
		if err != nil || f.BlobSha256 == nil {
			writeErr(w, http.StatusNotFound, "not_found", "file not found or not uploaded yet")
			return
		}
		fileID = &id
	} else {
		id, err := uuid.Parse(body.FolderID)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid_target", "bad folder id")
			return
		}
		fo, err := d.St.Q.GetFolder(ctx, db.GetFolderParams{ID: id, OwnerID: uid})
		if err != nil || fo.DeletedAt != nil {
			writeErr(w, http.StatusNotFound, "not_found", "folder not found")
			return
		}
		folderID = &id
	}

	it, err := d.St.Q.CreateStoreItem(ctx, db.CreateStoreItemParams{
		StoreID: s.ID, FileID: fileID, FolderID: folderID,
		Title: body.Title, Description: body.Description, PriceCoins: body.PriceCoins,
	})
	if err != nil {
		d.Log.Error("create store item failed", "err", err, "user", uid)
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create item")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"item": marketItemJSON(it.ID, it.Title, it.Description, it.PriceCoins, it.Active, it.SalesCount,
			it.FolderID != nil, nil, nil, false, it.CreatedAt),
	})
}

func (d *Deps) handleUpdateStoreItem(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	if !d.requireMarket(w, r) {
		return
	}
	itemID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_request", "bad item id")
		return
	}
	var body struct {
		Title       string `json:"title"`
		Description string `json:"description"`
		PriceCoins  int64  `json:"price_coins"`
		Active      *bool  `json:"active"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Title = strings.TrimSpace(body.Title)
	if l := len([]rune(body.Title)); l < 1 || l > 120 {
		writeErr(w, http.StatusBadRequest, "invalid_title", "title must be 1-120 characters")
		return
	}
	if len([]rune(body.Description)) > 2000 {
		writeErr(w, http.StatusBadRequest, "invalid_description", "description is too long")
		return
	}
	if body.PriceCoins < 1 || body.PriceCoins > maxItemPriceCoins {
		writeErr(w, http.StatusBadRequest, "invalid_price", "price must be between 1 and 1,000,000 coins")
		return
	}
	active := true
	if body.Active != nil {
		active = *body.Active
	}
	it, err := d.St.Q.UpdateStoreItem(r.Context(), db.UpdateStoreItemParams{
		ID: itemID, OwnerID: uid,
		Title: body.Title, Description: strings.TrimSpace(body.Description),
		PriceCoins: body.PriceCoins, Active: active,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusNotFound, "not_found", "item not found")
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update item")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"item": marketItemJSON(it.ID, it.Title, it.Description, it.PriceCoins, it.Active, it.SalesCount,
			it.FolderID != nil, nil, nil, false, it.CreatedAt),
	})
}

func (d *Deps) handleDeleteStoreItem(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	itemID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_request", "bad item id")
		return
	}
	n, err := d.St.Q.DelistStoreItem(r.Context(), db.DelistStoreItemParams{ID: itemID, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not remove item")
		return
	}
	if n == 0 {
		writeErr(w, http.StatusNotFound, "not_found", "item not found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- Public storefront (token is the gate) ----

func (d *Deps) handlePublicStoreView(w http.ResponseWriter, r *http.Request) {
	if !d.requireMarket(w, r) {
		return
	}
	token := chi.URLParam(r, "token")
	ctx := r.Context()
	s, err := d.St.Q.GetStoreByToken(ctx, token)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	items, err := d.St.Q.ListStoreItemsPublic(ctx, s.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read items")
		return
	}
	// PRIVACY: the public storefront needs no auth, so the seller's raw
	// display_name here would publish their phone number to anyone holding the
	// store token. publicName substitutes the @handle for a phone-/email-shaped
	// name. Do not revert to u.DisplayName.
	ownerName := ""
	if u, err := d.St.Q.GetUserByID(ctx, s.OwnerID); err == nil {
		ownerName = publicName(u.DisplayName, u.Username)
	}
	outItems := make([]map[string]any, 0, len(items))
	for _, it := range items {
		outItems = append(outItems, publicItemJSON(it))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"store": publicStoreJSON(s, ownerName, int64(len(outItems))),
		"items": outItems,
	})
}

func (d *Deps) handleStoreAvatar(w http.ResponseWriter, r *http.Request) {
	s, err := d.St.Q.GetStoreByToken(r.Context(), chi.URLParam(r, "token"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	d.serveBlobImage(w, r, s.AvatarBlob)
}

func (d *Deps) handleStoreCover(w http.ResponseWriter, r *http.Request) {
	s, err := d.St.Q.GetStoreByToken(r.Context(), chi.URLParam(r, "token"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	d.serveBlobImage(w, r, s.CoverBlob)
}

// handleStoreItemPoster mirrors handleSharePoster: animated preview.webp for
// videos when the worker produced one, else the still poster frame.
func (d *Deps) handleStoreItemPoster(w http.ResponseWriter, r *http.Request) {
	itemID, err := uuid.Parse(chi.URLParam(r, "itemId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_request", "bad item id")
		return
	}
	f, err := d.St.Q.GetStoreItemFileByToken(r.Context(), db.GetStoreItemFileByTokenParams{
		ID: itemID, Token: chi.URLParam(r, "token"),
	})
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no such item")
		return
	}
	if f.Kind == "video" {
		previewKey := "media/" + f.ID.String() + "/preview.webp"
		if _, exists, _ := d.Blobs.Stat(r.Context(), previewKey); exists {
			d.serveObject(w, r, previewKey, "image/webp", "preview.webp", true)
			return
		}
	}
	if f.PosterKey == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no poster")
		return
	}
	d.serveObject(w, r, *f.PosterKey, "image/jpeg", "poster.jpg", true)
}

// ---- Buyer surface ----

func (d *Deps) handleUnlockStore(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	s, err := d.St.Q.GetStoreByToken(r.Context(), chi.URLParam(r, "token"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	if s.OwnerID != uid {
		if err := d.St.Q.UpsertStoreAccess(r.Context(), db.UpsertStoreAccessParams{UserID: uid, StoreID: s.ID}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not unlock store")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"unlocked": true})
}

func (d *Deps) handleListUnlockedStores(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	rows, err := d.St.Q.ListUnlockedStores(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read stores")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, s := range rows {
		out = append(out, map[string]any{
			"id":         s.ID,
			"name":       s.Name,
			"has_avatar": s.AvatarBlob != nil,
			"has_cover":  s.CoverBlob != nil,
			"token":      s.Token,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"stores": out})
}

func (d *Deps) handleMyPurchases(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	ctx := r.Context()
	orders, err := d.St.Q.ListOrdersByBuyer(ctx, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read purchases")
		return
	}
	out := make([]map[string]any, 0, len(orders))
	for _, o := range orders {
		entry := map[string]any{
			"id":          o.ID,
			"item_id":     o.ItemID,
			"item_title":  o.ItemTitle,
			"price_coins": o.PriceCoins,
			"store_name":  o.StoreName,
			"store_token": o.StoreToken,
			"created_at":  o.CreatedAt.Format(time.RFC3339),
		}
		if o.DeliveredFolderID != nil {
			entry["delivered_folder_id"] = *o.DeliveredFolderID
		}
		files, err := d.St.Q.ListOrderFiles(ctx, o.ID)
		if err == nil {
			fs := make([]map[string]any, 0, len(files))
			for _, f := range files {
				fs = append(fs, map[string]any{
					"id": f.FileID, "name": f.Name, "kind": f.Kind, "size_bytes": f.SizeBytes,
				})
			}
			entry["files"] = fs
		}
		out = append(out, entry)
	}
	writeJSON(w, http.StatusOK, map[string]any{"orders": out})
}

func (d *Deps) handleStoreSales(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	ctx := r.Context()
	s, err := d.St.Q.GetStoreByOwner(ctx, uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "no_store", "you have not created a store yet")
		return
	}
	rows, err := d.St.Q.ListOrdersByStore(ctx, s.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read sales")
		return
	}
	// PRIVACY: buyer_name used to be the buyer's raw display_name, which handed
	// a store owner the phone number of every stranger who ever bought from
	// them. Resolved once per request (never per row) so the sales list stays
	// O(1) per order. Do not revert to o.BuyerName.
	contacts := d.contactNames(ctx, uid)
	out := make([]map[string]any, 0, len(rows))
	for _, o := range rows {
		out = append(out, map[string]any{
			"id":           o.ID,
			"item_id":      o.ItemID,
			"item_title":   o.ItemTitle,
			"price_coins":  o.PriceCoins,
			"seller_coins": o.SellerCoins,
			"fee_coins":    o.FeeCoins,
			"buyer_name":   viewerName(uid, o.BuyerID, o.BuyerName, o.BuyerUsername, contacts),
			"created_at":   o.CreatedAt.Format(time.RFC3339),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"orders": out})
}

// ---- The money moment ----

// deliveryNode is one source folder in the BFS enumeration; parent indexes into
// the same slice (-1 = the item root).
type deliveryNode struct {
	id     uuid.UUID
	name   string
	parent int
	files  []db.File
}

// purchaseResult is what purchaseItem hands back for the response.
type purchaseResult struct {
	order           db.MarketOrder
	deliveredFolder *uuid.UUID
	fileIDs         []uuid.UUID
	newBalance      int64
	// Set when this purchase triggered the inviter's first-purchase bonus
	// (the caller notifies after commit).
	inviterID    *uuid.UUID
	inviterBonus int64
}

// purchaseItem is the whole money moment in ONE transaction: every involved
// wallet locked in ascending-UUID order, balance re-check under the lock,
// order row (the unique index kills concurrent duplicates before any coin
// moves), a TWO-BUCKET debit (bonus coins spend first), a pro-rata split
// credit to the seller (only the really-paid share becomes withdrawable
// earnings), referral commission + first-purchase bonus to the buyer's
// inviter, then refcount-clone delivery into Purchases. Extracted from the
// handler so the integration suite exercises this exact code.
func (d *Deps) purchaseItem(ctx context.Context, uid uuid.UUID, item db.GetStoreItemRow) (purchaseResult, error) {
	price := item.PriceCoins
	sellerCoins, feeCoins := sellerSplit(price)
	ecfg := d.earnConfig(ctx)

	// The buyer's inviter (referred_by is immutable after signup, safe pre-tx).
	var inviterID *uuid.UUID
	if buyer, err := d.St.Q.GetUserByID(ctx, uid); err == nil &&
		buyer.ReferredBy != nil && *buyer.ReferredBy != uid {
		inviterID = buyer.ReferredBy
	}

	var (
		order            db.MarketOrder
		deliveredFolder  *uuid.UUID
		deliveredFileIDs []uuid.UUID
		newBalance       int64
		inviterBonus     int64
	)

	err := d.St.WithTx(ctx, func(q *db.Queries) error {
		// EVERY wallet this tx may touch, locked in ascending-UUID order —
		// buyer, seller, and the buyer's inviter (commission / first-purchase
		// bonus). Any other order deadlocks against a concurrent purchase
		// whose roles are reversed.
		participants := []uuid.UUID{uid, item.SellerID}
		if inviterID != nil && *inviterID != uid && *inviterID != item.SellerID {
			participants = append(participants, *inviterID)
		}
		for i := range participants {
			for j := i + 1; j < len(participants); j++ {
				if bytes.Compare(participants[j][:], participants[i][:]) < 0 {
					participants[i], participants[j] = participants[j], participants[i]
				}
			}
		}
		var buyerWallet db.Wallet
		for _, p := range participants {
			if err := q.EnsureWallet(ctx, p); err != nil {
				return err
			}
			wlt, err := q.LockWallet(ctx, p)
			if err != nil {
				return err
			}
			if wlt.UserID == uid {
				buyerWallet = wlt
			}
		}
		// Balance check UNDER the lock: this is the double-spend guard. A
		// negative REAL balance (refund clawback debt) blocks ALL spending,
		// bonus included — the debt gets repaid before the free coins flow.
		if buyerWallet.Balance < 0 || buyerWallet.Balance+buyerWallet.BonusBalance < price {
			return errInsufficientCoins
		}
		// Two-bucket split: promotional coins spend first.
		bonusUsed := min(buyerWallet.BonusBalance, price)
		realUsed := price - bonusUsed

		// Enumerate the delivery set (inside the tx so what we charge for is
		// what we deliver).
		var nodes []deliveryNode
		var singleFile *db.File
		var totalBytes int64
		fileCount := 0
		if item.FileID == nil && item.FolderID == nil {
			// Source content was hard-deleted (FKs SET NULL) after listing.
			return errItemGone
		}
		if item.FileID != nil {
			f, err := q.GetFile(ctx, db.GetFileParams{ID: *item.FileID, OwnerID: item.SellerID})
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return errItemGone
				}
				return err
			}
			if f.BlobSha256 == nil {
				return errItemGone
			}
			singleFile = &f
			totalBytes = f.SizeBytes
			fileCount = 1
		} else {
			root, err := q.GetFolder(ctx, db.GetFolderParams{ID: *item.FolderID, OwnerID: item.SellerID})
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return errItemGone
				}
				return err
			}
			if root.DeletedAt != nil {
				return errItemGone
			}
			nodes = append(nodes, deliveryNode{id: root.ID, name: item.Title, parent: -1})
			for i := 0; i < len(nodes); i++ {
				if len(nodes) > maxDeliveryFolders {
					return errItemTooLarge
				}
				fid := nodes[i].id
				files, err := q.ListLiveFilesInFolder(ctx, db.ListLiveFilesInFolderParams{
					FolderID: &fid, OwnerID: item.SellerID,
				})
				if err != nil {
					return err
				}
				nodes[i].files = files
				fileCount += len(files)
				if fileCount > maxDeliveryFiles {
					return errItemTooLarge
				}
				for _, f := range files {
					totalBytes += f.SizeBytes
				}
				subs, err := q.ListSubfolders(ctx, db.ListSubfoldersParams{OwnerID: item.SellerID, ParentID: &fid})
				if err != nil {
					return err
				}
				for _, sf := range subs {
					nodes = append(nodes, deliveryNode{id: sf.ID, name: sf.Name, parent: i})
				}
			}
		}
		if fileCount == 0 {
			return errEmptyItem
		}

		u, err := q.GetUserByID(ctx, uid)
		if err != nil {
			return err
		}
		if !d.withinQuota(u, totalBytes) {
			return errQuotaExceeded
		}

		// Order BEFORE money: the (buyer,item) unique index aborts a concurrent
		// duplicate here, before a single coin moves.
		order, err = q.CreateMarketOrder(ctx, db.CreateMarketOrderParams{
			ItemID: item.ID, StoreID: item.StoreID, BuyerID: uid, SellerID: item.SellerID,
			PriceCoins: price, SellerCoins: sellerCoins, FeeCoins: feeCoins, ItemTitle: item.Title,
			BonusCoinsUsed: bonusUsed,
		})
		if err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23505" {
				return errAlreadyPurchased
			}
			return err
		}

		// Debit both buckets; one ledger row per bucket actually touched.
		if _, err := q.DebitWalletSplit(ctx, db.DebitWalletSplitParams{
			UserID: uid, RealCoins: realUsed, BonusCoins: bonusUsed,
		}); err != nil {
			return err
		}
		if realUsed > 0 {
			if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
				Bucket: "real",
				UserID: uid, Delta: -realUsed, Kind: "item_purchase", RefID: &order.ID,
			}); err != nil {
				return err
			}
		}
		if bonusUsed > 0 {
			if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
				Bucket: "bonus",
				UserID: uid, Delta: -bonusUsed, Kind: "item_purchase", RefID: &order.ID,
			}); err != nil {
				return err
			}
		}

		// Seller credit, split PRO-RATA by how the buyer paid: only coins that
		// entered the economy as real money may become withdrawable earnings.
		// Promotional coins stay promotional through every hop.
		sellerReal := sellerCoins * realUsed / price
		sellerBonus := sellerCoins - sellerReal
		if _, err := q.CreditWalletSplit(ctx, db.CreditWalletSplitParams{
			UserID: item.SellerID, RealCoins: sellerReal, BonusCoins: sellerBonus,
		}); err != nil {
			return err
		}
		if sellerReal > 0 {
			if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
				Bucket: "real",
				UserID: item.SellerID, Delta: sellerReal, Kind: "item_sale", RefID: &order.ID,
			}); err != nil {
				return err
			}
		}
		if sellerBonus > 0 {
			if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
				Bucket: "bonus",
				UserID: item.SellerID, Delta: sellerBonus, Kind: "item_sale", RefID: &order.ID,
			}); err != nil {
				return err
			}
		}

		// Referral commission: the buyer's inviter gets a cut OF THE PLATFORM
		// FEE (never the seller's share), split by the same pro-rata rule.
		if inviterID != nil && ecfg.Enabled && ecfg.FeeCommissionPct > 0 {
			commission := feeCoins * ecfg.FeeCommissionPct / 100
			if commission > 0 {
				comReal := commission * realUsed / price
				comBonus := commission - comReal
				if _, err := q.CreditWalletSplit(ctx, db.CreditWalletSplitParams{
					UserID: *inviterID, RealCoins: comReal, BonusCoins: comBonus,
				}); err != nil {
					return err
				}
				if comReal > 0 {
					if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
						Bucket: "real",
						UserID: *inviterID, Delta: comReal, Kind: "referral_commission", RefID: &order.ID,
					}); err != nil {
						return err
					}
				}
				if comBonus > 0 {
					if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
						Bucket: "bonus",
						UserID: *inviterID, Delta: comBonus, Kind: "referral_commission", RefID: &order.ID,
					}); err != nil {
						return err
					}
				}
			}
		}
		// First purchase by an invitee pays the inviter's one-time bonus —
		// but ONLY when real money funded it. A purchase paid entirely with
		// the invitee's own free signup coins is exactly the fake-account farm
		// the first-purchase gate exists to stop (sign up, spend the welcome
		// bonus in the inviter's own store, collect 100 coins, repeat).
		if inviterID != nil && realUsed > 0 {
			granted, err := maybeGrantInviterFirstPurchase(ctx, q, ecfg, uid, *inviterID)
			if err != nil {
				return err
			}
			inviterBonus = granted
		}

		// Delivery. Purchases root: check-then-create is race-safe here because
		// the buyer's own wallet lock serializes their purchases.
		destRoot, err := q.FindFolderByName(ctx, db.FindFolderByNameParams{OwnerID: uid, Name: purchasesRootName})
		if err != nil {
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			destRoot, err = q.CreateFolder(ctx, db.CreateFolderParams{OwnerID: uid, Name: purchasesRootName})
			if err != nil {
				return err
			}
		}

		deliver := func(src db.File, destFolder uuid.UUID) error {
			nf, err := q.CloneFileForUserInto(ctx, db.CloneFileForUserIntoParams{
				OwnerID: uid, FolderID: &destFolder, SrcID: src.ID,
			})
			if err != nil {
				return err
			}
			if err := q.IncrementBlobRefcount(ctx, *src.BlobSha256); err != nil {
				return err
			}
			if err := q.AddUsedBytes(ctx, db.AddUsedBytesParams{ID: uid, UsedBytes: src.SizeBytes}); err != nil {
				return err
			}
			srcID := src.ID
			if err := q.InsertOrderFile(ctx, db.InsertOrderFileParams{
				OrderID: order.ID, FileID: nf.ID, SrcFileID: &srcID,
			}); err != nil {
				return err
			}
			deliveredFileIDs = append(deliveredFileIDs, nf.ID)
			return nil
		}

		if singleFile != nil {
			if err := deliver(*singleFile, destRoot.ID); err != nil {
				return err
			}
		} else {
			destIDs := make([]uuid.UUID, len(nodes))
			for i, n := range nodes {
				parentDest := destRoot.ID
				if n.parent >= 0 {
					parentDest = destIDs[n.parent]
				}
				nd, err := q.CreateFolder(ctx, db.CreateFolderParams{OwnerID: uid, ParentID: &parentDest, Name: n.name})
				if err != nil {
					return err
				}
				destIDs[i] = nd.ID
				for _, f := range n.files {
					if err := deliver(f, nd.ID); err != nil {
						return err
					}
				}
			}
			deliveredFolder = &destIDs[0]
			if err := q.SetOrderDeliveredFolder(ctx, db.SetOrderDeliveredFolderParams{
				ID: order.ID, DeliveredFolderID: deliveredFolder,
			}); err != nil {
				return err
			}
			order.DeliveredFolderID = deliveredFolder
		}

		if err := q.IncrementStoreItemSales(ctx, item.ID); err != nil {
			return err
		}
		wb, err := q.GetWallet(ctx, uid)
		if err != nil {
			return err
		}
		newBalance = wb.Balance + wb.BonusBalance // what the buyer can still spend
		return nil
	})
	res := purchaseResult{
		order:           order,
		deliveredFolder: deliveredFolder,
		fileIDs:         deliveredFileIDs,
		newBalance:      newBalance,
	}
	if err == nil && inviterBonus > 0 && inviterID != nil {
		res.inviterID = inviterID
		res.inviterBonus = inviterBonus
	}
	return res, err
}

func (d *Deps) handleBuyItem(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	market, coins := d.marketFlags(r.Context())
	if !market || !coins {
		writeErr(w, http.StatusServiceUnavailable, "market_disabled", "purchases are not available right now")
		return
	}
	itemID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_request", "bad item id")
		return
	}
	// The buyer states the price they SAW. Binding the debit to it closes the
	// render-to-tap repricing window: a seller flipping 2 → 500,000 coins
	// between the sheet opening and the tap gets a 409, never the new price.
	var body struct {
		ExpectedPriceCoins int64 `json:"expected_price_coins"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.ExpectedPriceCoins < 1 {
		writeErr(w, http.StatusBadRequest, "invalid_request", "expected_price_coins required")
		return
	}
	ctx := r.Context()
	item, err := d.St.Q.GetStoreItem(ctx, itemID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "item not found")
		return
	}
	if !item.Active {
		writeErr(w, http.StatusGone, "item_unavailable", "this item is no longer for sale")
		return
	}
	if item.PriceCoins != body.ExpectedPriceCoins {
		writeErr(w, http.StatusConflict, "price_changed",
			"the price of this item changed — please review it again")
		return
	}
	if item.SellerID == uid {
		writeErr(w, http.StatusForbidden, "own_item", "you cannot buy from your own store")
		return
	}
	// Fast pre-check; the unique index inside the tx is the real guarantee.
	if owns, err := d.St.Q.BuyerOwnsItem(ctx, db.BuyerOwnsItemParams{BuyerID: uid, ItemID: itemID}); err == nil && owns {
		writeErr(w, http.StatusConflict, "already_purchased", "you already own this item")
		return
	}

	res, err := d.purchaseItem(ctx, uid, item)

	switch {
	case errors.Is(err, errInsufficientCoins):
		writeErr(w, http.StatusPaymentRequired, "insufficient_coins", "not enough ByteCoins")
		return
	case errors.Is(err, errAlreadyPurchased):
		writeErr(w, http.StatusConflict, "already_purchased", "you already own this item")
		return
	case errors.Is(err, errItemGone), errors.Is(err, errEmptyItem):
		writeErr(w, http.StatusConflict, "item_unavailable", "this item has no content to deliver")
		return
	case errors.Is(err, errItemTooLarge):
		writeErr(w, http.StatusConflict, "item_too_large", "this item is too large to deliver")
		return
	case errors.Is(err, errQuotaExceeded):
		writeErr(w, http.StatusRequestEntityTooLarge, "quota_exceeded", "not enough storage space for this purchase")
		return
	case err != nil:
		d.Log.Error("purchase failed", "err", err, "buyer", uid, "item", itemID)
		writeErr(w, http.StatusInternalServerError, "db_error", "purchase failed, nothing was charged")
		return
	}

	d.notify(ctx, item.SellerID, "market", "You made a sale",
		fmt.Sprintf("%s · +%d ByteCoins", item.Title, res.order.SellerCoins), "/market/sales")
	if res.inviterID != nil && res.inviterBonus > 0 {
		d.notify(ctx, *res.inviterID, "market", "Referral bonus",
			fmt.Sprintf("Your invite made their first purchase — +%d ByteCoins", res.inviterBonus), "/earn/refer")
	}

	resp := map[string]any{
		"order":    orderJSON(res.order),
		"balance":  res.newBalance,
		"file_ids": res.fileIDs,
	}
	if res.deliveredFolder != nil {
		resp["delivered_folder_id"] = *res.deliveredFolder
	}
	writeJSON(w, http.StatusCreated, resp)
}
