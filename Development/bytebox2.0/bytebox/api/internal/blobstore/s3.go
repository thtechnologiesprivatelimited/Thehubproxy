package blobstore

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// S3 stores blobs in any S3-compatible backend (Cloudflare R2 in production).
// minio-go maps cleanly onto the Store interface: GetObject returns a
// *minio.Object which already satisfies io.ReadSeekCloser.
type S3 struct {
	client *minio.Client
	bucket string
}

// NewS3 builds the client and ensures the bucket exists. endpoint may include a
// scheme (https://…); minio wants host-only + a secure flag.
func NewS3(endpoint, region, bucket, accessKey, secretKey string) (*S3, error) {
	secure := true
	host := endpoint
	switch {
	case strings.HasPrefix(endpoint, "https://"):
		host = strings.TrimPrefix(endpoint, "https://")
	case strings.HasPrefix(endpoint, "http://"):
		host = strings.TrimPrefix(endpoint, "http://")
		secure = false
	}
	host = strings.TrimSuffix(host, "/")

	client, err := minio.New(host, &minio.Options{
		Creds:  credentials.NewStaticV4(accessKey, secretKey, ""),
		Secure: secure,
		Region: region,
	})
	if err != nil {
		return nil, fmt.Errorf("blobstore: s3 client: %w", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	// The bucket probe is advisory, not a boot gate. HeadBucket is a
	// bucket-level call that a correctly-working setup can still refuse (R2
	// tokens scoped to object read/write only), and an account-level storage
	// outage must not become a restart loop that takes auth, chat, channels and
	// every other DB-backed endpoint down with it. When storage is genuinely
	// unavailable the per-request calls below surface it as a 5xx on the file
	// endpoints alone, which is the correct blast radius.
	if exists, err := client.BucketExists(ctx, bucket); err != nil {
		slog.Warn("blobstore: bucket check failed, continuing with object storage degraded",
			"bucket", bucket, "endpoint", host, "err", err)
	} else if !exists {
		if err := client.MakeBucket(ctx, bucket, minio.MakeBucketOptions{Region: region}); err != nil {
			return nil, fmt.Errorf("blobstore: make bucket %q: %w", bucket, err)
		}
	}

	return &S3{client: client, bucket: bucket}, nil
}

func (s *S3) Backend() string { return "s3" }

func (s *S3) Put(ctx context.Context, key string, r io.Reader, size int64) (int64, error) {
	// A known size lets minio stream in bounded part buffers; size<0 falls back
	// to the (memory-hungry) unknown-length path, so callers should pass it.
	opts := minio.PutObjectOptions{}
	if size < 0 {
		// Cap the part-buffer so an unknown-length stream can't balloon memory.
		opts.PartSize = 16 * 1024 * 1024
	}
	info, err := s.client.PutObject(ctx, s.bucket, key, r, size, opts)
	if err != nil {
		return 0, err
	}
	return info.Size, nil
}

func (s *S3) Open(ctx context.Context, key string) (io.ReadSeekCloser, int64, error) {
	obj, err := s.client.GetObject(ctx, s.bucket, key, minio.GetObjectOptions{})
	if err != nil {
		return nil, 0, err
	}
	stat, err := obj.Stat()
	if err != nil {
		_ = obj.Close()
		return nil, 0, err
	}
	return obj, stat.Size, nil
}

func (s *S3) Delete(ctx context.Context, key string) error {
	return s.client.RemoveObject(ctx, s.bucket, key, minio.RemoveObjectOptions{})
}

func (s *S3) PresignGet(ctx context.Context, key string, ttl time.Duration, mime, downloadName string, inline bool) (string, bool, error) {
	reqParams := url.Values{}
	if downloadName != "" {
		disp := "attachment"
		if inline {
			disp = "inline"
		}
		reqParams.Set("response-content-disposition", disp+`; filename="`+presignSafeName(downloadName)+`"`)
	}
	if mime != "" {
		reqParams.Set("response-content-type", mime)
	}
	u, err := s.client.PresignedGetObject(ctx, s.bucket, key, ttl, reqParams)
	if err != nil {
		return "", false, err
	}
	return u.String(), true, nil
}

func (s *S3) PresignPut(ctx context.Context, key string, ttl time.Duration) (string, bool, error) {
	u, err := s.client.PresignedPutObject(ctx, s.bucket, key, ttl)
	if err != nil {
		return "", false, err
	}
	return u.String(), true, nil
}

func (s *S3) Stat(ctx context.Context, key string) (int64, bool, error) {
	info, err := s.client.StatObject(ctx, s.bucket, key, minio.StatObjectOptions{})
	if err != nil {
		resp := minio.ToErrorResponse(err)
		if resp.StatusCode == http.StatusNotFound || resp.Code == "NoSuchKey" {
			return 0, false, nil
		}
		return 0, false, err
	}
	return info.Size, true, nil
}

// presignSafeName strips characters that would break a Content-Disposition value.
func presignSafeName(name string) string {
	r := strings.NewReplacer(`"`, "", "\n", "", "\r", "")
	return r.Replace(name)
}
