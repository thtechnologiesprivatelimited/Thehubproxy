package blobstore

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"
)

// Local stores blobs as files under a base directory, sharded by the first two
// hex chars of the key to keep directories small.
type Local struct {
	base string
}

func NewLocal(base string) (*Local, error) {
	if err := os.MkdirAll(base, 0o755); err != nil {
		return nil, fmt.Errorf("blobstore: mkdir %s: %w", base, err)
	}
	return &Local{base: base}, nil
}

func (l *Local) Backend() string { return "local" }

func (l *Local) path(key string) string {
	shard := "_"
	if len(key) >= 2 {
		shard = key[:2]
	}
	return filepath.Join(l.base, shard, key)
}

func (l *Local) Put(_ context.Context, key string, r io.Reader, _ int64) (int64, error) {
	p := l.path(key)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return 0, err
	}
	// Write to a temp file then rename — atomic, no partial blobs on crash.
	tmp, err := os.CreateTemp(filepath.Dir(p), ".tmp-*")
	if err != nil {
		return 0, err
	}
	defer os.Remove(tmp.Name())
	n, err := io.Copy(tmp, r)
	if err != nil {
		tmp.Close()
		return 0, err
	}
	if err := tmp.Close(); err != nil {
		return 0, err
	}
	if err := os.Rename(tmp.Name(), p); err != nil {
		return 0, err
	}
	return n, nil
}

func (l *Local) Open(_ context.Context, key string) (io.ReadSeekCloser, int64, error) {
	f, err := os.Open(l.path(key))
	if err != nil {
		return nil, 0, err
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, 0, err
	}
	return f, info.Size(), nil
}

func (l *Local) Delete(_ context.Context, key string) error {
	err := os.Remove(l.path(key))
	if os.IsNotExist(err) {
		return nil
	}
	return err
}

// Local disk can't hand out direct client URLs, so presign is unsupported and
// the caller proxies through the API (dev / single-box path).
func (l *Local) PresignGet(_ context.Context, _ string, _ time.Duration, _, _ string, _ bool) (string, bool, error) {
	return "", false, nil
}

func (l *Local) PresignPut(_ context.Context, _ string, _ time.Duration) (string, bool, error) {
	return "", false, nil
}

func (l *Local) Stat(_ context.Context, key string) (int64, bool, error) {
	info, err := os.Stat(l.path(key))
	if err != nil {
		if os.IsNotExist(err) {
			return 0, false, nil
		}
		return 0, false, err
	}
	return info.Size(), true, nil
}
