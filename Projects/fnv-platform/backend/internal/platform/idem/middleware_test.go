package idem_test

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/idem"
	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// withScope simulates the auth middleware installing the tenant scope before
// the idempotency layer runs.
func withScope(scope tenancy.Scope, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r.WithContext(tenancy.WithScope(r.Context(), scope)))
	})
}

func newReq(method, path string, body []byte, idemKey string) *http.Request {
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	if idemKey != "" {
		req.Header.Set(idem.Header, idemKey)
	}
	return req
}

func TestIdempotentReplay(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)

	var calls int32
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"id":"rec-1"}`))
	})
	scope, _ := tenancy.FromContext(ctx)
	srv := withScope(scope, idem.Middleware(pool)(handler))

	key := uuid.NewString()
	body := []byte(`{"item":"apple","qty":"10.000"}`)

	// First send: handler runs.
	r1 := httptest.NewRecorder()
	srv.ServeHTTP(r1, newReq(http.MethodPost, "/api/v1/purchases", body, key))
	if r1.Code != http.StatusCreated || atomic.LoadInt32(&calls) != 1 {
		t.Fatalf("first send: code=%d calls=%d", r1.Code, calls)
	}

	// Replay (kill-app-mid-sync double send): handler must NOT run again;
	// response must be byte-identical (FR-NFR-07, TC-NFR-05).
	r2 := httptest.NewRecorder()
	srv.ServeHTTP(r2, newReq(http.MethodPost, "/api/v1/purchases", body, key))
	if atomic.LoadInt32(&calls) != 1 {
		t.Fatalf("handler ran on replay: calls=%d", calls)
	}
	if r2.Code != http.StatusCreated || r2.Body.String() != r1.Body.String() {
		t.Fatalf("replay mismatch: code=%d body=%q", r2.Code, r2.Body.String())
	}
	if r2.Header().Get("Idempotent-Replay") != "true" {
		t.Fatal("replay must be marked with Idempotent-Replay header")
	}

	// Same key, mutated body: rejected, handler untouched.
	r3 := httptest.NewRecorder()
	srv.ServeHTTP(r3, newReq(http.MethodPost, "/api/v1/purchases", []byte(`{"item":"apple","qty":"999.000"}`), key))
	if r3.Code != http.StatusUnprocessableEntity || atomic.LoadInt32(&calls) != 1 {
		t.Fatalf("mutated-body reuse: code=%d calls=%d", r3.Code, calls)
	}

	// Missing key on a mutating route: rejected.
	r4 := httptest.NewRecorder()
	srv.ServeHTTP(r4, newReq(http.MethodPost, "/api/v1/purchases", body, ""))
	if r4.Code != http.StatusBadRequest {
		t.Fatalf("missing key: code=%d", r4.Code)
	}
}

func TestFailedAttemptCanRetry(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)

	var calls int32
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&calls, 1) == 1 {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":"transient"}`))
			return
		}
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"id":"rec-2"}`))
	})
	scope, _ := tenancy.FromContext(ctx)
	srv := withScope(scope, idem.Middleware(pool)(handler))

	key := uuid.NewString()
	body := []byte(`{"x":1}`)

	r1 := httptest.NewRecorder()
	srv.ServeHTTP(r1, newReq(http.MethodPost, "/x", body, key))
	if r1.Code != http.StatusInternalServerError {
		t.Fatalf("first attempt: %d", r1.Code)
	}

	// A 5xx must not poison the key: the retry runs the handler again.
	r2 := httptest.NewRecorder()
	srv.ServeHTTP(r2, newReq(http.MethodPost, "/x", body, key))
	if r2.Code != http.StatusCreated || atomic.LoadInt32(&calls) != 2 {
		t.Fatalf("retry after failure: code=%d calls=%d", r2.Code, calls)
	}
}
