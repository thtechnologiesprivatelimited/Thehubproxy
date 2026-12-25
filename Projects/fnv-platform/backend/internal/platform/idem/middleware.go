// Package idem provides the idempotency-key middleware that makes every
// mutating endpoint safe for mobile queue-and-retry (FR-NFR-06/07, SRS
// Section 10). A replay with a seen key returns the stored response
// byte-identical; a reused key with a different body is rejected.
package idem

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

const Header = "Idempotency-Key"

// maxBodyBytes bounds what we buffer for hashing. It must exceed every
// multipart parser limit downstream (bulk uploads parse at 16 MB) — a body
// larger than the buffer would otherwise reach the handler truncated. Big
// media (videos) bypasses this path entirely via presigned upload URLs.
const maxBodyBytes = 32 << 20

func Middleware(pool *pgxpool.Pool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			keyRaw := r.Header.Get(Header)
			if keyRaw == "" {
				writeErr(w, http.StatusBadRequest, "Idempotency-Key header is required on mutating requests")
				return
			}
			key, err := uuid.Parse(keyRaw)
			if err != nil {
				writeErr(w, http.StatusBadRequest, "Idempotency-Key must be a UUID")
				return
			}

			body, err := io.ReadAll(io.LimitReader(r.Body, maxBodyBytes))
			if err != nil {
				writeErr(w, http.StatusBadRequest, "unreadable request body")
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
			sum := sha256.Sum256(append([]byte(r.Method+" "+r.URL.Path+"\n"), body...))
			reqHash := hex.EncodeToString(sum[:])

			ctx := r.Context()
			scope, err := tenancy.FromContext(ctx)
			if err != nil {
				writeErr(w, http.StatusUnauthorized, "unauthenticated")
				return
			}

			claimed, err := claim(ctx, pool, scope, key, r.URL.Path, reqHash)
			if err != nil {
				writeErr(w, http.StatusInternalServerError, "idempotency check failed")
				return
			}

			switch claimed.outcome {
			case outcomeReplay:
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Idempotent-Replay", "true")
				w.WriteHeader(claimed.status)
				_, _ = w.Write(claimed.body)
				return
			case outcomeMismatch:
				writeErr(w, http.StatusUnprocessableEntity, "Idempotency-Key was already used with a different request")
				return
			case outcomeInFlight:
				w.Header().Set("Retry-After", "2")
				writeErr(w, http.StatusConflict, "request with this Idempotency-Key is in flight")
				return
			}

			rec := &recorder{ResponseWriter: w, status: http.StatusOK}
			next.ServeHTTP(rec, r)

			// Store only successful outcomes; a failed attempt may be retried
			// with the same key and succeed.
			if rec.status < 500 {
				_ = complete(ctx, pool, scope, key, rec.status, rec.buf.Bytes())
			} else {
				_ = release(ctx, pool, scope, key)
			}
		})
	}
}

type outcome int

const (
	outcomeProceed outcome = iota
	outcomeReplay
	outcomeMismatch
	outcomeInFlight
)

type claimResult struct {
	outcome outcome
	status  int
	body    []byte
}

func claim(ctx tenancyCtx, pool *pgxpool.Pool, scope tenancy.Scope, key uuid.UUID, endpoint, reqHash string) (claimResult, error) {
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		return claimResult{}, err
	}
	defer tx.Rollback(ctx)

	// ON CONFLICT DO NOTHING keeps the transaction healthy on a duplicate key
	// (a plain unique-violation error would abort it and poison the follow-up
	// SELECT).
	tag, err := tx.Exec(ctx, `
		INSERT INTO idempotency_keys (tenant_id, key, endpoint, request_hash)
		VALUES ($1, $2, $3, $4)
		ON CONFLICT (tenant_id, key) DO NOTHING`,
		scope.TenantID, key, endpoint, reqHash)
	if err != nil {
		return claimResult{}, err
	}
	if tag.RowsAffected() == 1 {
		return claimResult{outcome: outcomeProceed}, tx.Commit(ctx)
	}

	var state, storedHash string
	var status *int
	var body []byte
	if err := tx.QueryRow(ctx, `
		SELECT state, request_hash, response_status, response_body
		FROM idempotency_keys WHERE tenant_id = $1 AND key = $2`,
		scope.TenantID, key).Scan(&state, &storedHash, &status, &body); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return claimResult{outcome: outcomeInFlight}, nil
		}
		return claimResult{}, err
	}
	if storedHash != reqHash {
		return claimResult{outcome: outcomeMismatch}, nil
	}
	if state == "completed" && status != nil {
		return claimResult{outcome: outcomeReplay, status: *status, body: body}, nil
	}
	return claimResult{outcome: outcomeInFlight}, nil
}

func complete(ctx tenancyCtx, pool *pgxpool.Pool, scope tenancy.Scope, key uuid.UUID, status int, body []byte) error {
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
		UPDATE idempotency_keys
		SET state = 'completed', response_status = $3, response_body = $4
		WHERE tenant_id = $1 AND key = $2`,
		scope.TenantID, key, status, body); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func release(ctx tenancyCtx, pool *pgxpool.Pool, scope tenancy.Scope, key uuid.UUID) error {
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
		DELETE FROM idempotency_keys
		WHERE tenant_id = $1 AND key = $2 AND state = 'in_flight'`,
		scope.TenantID, key); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

type recorder struct {
	http.ResponseWriter
	status int
	buf    bytes.Buffer
}

func (r *recorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (r *recorder) Write(b []byte) (int, error) {
	r.buf.Write(b)
	return r.ResponseWriter.Write(b)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(`{"error":` + jsonString(msg) + `}`))
}

func jsonString(s string) string {
	b, _ := jsonMarshal(s)
	return string(b)
}
