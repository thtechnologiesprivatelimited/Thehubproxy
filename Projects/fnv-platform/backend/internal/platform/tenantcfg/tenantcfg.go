// Package tenantcfg provides typed access to per-tenant branding (FR-TEN-02)
// and configuration knobs (FR-TEN-04) stored as JSONB on the tenants row.
package tenantcfg

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// DefaultPrimaryColor is the Nilgiri brand green; applied when a tenant has
// not chosen its own colour.
const DefaultPrimaryColor = "#0F6E56"

// Branding flows to the admin panel shell, mobile theming, labels, and the
// GST invoice PDF at runtime — no per-tenant builds. The identity fields
// (legal name, GSTIN, address, bank details, footer/terms) are what the inv
// module renders on the invoice header/footer; the label footer is consumed
// today by the bar (label printing) module.
type Branding struct {
	// Shell + theming.
	BusinessName string `json:"business_name"`
	// LogoAssetID is a URL or opaque asset reference (no upload pipeline here;
	// the admin UI stores whatever string the operator provides).
	LogoAssetID  string `json:"logo_asset_id,omitempty"`
	PrimaryColor string `json:"primary_color,omitempty"`

	// Invoice / legal identity (rendered on the GST invoice PDF).
	LegalName     string `json:"legal_name,omitempty"`
	GSTIN         string `json:"gstin,omitempty"`
	PAN           string `json:"pan,omitempty"`
	AddressLine1  string `json:"address_line1,omitempty"`
	AddressLine2  string `json:"address_line2,omitempty"`
	City          string `json:"city,omitempty"`
	State         string `json:"state,omitempty"`
	StateCode     string `json:"state_code,omitempty"` // GST state code, for place-of-supply
	Pincode       string `json:"pincode,omitempty"`
	Phone         string `json:"phone,omitempty"`
	Email         string `json:"email,omitempty"`
	InvoiceHeader string `json:"invoice_header,omitempty"`
	InvoiceFooter string `json:"invoice_footer,omitempty"`
	InvoiceTerms  string `json:"invoice_terms,omitempty"`

	// Bank details for the invoice remittance block.
	BankName      string `json:"bank_name,omitempty"`
	BankAccountNo string `json:"bank_account_no,omitempty"`
	BankIFSC      string `json:"bank_ifsc,omitempty"`
	BankBranch    string `json:"bank_branch,omitempty"`

	// LabelFooter is consumed by the label-printing (bar) module.
	LabelFooter string `json:"label_footer,omitempty"`
}

// Config carries the FR-TEN-04 operational knobs. Zero values fall back to
// Defaults. Every field here has a real runtime consumer:
//   - WastageWindowDays: grd (learned-wastage window)
//   - RTVWindowDays:      rtv (return-window enforcement)
//   - PurchaseFormula:    pur (additive vs yield gross-up; DEFAULT additive)
//   - DefaultBufferPct:   pur (buffer for an item whose own buffer_pct is NULL)
//   - InvoiceSeries:      inv (invoice number series/prefix suffix)
//   - DayCloseTime:       day-close scheduling proposal (Q-09)
//   - EnabledChannels:    tenant channel allow-list surfaced to the client
type Config struct {
	WastageWindowDays           int      `json:"wastage_window_days,omitempty"` // FR-GRD-06: 7..90
	DefaultBufferPct            string   `json:"default_buffer_pct,omitempty"`  // decimal string
	DayCloseTime                string   `json:"day_close_time,omitempty"`      // "22:00" IST proposal per Q-09
	InvoiceSeries               string   `json:"invoice_series,omitempty"`      // invoice number prefix/series
	PurchaseFormula             string   `json:"purchase_formula,omitempty"`    // additive | yield (FR-PUR-01)
	EnabledChannels             []string `json:"enabled_channels,omitempty"`
	RTVWindowDays               int      `json:"rtv_window_days,omitempty"`                // FR-RTV-14 default 7
	CountStalenessDays          int      `json:"count_staleness_days,omitempty"`           // FR-STK-12: purchase list warns when an item has no stock count within this many days (default 7)
	PackingIdleThresholdMinutes int      `json:"packing_idle_threshold_minutes,omitempty"` // FR-PCK-09: packing board flags a line idle past this many minutes (default 45)
	ItemCategories              []string `json:"item_categories,omitempty"`                // FR-ITM-01/A-05: starts Fruit+Vegetable, Admin-extensible without code changes
}

func Defaults() Config {
	return Config{
		WastageWindowDays:           30,
		DefaultBufferPct:            "0",
		DayCloseTime:                "22:00",
		PurchaseFormula:             "additive",
		EnabledChannels:             []string{"BLINKIT", "FLIPKART"},
		RTVWindowDays:               7,
		PackingIdleThresholdMinutes: 45,
		ItemCategories:              []string{"Fruit", "Vegetable"},
	}
}

// merged returns cfg with zero-valued fields replaced by defaults.
func merged(cfg Config) Config {
	def := Defaults()
	if cfg.WastageWindowDays == 0 {
		cfg.WastageWindowDays = def.WastageWindowDays
	}
	if cfg.DefaultBufferPct == "" {
		cfg.DefaultBufferPct = def.DefaultBufferPct
	}
	if cfg.DayCloseTime == "" {
		cfg.DayCloseTime = def.DayCloseTime
	}
	if cfg.PurchaseFormula == "" {
		cfg.PurchaseFormula = def.PurchaseFormula
	}
	if len(cfg.EnabledChannels) == 0 {
		cfg.EnabledChannels = def.EnabledChannels
	}
	if cfg.RTVWindowDays == 0 {
		cfg.RTVWindowDays = def.RTVWindowDays
	}
	if cfg.PackingIdleThresholdMinutes == 0 {
		cfg.PackingIdleThresholdMinutes = def.PackingIdleThresholdMinutes
	}
	if len(cfg.ItemCategories) == 0 {
		cfg.ItemCategories = def.ItemCategories
	}
	return cfg
}

// mergedBranding fills the primary colour default so the shell always has a
// colour even for a brand-new tenant.
func mergedBranding(b Branding) Branding {
	if b.PrimaryColor == "" {
		b.PrimaryColor = DefaultPrimaryColor
	}
	return b
}

func Load(ctx context.Context, tx pgx.Tx) (Branding, Config, error) {
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return Branding{}, Config{}, err
	}
	var brandingJSON, configJSON []byte
	if err := tx.QueryRow(ctx,
		`SELECT branding, config FROM tenants WHERE id = $1`, scope.TenantID,
	).Scan(&brandingJSON, &configJSON); err != nil {
		return Branding{}, Config{}, err
	}
	var b Branding
	var c Config
	if err := json.Unmarshal(brandingJSON, &b); err != nil {
		return Branding{}, Config{}, err
	}
	if err := json.Unmarshal(configJSON, &c); err != nil {
		return Branding{}, Config{}, err
	}
	return mergedBranding(b), merged(c), nil
}

func SaveBranding(ctx context.Context, tx pgx.Tx, b Branding) error {
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(b)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx,
		`UPDATE tenants SET branding = $2, updated_at = now() WHERE id = $1`,
		scope.TenantID, raw)
	return err
}

func SaveConfig(ctx context.Context, tx pgx.Tx, c Config) error {
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(c)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx,
		`UPDATE tenants SET config = $2, updated_at = now() WHERE id = $1`,
		scope.TenantID, raw)
	return err
}
