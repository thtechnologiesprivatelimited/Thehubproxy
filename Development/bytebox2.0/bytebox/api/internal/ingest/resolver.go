package ingest

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

// Resolved is what the TeraBox resolver (self-hosted Cloudflare Worker) returns
// for a share link: the direct, signed CDN URL plus file metadata.
type Resolved struct {
	OK     bool   `json:"ok"`
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	FsID   string `json:"fs_id"`
	Md5    string `json:"md5"`
	CDNURL string `json:"cdn_url"`
	// HLS is the in-player streaming ladder, when the share has one. It is the
	// fast path: its CDN is not throttled, unlike CDNURL. See hls.go.
	HLS *ResolvedHLS `json:"hls"`
	// Referer is the TeraBox origin the resolve happened against; the segment
	// CDN wants it echoed back.
	Referer string `json:"referer"`
	// Error carries a stable code from the resolver on failure:
	// verify_required | jstoken_expired | region_locked | no_files | ...
	Error string `json:"error"`
}

// ResolvedHLS is a playable rendition: an ordered list of MPEG-TS segment URLs.
type ResolvedHLS struct {
	Type     string   `json:"type"` // e.g. M3U8_AUTO_480
	Segments []string `json:"segments"`
}

// resolverClient talks to the Worker. The Worker holds the ndus cookie pool, so
// this side stays credential-free.
type resolverClient struct {
	baseURL string
	secret  string // optional shared secret sent as X-Resolver-Token
	http    *http.Client
}

func newResolverClient(baseURL, secret string) *resolverClient {
	return &resolverClient{
		baseURL: baseURL,
		secret:  secret,
		// Resolving is a handful of small requests; the big download is separate.
		http: &http.Client{Timeout: 45 * time.Second},
	}
}

// Resolve asks the Worker to turn a share URL into a CDN URL. shareURL is the
// original link the user pasted (any TeraBox mirror host).
func (c *resolverClient) Resolve(ctx context.Context, shareURL string) (*Resolved, error) {
	if c.baseURL == "" {
		return nil, fmt.Errorf("resolver: TERABOX_RESOLVER_URL not configured")
	}
	u := fmt.Sprintf("%s?mode=resolve&url=%s", c.baseURL, url.QueryEscape(shareURL))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	if c.secret != "" {
		req.Header.Set("X-Resolver-Token", c.secret)
	}
	req.Header.Set("Accept", "application/json")

	res, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("resolver: request failed: %w", err)
	}
	defer res.Body.Close()

	var out Resolved
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return nil, fmt.Errorf("resolver: bad response (http %d): %w", res.StatusCode, err)
	}
	if !out.OK && out.Error == "" {
		out.Error = fmt.Sprintf("resolver_http_%d", res.StatusCode)
	}
	return &out, nil
}
