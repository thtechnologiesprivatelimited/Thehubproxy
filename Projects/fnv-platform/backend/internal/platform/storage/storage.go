// Package storage is the media byte store behind media_assets. Keys follow
// tenants/{tid}/{kind}/{yyyy}/{mm}/{uuid} (FR-TEN-06); access control lives
// at the API layer (media_assets + RBAC), never in the backend itself.
//
// Backends: filesystem (dev and single-box deployments; MEDIA_ROOT) now,
// S3-compatible for scaled deployments later behind the same interface.
package storage

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
)

type Store interface {
	Put(ctx context.Context, key string, r io.Reader) error
	Get(ctx context.Context, key string) (io.ReadCloser, error)
}

// Key builds the canonical storage key.
func Key(tenantID uuid.UUID, kind string, id uuid.UUID, now time.Time) string {
	return fmt.Sprintf("tenants/%s/%s/%04d/%02d/%s", tenantID, kind, now.Year(), int(now.Month()), id)
}

type FS struct {
	Root string
}

func NewFS(root string) (*FS, error) {
	if root == "" {
		root = "./data/media"
	}
	if err := os.MkdirAll(root, 0o750); err != nil {
		return nil, err
	}
	return &FS{Root: root}, nil
}

func (f *FS) path(key string) (string, error) {
	clean := filepath.Clean(key)
	if strings.Contains(clean, "..") || filepath.IsAbs(clean) {
		return "", fmt.Errorf("storage: invalid key")
	}
	return filepath.Join(f.Root, clean), nil
}

func (f *FS) Put(_ context.Context, key string, r io.Reader) error {
	p, err := f.path(key)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return err
	}
	tmp := p + ".tmp"
	w, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o640)
	if err != nil {
		return err
	}
	if _, err := io.Copy(w, r); err != nil {
		_ = w.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

func (f *FS) Get(_ context.Context, key string) (io.ReadCloser, error) {
	p, err := f.path(key)
	if err != nil {
		return nil, err
	}
	return os.Open(p)
}
