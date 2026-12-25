package revenuecat

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sync"
	"time"
)

const apiBase = "https://api.revenuecat.com/v2"

// Client is a server-to-server RevenueCat REST client.
//
// SECURITY: the /sync endpoint re-fetches state through THIS client with the
// project secret key instead of trusting a client-supplied CustomerInfo blob.
// A client-supplied blob is an entitlement-forgery hole -- any authed user
// could POST a crafted body awarding themselves perpetual premium. The secret
// key is something the client can never hold.
type Client struct {
	secret    string
	projectID string
	http      *http.Client

	mu        sync.Mutex
	entMap    map[string]string // entitlement id -> lookup_key
	prodMap   map[string]string // product id     -> store_identifier
	cachedAt  time.Time
}

// cacheTTL bounds the id->name maps. Unfyltered caches these for the process
// lifetime, which means a newly added SKU stays invisible to reconciliation
// until a redeploy; a TTL makes a catalog change self-healing.
const cacheTTL = 10 * time.Minute

func New(secret, projectID string) *Client {
	return &Client{
		secret:    secret,
		projectID: projectID,
		http:      &http.Client{Timeout: 10 * time.Second},
	}
}

// Configured reports whether the client can talk to RevenueCat. Nil-safe.
func (c *Client) Configured() bool {
	return c != nil && c.secret != "" && c.projectID != ""
}

func (c *Client) get(ctx context.Context, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, apiBase+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.secret)
	req.Header.Set("Accept", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		// Propagate rather than degrading to "free" -- a 5xx must never look
		// like a cancelled subscription.
		return fmt.Errorf("revenuecat: %s -> status %d", path, resp.StatusCode)
	}
	return json.Unmarshal(body, out)
}

type listResp[T any] struct {
	Items []T `json:"items"`
}

type entitlementItem struct {
	ID        string `json:"id"`
	LookupKey string `json:"lookup_key"`
}

type activeEntitlement struct {
	EntitlementID string `json:"entitlement_id"`
	ExpiresAt     int64  `json:"expires_at"`
}

type productItem struct {
	ID              string `json:"id"`
	StoreIdentifier string `json:"store_identifier"`
}

type subscriptionItem struct {
	ProductID  string `json:"product_id"`
	GivesAccess bool  `json:"gives_access"`
	Store      string `json:"store"`
}

// State is RevenueCat's authoritative answer for one customer.
type State struct {
	Active    bool
	ExpiresAt *time.Time
	ProductID string // store identifier, raw (may carry a ':basePlan' suffix)
	Store     string
}

func (c *Client) maps(ctx context.Context) (ents, prods map[string]string, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entMap != nil && time.Since(c.cachedAt) < cacheTTL {
		return c.entMap, c.prodMap, nil
	}
	var er listResp[entitlementItem]
	if err = c.get(ctx, "/projects/"+c.projectID+"/entitlements?limit=100", &er); err != nil {
		return nil, nil, err
	}
	var pr listResp[productItem]
	if err = c.get(ctx, "/projects/"+c.projectID+"/products?limit=200", &pr); err != nil {
		return nil, nil, err
	}
	c.entMap = make(map[string]string, len(er.Items))
	for _, e := range er.Items {
		c.entMap[e.ID] = e.LookupKey
	}
	c.prodMap = make(map[string]string, len(pr.Items))
	for _, p := range pr.Items {
		c.prodMap[p.ID] = p.StoreIdentifier
	}
	c.cachedAt = time.Now()
	return c.entMap, c.prodMap, nil
}

// Fetch returns RevenueCat's authoritative state for appUserID.
//
// Only an entitlement that maps to our `premium` lookup key counts -- an
// unknown entitlement never grants.
func (c *Client) Fetch(ctx context.Context, appUserID string) (State, error) {
	var st State
	if !c.Configured() {
		return st, fmt.Errorf("revenuecat: not configured")
	}
	entMap, prodMap, err := c.maps(ctx)
	if err != nil {
		return st, err
	}
	uid := url.PathEscape(appUserID)

	var act listResp[activeEntitlement]
	if err := c.get(ctx, "/projects/"+c.projectID+"/customers/"+uid+"/active_entitlements?limit=50", &act); err != nil {
		return st, err
	}
	var maxExp int64
	for _, it := range act.Items {
		if entMap[it.EntitlementID] != PlanPremium {
			continue // don't grant on an entitlement we don't recognise
		}
		st.Active = true
		// Track expiry only across entitlements that actually granted, so an
		// unrelated entitlement can't inflate the premium expiry.
		if it.ExpiresAt > maxExp {
			maxExp = it.ExpiresAt
		}
	}
	if !st.Active {
		return st, nil
	}
	if maxExp > 0 {
		t := time.UnixMilli(maxExp).UTC()
		st.ExpiresAt = &t
	}

	// Product/store resolution. This failure MUST propagate: an active
	// entitlement with an empty ProductID makes syncUserFromRC skip the grant
	// entirely (an empty external_id would pin premium forever), so swallowing
	// the error here turned a transient RC 5xx into a silent no-grant — and in
	// the TRANSFER path, into a sender revoked with the recipient given
	// nothing. An error lets the webhook retry / the client re-poll instead.
	var subs listResp[subscriptionItem]
	if err := c.get(ctx, "/projects/"+c.projectID+"/customers/"+uid+"/subscriptions?limit=50", &subs); err != nil {
		return st, fmt.Errorf("resolve product: %w", err)
	}
	for _, s := range subs.Items {
		if !s.GivesAccess {
			continue
		}
		if ident := prodMap[s.ProductID]; ident != "" && PlanFor(ident) != "" {
			st.ProductID = ident
			st.Store = s.Store
			break
		}
	}
	return st, nil
}
