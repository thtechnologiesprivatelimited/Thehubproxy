package httpapi

import (
	"context"
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// AdMob rewarded-ad server-side verification (SSV). Ported from the proven
// Unfyltered implementation: Google signs the callback query with a rotating
// ECDSA-P256 key set published at gstatic; the signed message is every query
// parameter BEFORE &signature=, percent-decoded, in received order.

// ssvKeysURL is overridable via SSV_KEYS_URL so local E2E can point the
// verifier at a fixture server with its own keypair.
var ssvKeysURL = func() string {
	if v := os.Getenv("SSV_KEYS_URL"); v != "" {
		return v
	}
	return "https://www.gstatic.com/admob/reward/verifier-keys.json"
}()

const ssvKeysTTL = 12 * time.Hour

// ssvUnknownKeyCooldown bounds the force-refresh-on-unknown-key_id path: the
// endpoint is public, so without it every hit carrying a bogus key_id would
// trigger a synchronous gstatic fetch while holding the cache mutex.
const ssvUnknownKeyCooldown = time.Minute

var ssvKeyCache struct {
	mu      sync.Mutex
	keys    map[int64]*ecdsa.PublicKey
	fetched time.Time
}

// ssvResetKeyCache clears the cache (tests swap ssvKeysURL between fixtures).
func ssvResetKeyCache() {
	ssvKeyCache.mu.Lock()
	defer ssvKeyCache.mu.Unlock()
	ssvKeyCache.keys = nil
	ssvKeyCache.fetched = time.Time{}
}

func ssvFetchKeys(ctx context.Context) (map[int64]*ecdsa.PublicKey, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ssvKeysURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("verifier keys fetch: status %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	var doc struct {
		Keys []struct {
			KeyID int64  `json:"keyId"`
			Pem   string `json:"pem"`
		} `json:"keys"`
	}
	if err := json.Unmarshal(body, &doc); err != nil {
		return nil, err
	}
	keys := make(map[int64]*ecdsa.PublicKey, len(doc.Keys))
	for _, k := range doc.Keys {
		block, _ := pem.Decode([]byte(k.Pem))
		if block == nil {
			continue
		}
		pub, err := x509.ParsePKIXPublicKey(block.Bytes)
		if err != nil {
			continue
		}
		if ec, ok := pub.(*ecdsa.PublicKey); ok {
			keys[k.KeyID] = ec
		}
	}
	if len(keys) == 0 {
		return nil, errors.New("verifier keys: none parsed")
	}
	return keys, nil
}

// ssvVerifierKey returns the public key for key_id, refreshing the 12h cache —
// and force-refreshing on an unknown id (Google rotates keys), at most once
// per ssvUnknownKeyCooldown so unknown-id floods can't amplify into a fetch
// per request.
func ssvVerifierKey(ctx context.Context, keyID int64) (*ecdsa.PublicKey, error) {
	ssvKeyCache.mu.Lock()
	defer ssvKeyCache.mu.Unlock()
	fresh := ssvKeyCache.keys != nil && time.Since(ssvKeyCache.fetched) < ssvKeysTTL
	if fresh {
		if k, ok := ssvKeyCache.keys[keyID]; ok {
			return k, nil
		}
		if time.Since(ssvKeyCache.fetched) < ssvUnknownKeyCooldown {
			return nil, errors.New("unknown key_id")
		}
	}
	keys, err := ssvFetchKeys(ctx)
	if err != nil {
		if fresh {
			return nil, errors.New("unknown key_id")
		}
		return nil, err
	}
	ssvKeyCache.keys = keys
	ssvKeyCache.fetched = time.Now()
	if k, ok := keys[keyID]; ok {
		return k, nil
	}
	return nil, errors.New("unknown key_id")
}

// ssvMessage extracts the signed content from the raw query string: every
// parameter BEFORE the signature param, in the order received, percent-decoded
// (matches Google's reference verifier). ok=false when the query doesn't end
// in ...&signature=...&key_id=... shape.
func ssvMessage(rawQuery string) (string, bool) {
	idx := strings.Index(rawQuery, "&signature=")
	if idx <= 0 {
		return "", false
	}
	parts := strings.Split(rawQuery[:idx], "&")
	decoded := make([]string, 0, len(parts))
	for _, p := range parts {
		name, val, _ := strings.Cut(p, "=")
		dn, err1 := url.QueryUnescape(name)
		dv, err2 := url.QueryUnescape(val)
		if err1 != nil || err2 != nil {
			return "", false
		}
		decoded = append(decoded, dn+"="+dv)
	}
	return strings.Join(decoded, "&"), true
}

// ssvVerify checks the websafe-base64 DER ECDSA-SHA256 signature over msg.
func ssvVerify(msg, signature string, key *ecdsa.PublicKey) bool {
	if key == nil {
		return false
	}
	sig, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(signature, "="))
	if err != nil {
		return false
	}
	digest := sha256.Sum256([]byte(msg))
	return ecdsa.VerifyASN1(key, digest[:], sig)
}
