# Sellvio — Ultimate Implementation Plan

## Context

Building Sellvio — a multichannel OMS SaaS for Indian sellers who can't afford or don't need Unicommerce. We don't try to match Unicommerce's 42 enterprise features at launch. We launch fast with 25 features that sellers ACTUALLY need on day 1, beat Unicommerce Standard completely, beat Professional mostly, and have 13 features nobody else offers.

**The #1 Rule:** A product that launches beats a product that's "still being built." Launch fast → get users → learn what they need → add features they ASK for.

**Key Insight:** You don't build for millions on day 1. You build with an architecture that CAN handle millions without rewriting. Start as a modular monolith, extract microservices only when needed. This is how Shopify handles 173B requests/day — they're STILL a modular monolith.

## LAUNCH STRATEGY: TWO SUB-PHASES

```
PHASE 1A: MVP LAUNCH (Month 8)
├── 26 features that sellers need on DAY 1
├── 7 integrations covering 95% of Indian e-commerce
├── Beats Unicommerce Standard completely
├── Beats Unicommerce Professional mostly
├── 13 features nobody else has
├── Get first 50-100 users → GET REAL FEEDBACK
├── Cost: ₹3,000 (domain + Play Store)

PHASE 1B: ENHANCE (Month 9-12)
├── Add features USERS REQUEST (not what we imagine)
├── If sellers ask for Tally → add Tally (1 week)
├── If sellers ask for barcoding → add barcoding (4 days)
├── If sellers ask for VMS → add VMS (3-4 days)
├── If nobody asks for omnichannel → DON'T BUILD IT
├── Revenue funds development
├── User feedback guides priority
```

## PHASE 1A: LAUNCH FEATURES (25 Features — Month 8)

### Core OMS (11 features — what sellers need on day 1)

| # | Feature | Beats Unicommerce | Build Time |
|---|---------|:-----------------:|-----------|
| 1 | Multichannel orders (Amazon + Flipkart + Meesho + Shopify + ONDC) | Standard ✅ | Month 1-5 |
| 2 | Real-time inventory sync across ALL channels | Standard ✅ | Month 2-5 |
| 3 | Product catalog (unlimited SKUs — they cap at 1-3 Lakh) | Professional ✅ | Month 1 |
| 4 | Shipping via Shiprocket (25+ couriers) | Standard ✅ | Month 5 |
| 5 | Returns management (full) | Standard ✅ | Month 6 |
| 6 | Payment reconciliation (marketplace + COD) | Standard ✅ | Month 7 |
| 7 | GST invoicing with HSN codes | Standard ✅ | Month 6 |
| 8 | Analytics dashboard | Standard ✅ | Month 7 |
| 9 | Mobile (PWA + Google Play Store TWA) | Standard ✅ | Month 7-8 |
| 10 | Multi-user roles (2-5 by plan) | Standard ✅ | Month 7 |
| 11 | CSV import/export | Standard ✅ | 3 days |

### India-Critical (7 features — without these Indian sellers can't operate)

| # | Feature | Only We Have | Build Time |
|---|---------|:------------:|-----------|
| 12 | COD order management + remittance tracking | ✅ | 1 week |
| 13 | COD fraud detection (flag repeat phone, high-value, new customer) | ✅ | 3 days |
| 14 | NDR management (failed deliveries, auto-outreach, reattempt) | ✅ | 1 week |
| 15 | SKU mapping across channels | ✅ | 4 days |
| 16 | SLA countdown timers per marketplace | ✅ | 3 days |
| 17 | Bulk label + invoice printing | ✅ | 3 days |
| 18 | Manifest generation for courier pickup | ✅ | 2 days |

### Our Unique Edge (7 features — what makes Sellvio special)

| # | Feature | Only We Have | Build Time |
|---|---------|:------------:|-----------|
| 19 | Native ONDC (Beckn protocol — ALL buyer apps) | ✅ | Month 5-6 |
| 20 | Free tier (200 orders/month, forever) | ✅ | Day 1 |
| 21 | 5-minute onboarding | ✅ | Built-in |
| 22 | No lock-in / no setup fee / no min billing | ✅ | Day 1 |
| 23 | API access on ALL plans | ✅ | Built-in |
| 24 | Inventory buffer per channel | ✅ | 2 days |
| 25 | Auto-restore inventory on cancellation | ✅ | 2 days |
| 26 | Good stock / Bad stock tracking | ✅ | 2-3 days |
| 27 | Smart connector recovery (auto-retry, auto-reconnect, health check, circuit breaker, missed order catch-up, sync status indicator) | ✅ | 1 week |

### What We Launch With vs What We DON'T

```
27 FEATURES AT LAUNCH:
├── 13 core OMS (matches Unicommerce Standard completely)
├── 7 India-critical (nobody else has these)
├── 7 unique edge features (nobody else has these)
│
WHAT WE DELIBERATELY SKIP (add in Phase 1B/2 based on user demand):
├── VMS (video packing) — add if sellers ask (3-4 days)
├── Purchase management — add if sellers ask (1 week)
├── Barcoding — add if sellers ask (4 days)
├── FIFO/Cycle count — add if sellers ask (1 week)
├── Vendor management — add if sellers ask (1 week)
├── Custom reports — add if sellers ask (1 week)
├── Omnichannel — most of our sellers don't have stores
├── Tally integration — add if sellers ask (1 week)
├── WhatsApp notifications — add when revenue covers ₹999/mo BSP
├── AI forecasting — need 30+ days of seller data first
│
WHY SKIP THESE?
├── 95% of sellers doing 100-5,000 orders DON'T use these features
├── If they DO need them, each takes 3 days to 1 week to add
├── We add based on REAL demand, not imagination
├── This saves 3+ months of building features nobody asked for
│
THE RULE:
├── If a seller asks for it → build it next week
├── If 10 sellers ask for it → build it this week
├── If nobody asks for it → don't build it
```

### What We Beat at Launch (Honest)

```
vs UNICOMMERCE STANDARD (₹600/mo):
├── We match: ALL 7 features ✅
├── We add: 14 features they don't have ✅
├── Our price: ₹0 (FREE)
├── VERDICT: WE CLEARLY WIN ✅

vs UNICOMMERCE PROFESSIONAL (₹3,500/mo):
├── We match: 7 of 11 features
├── We miss: purchase mgmt, barcoding, inward logistics, VMS (add on demand)
├── We add: 14 features they don't have
├── Our price: ₹999
├── VERDICT: WE MOSTLY WIN (cheaper + 14 extras, miss 4 ops features)

vs UNICOMMERCE ENTERPRISE (₹15,000+/mo):
├── We match: 7 of 17 features
├── We miss: FIFO, vendor mgmt, reports, omnichannel, ERP, barcoding+
├── We add: 14 features they don't have
├── Our price: ₹2,499
├── VERDICT: NOT OUR TARGET. These sellers need Enterprise features.
│   We capture them LATER as we add features in Phase 1B/2.

OUR TARGET AT LAUNCH: Sellers on Standard/Professional level.
That's 90%+ of the 300,000-500,000 underserved sellers.
Enterprise sellers come later when we have the features.
```

---

## 1. THE ARCHITECTURE (Best for Scale + Solo Dev)

### The "Start Right, Scale Later" Approach

```
DAY 1 (Solo Dev):
    Modular Monolith on Next.js + Hono
    ├── Single deployable unit
    ├── But internally organized as modules (order, inventory, channel, shipping)
    ├── Each module has clear boundaries and can be extracted later
    ├── Handles: 0 → 50,000 users easily
    └── Cost: ₹0 (free tiers)

YEAR 1 (10K users, first hire):
    Same monolith + event-driven background jobs (Inngest)
    ├── Real-time inventory sync via events
    ├── Handles: 50,000 → 500,000 users
    └── Cost: ~$50-150/month

YEAR 2 (100K users, small team):
    Extract hot paths into separate services
    ├── Inventory sync → dedicated Go service
    ├── Webhook handlers → Cloudflare Workers (edge)
    ├── Analytics → ClickHouse
    ├── Handles: 500,000 → 5,000,000 users
    └── Cost: ~$500-2,000/month

YEAR 3+ (1M+ users):
    Full distributed system
    ├── Kafka for event streaming
    ├── CockroachDB for distributed database
    ├── Kubernetes for orchestration
    ├── Handles: unlimited
    └── Cost: scales with revenue
```

### The Stack (Two Layers — Start + Scale)

| Layer | START WITH (Day 1) | SCALE TO (When Needed) | Why Start Simple |
|-------|-------------------|----------------------|-----------------|
| **Architecture** | Modular Monolith | Targeted Microservices | Shopify does 173B req/day as monolith. Don't over-engineer |
| **Language** | TypeScript (Node.js) | Go + Rust (hot paths) | TypeScript = fastest to build solo. Go/Rust = fastest to run at scale |
| **Frontend** | Next.js 15 (App Router) | Same (it scales) | Server Components, PWA, SSR, ISR — handles millions |
| **Backend** | Hono (13KB, runs everywhere) | Go services (gRPC) | Hono on Cloudflare Workers = 0ms cold starts, 100K req/day free |
| **API** | tRPC (end-to-end types) | gRPC (internal) + REST (external) | tRPC = solo dev productivity. gRPC = scale performance |
| **Database** | Neon PostgreSQL (free) | CockroachDB (distributed) | Neon = free, scale-to-zero. CockroachDB = auto-sharding, multi-region |
| **ORM** | Drizzle (7.4KB) | Same (it scales) | SQL-like, fastest cold starts, works with both Neon and CockroachDB |
| **Auth** | Better Auth (free/OSS) | Same + add SSO | Built-in multi-tenancy, no per-user cost |
| **Cache** | Upstash Redis (free) | Dragonfly (70-120% faster than Redis) | Upstash = serverless free tier. Dragonfly = self-hosted at scale |
| **Events/Jobs** | Inngest (50K steps/mo free) | Apache Kafka | Inngest = zero infrastructure. Kafka = unlimited throughput |
| **Queue** | Upstash QStash (free) | NATS (sub-ms latency) | QStash = HTTP-based, no infra. NATS = million msg/sec |
| **Search** | PostgreSQL full-text search | Meilisearch (sub-50ms) | PG FTS = free, good enough for MVP. Meilisearch = blazing fast |
| **Analytics** | PostgreSQL aggregations | ClickHouse (4M rows/sec) | PG = free. ClickHouse = columnar, 20x less disk |
| **Real-time** | SSE (Server-Sent Events) | Same + WebSocket for chat | SSE beats WebSocket for 95% of dashboard use cases |
| **File Storage** | Cloudflare R2 (10GB free) | Same (it scales, zero egress) | S3-compatible, zero egress fees at any scale |
| **Hosting** | Vercel + Cloudflare Workers | Kubernetes (GKE/EKS) | Free tiers → K8s when you have revenue |
| **Email** | Resend (3K/mo free) | Same or Amazon SES | Resend = React Email components, beautiful DX |
| **Monitoring** | Sentry + PostHog (free) | Grafana + Prometheus + Loki + Tempo | Free tiers → self-hosted Grafana stack at scale |
| **CI/CD** | GitHub Actions (free) | ArgoCD + Argo Rollouts | GitHub = simple. ArgoCD = GitOps canary deployments |
| **CDN** | Cloudflare (free) | Same (Cloudflare scales infinitely) | Cloudflare free tier is already enterprise-grade |

### Performance Targets

| Metric | Day 1 Target | Scale Target | How |
|--------|-------------|-------------|-----|
| API response time | <200ms | <100ms | Edge computing + caching |
| Inventory sync | <5 seconds | <1 second | Event-driven + Redis cache |
| Dashboard load | <2 seconds | <500ms | Server Components + CDN |
| Concurrent users | 1,000 | 1,000,000+ | Cloudflare Workers (0ms cold starts) |
| Orders per second | 10 | 10,000+ | Kafka + horizontal scaling |
| Database queries | <50ms | <15ms | Connection pooling + read replicas |
| Uptime | 99.5% | 99.99% | Multi-region + auto-failover |

---

## 2. ALL 360+ INTEGRATIONS (Matching Unicommerce)

### The Integration Strategy

```
YOU DON'T BUILD 360 INTEGRATIONS FROM SCRATCH.

THE CHEAT CODES:
├── 1 Shiprocket integration = 25+ couriers
├── 1 ClickPost integration = 30+ couriers
├── 1 NimbusPost integration = 20+ couriers
├── These 3 aggregators cover ALL 100+ shipping partners
│
├── Amazon SP-API = covers ALL Amazon variants
│   (India, US, UK, UAE, FBA, Flex, dropship)
│   ONE API, multiple country configs
│
├── Flipkart API = covers Flipkart + Flipkart Advantage +
│   Flipkart Lite + FlipShip (same API, different flags)
│
├── Nykaa API = covers Nykaa.com + Nykaa Fashion +
│   Nykaa Omni + Nykaa International (same API)
│
├── Standard ERP protocols (SOAP/REST) = covers SAP + Oracle +
│   Dynamics 365 + NetSuite with adapter pattern
│
└── ACTUAL UNIQUE INTEGRATIONS NEEDED: ~40-50
    The rest are VARIANTS of the same integration with
    different config/credentials.
```

### Complete Integration List (Organized by Priority)

#### PHASE 1: MVP (Month 1-7) — 8 Integrations

| # | Integration | Covers | Time | Priority |
|---|------------|--------|------|----------|
| 1 | **Shopify** | Shopify + Shopify Plus | 3 weeks | P0 |
| 2 | **Amazon SP-API** | Amazon India + US + UK + UAE + FBA + Flex + ATS + MCF (ALL Amazon variants via one API with country configs) | 6 weeks | P0 |
| 3 | **Shiprocket** | BlueDart, Delhivery, Ecom Express, FedEx, DTDC, Aramex, Shadowfax, Xpressbees, Gati, DHL, UPS + 15 more couriers | 2 weeks | P0 |
| 4 | **ONDC (Beckn)** | Full ONDC network (all buyer apps: Paytm, Magicpin, Tata Neu, Meesho, etc.) | 6 weeks | P0 |
| 5 | **Razorpay** | Subscription billing + payment reconciliation | 1 week | P0 |
| 6 | **Flipkart** | Flipkart + Flipkart Advantage + Flipkart Lite + FlipShip + Flipkart Omni + Flipkart Minutes | 5 weeks | P1 |
| 7 | **Meesho** | Meesho marketplace | 3 weeks | P1 |
| 8 | **Tally** | Tally ERP 9 + TallyPrime (XML export + ODBC sync) | 2 weeks | P1 |

**Phase 1 effective coverage: 8 unique integrations = 50+ actual platforms/couriers**

#### PHASE 2: Growth (Month 8-14) — 15 Integrations

| # | Integration | Covers | Time |
|---|------------|--------|------|
| 9 | **Myntra** | Myntra + Myntra PPMP + Myntra PPMP Omni + Myntra JIT + Myntra SJIT | 4 weeks |
| 10 | **AJIO** | AJIO JIT B2C + AJIO B2B + AJIO Dropship | 4 weeks |
| 11 | **Nykaa** | Nykaa.com + Nykaa Fashion B2C + Nykaa Fashion B2B + Nykaa Omni + Nykaa Dropship + Nykaa International | 4 weeks |
| 12 | **WooCommerce** | WooCommerce (REST API) | 2 weeks |
| 13 | **ClickPost** | 30+ additional couriers (iThink, KerryIndev, Holisol, Loadshare, ElasticRun, etc.) | 2 weeks |
| 14 | **Snapdeal** | Snapdeal + Snapdeal Plus | 3 weeks |
| 15 | **JioMart** | JioMart marketplace | 3 weeks |
| 16 | **Tata CLiQ** | Tata CLiQ + Tata CLiQ Omni | 3 weeks |
| 17 | **FirstCry** | FirstCry India + FirstCry ME (Arabia) | 3 weeks |
| 18 | **Meta Commerce** | Facebook Shop + Instagram Shop | 2 weeks |
| 19 | **WhatsApp Business** | Order notifications + catalog sharing | 1 week |
| 20 | **Busy Accounting** | Busy accounting software | 2 weeks |
| 21 | **Zoho Books** | Zoho Books accounting | 2 weeks |
| 22 | **QuickBooks** | QuickBooks Online + Desktop + Enterprise | 3 weeks |
| 23 | **NimbusPost** | 20+ additional couriers | 2 weeks |

**Phase 2 cumulative: 23 unique integrations = 150+ actual platforms/couriers**

#### PHASE 3: Scale (Month 15-22) — 20 Integrations

| # | Integration | Covers |
|---|------------|--------|
| 24 | **Noon** | Noon + Noon Directship (Middle East) |
| 25 | **Lazada** | Lazada (Southeast Asia) |
| 26 | **Shopee** | Shopee (Southeast Asia) |
| 27 | **TikTok Shop** | TikTok Shop (global) |
| 28 | **Magento** | Magento + Magento 2 |
| 29 | **BigCommerce** | BigCommerce storefronts |
| 30 | **Pepperfry** | Pepperfry marketplace |
| 31 | **CRED** | CRED marketplace |
| 32 | **Udaan** | Udaan + Udaan JIT (B2B) |
| 33 | **PharmEasy** | PharmEasy marketplace |
| 34 | **Bigbasket** | Bigbasket grocery |
| 35 | **Blinkit** | Blinkit quick commerce |
| 36 | **Swiggy Instamart** | Instamart quick commerce |
| 37 | **Zepto** | Zepto quick commerce |
| 38 | **SAP** | SAP Business One + S/4 HANA (ERP adapter) |
| 39 | **Oracle / NetSuite** | Oracle + NetSuite ERP |
| 40 | **Microsoft Dynamics** | Dynamics 365 Business Central |
| 41 | **Xero** | Xero accounting (international) |
| 42 | **Ginesys POS** | Ginesys retail POS |
| 43 | **Google Merchant Center** | Product feeds for Google Shopping |

**Phase 3 cumulative: 43 unique integrations = 250+ actual platforms/couriers**

#### PHASE 4: Enterprise (Month 22+) — Remaining

| # | Integration | Covers |
|---|------------|--------|
| 44-50 | **International Amazon** | Amazon Canada, Germany, France, Italy, Spain, Mexico, Japan, Singapore, Australia (same SP-API, different endpoints) |
| 51-55 | **International couriers** | Ninjavan, iMile, J&T, Saudi Post, Canada Post |
| 56-60 | **MENA marketplaces** | Namshi, Wadi, Maccaron, Jollychic |
| 61-65 | **Indian niche** | Bewakoof, Fynd, LimeRoad, Zivame, Fancode |
| 66-70 | **POS systems** | GoFrugal, QueueBuster, Wondersoft, Lightspeed, Square |
| 71-75 | **CRM** | HubSpot, Salesforce, Zoho CRM, Klaviyo |
| 76-80 | **Support** | Zendesk, Gorgias, Freshdesk, Zoho Desk |
| 81-90 | **3PL/Fulfillment** | WareIQ, Eshopbox, Locad, ShipHero, Deposco |
| 91-100 | **Remaining niche** | Prestashop, OpenCart, StoreHippo, Kartify, etc. |

**Phase 4 cumulative: 100+ unique integrations = 360+ actual platforms/couriers**

### How Integration Architecture Works

```
INSTEAD OF 360 SEPARATE INTEGRATIONS:

We build an INTEGRATION FRAMEWORK:

┌─────────────────────────────────────────────────┐
│              INTEGRATION FRAMEWORK               │
│                                                  │
│  ┌──────────────────────────────────────────┐   │
│  │         ADAPTER PATTERN                   │   │
│  │                                          │   │
│  │  interface ChannelAdapter {              │   │
│  │    connect(credentials): Promise<void>   │   │
│  │    pullProducts(): Promise<Product[]>    │   │
│  │    pullOrders(): Promise<Order[]>        │   │
│  │    pushInventory(sku, qty): Promise<void>│   │
│  │    updateOrderStatus(id, status): void   │   │
│  │    handleWebhook(payload): void          │   │
│  │  }                                       │   │
│  │                                          │   │
│  │  Every marketplace implements this       │   │
│  │  SAME interface. Different internal logic.│   │
│  └──────────────────────────────────────────┘   │
│                                                  │
│  ShopifyAdapter implements ChannelAdapter        │
│  AmazonAdapter implements ChannelAdapter         │
│  FlipkartAdapter implements ChannelAdapter       │
│  OndcAdapter implements ChannelAdapter           │
│  MyntraAdapter implements ChannelAdapter         │
│  ... (each new marketplace = 1 new adapter file) │
│                                                  │
│  ADDING A NEW MARKETPLACE:                       │
│  1. Create new adapter file (copy template)      │
│  2. Map their API to our interface               │
│  3. Add OAuth config                             │
│  4. Deploy                                       │
│  TIME: 1-3 weeks per marketplace                 │
│                                                  │
│  SHIPPING AGGREGATORS:                           │
│  interface ShippingAdapter {                     │
│    getRates(origin, dest, weight): Rate[]        │
│    createShipment(order): Shipment               │
│    getLabel(shipmentId): PDF                     │
│    track(trackingNumber): TrackingInfo            │
│    cancel(shipmentId): void                      │
│  }                                               │
│                                                  │
│  ShiprocketAdapter implements ShippingAdapter    │
│  ClickPostAdapter implements ShippingAdapter     │
│  NimbusPostAdapter implements ShippingAdapter    │
│  (3 adapters = 100+ couriers)                   │
│                                                  │
│  ERP/ACCOUNTING ADAPTERS:                        │
│  interface AccountingAdapter {                   │
│    exportSales(dateRange): SalesData             │
│    exportInvoices(dateRange): Invoice[]          │
│    syncProducts(products): void                  │
│  }                                               │
│                                                  │
│  TallyAdapter (XML export)                       │
│  BusyAdapter (XML export)                        │
│  ZohoBooksAdapter (REST API)                     │
│  QuickBooksAdapter (REST API)                    │
│  SapAdapter (SOAP/RFC)                           │
│  (Each = 1-3 weeks)                              │
└─────────────────────────────────────────────────┘

THIS IS HOW UNICOMMERCE BUILT 360 INTEGRATIONS OVER 13 YEARS.
Same adapter pattern. Same interface. Different implementations.
Each new integration is FASTER because the framework exists.
```

---

## 3. PROJECT STRUCTURE

```
multichannel-oms/
├── apps/
│   ├── web/                          # Next.js 15 — Seller Dashboard + Landing
│   │   ├── app/
│   │   │   ├── (marketing)/          # Public pages (landing, pricing, blog)
│   │   │   ├── (auth)/               # Login, register, forgot password
│   │   │   └── (dashboard)/          # Protected seller dashboard
│   │   │       ├── page.tsx          # Home dashboard (stats)
│   │   │       ├── orders/           # Order management
│   │   │       ├── products/         # Product catalog
│   │   │       ├── inventory/        # Stock levels
│   │   │       ├── channels/         # Channel connections
│   │   │       ├── shipping/         # Shipments
│   │   │       ├── returns/          # Returns
│   │   │       ├── payments/         # Reconciliation
│   │   │       ├── analytics/        # Charts + reports
│   │   │       └── settings/         # Account, team, billing
│   │   ├── components/
│   │   │   ├── ui/                   # shadcn/ui components
│   │   │   └── features/            # Feature-specific components
│   │   └── lib/
│   │       └── trpc.ts              # tRPC client
│   │
│   └── api/                          # Hono Backend
│       └── src/
│           ├── index.ts              # Entry point
│           ├── modules/              # MODULAR MONOLITH — each is a future microservice
│           │   ├── orders/
│           │   │   ├── router.ts     # tRPC routes
│           │   │   ├── service.ts    # Business logic
│           │   │   └── events.ts     # Event handlers
│           │   ├── inventory/
│           │   │   ├── router.ts
│           │   │   ├── service.ts
│           │   │   └── sync.ts       # Cross-channel sync logic
│           │   ├── products/
│           │   ├── shipping/
│           │   ├── returns/
│           │   ├── payments/
│           │   ├── analytics/
│           │   └── billing/
│           ├── integrations/         # ALL CHANNEL ADAPTERS
│           │   ├── _base/
│           │   │   ├── channel-adapter.ts    # Base interface
│           │   │   ├── shipping-adapter.ts   # Base shipping interface
│           │   │   └── accounting-adapter.ts # Base accounting interface
│           │   ├── shopify/
│           │   │   ├── adapter.ts    # Implements ChannelAdapter
│           │   │   ├── auth.ts
│           │   │   ├── webhooks.ts
│           │   │   └── mappers.ts    # Map Shopify data → our format
│           │   ├── amazon/
│           │   │   ├── adapter.ts
│           │   │   ├── auth.ts       # LWA OAuth
│           │   │   ├── feeds.ts      # Inventory feed submissions
│           │   │   └── mappers.ts
│           │   ├── flipkart/
│           │   ├── ondc/
│           │   │   ├── adapter.ts
│           │   │   ├── beckn-handler.ts  # Beckn protocol
│           │   │   ├── crypto.ts         # Ed25519
│           │   │   └── endpoints/        # /on_search, /on_confirm, etc.
│           │   ├── meesho/
│           │   ├── myntra/
│           │   ├── ajio/
│           │   ├── nykaa/
│           │   ├── jiomart/
│           │   ├── tatacliq/
│           │   ├── noon/
│           │   ├── lazada/
│           │   ├── shopee/
│           │   ├── tiktok-shop/
│           │   ├── woocommerce/
│           │   ├── magento/
│           │   ├── bigcommerce/
│           │   ├── meta-commerce/     # Facebook + Instagram Shop
│           │   ├── shiprocket/        # 25+ couriers
│           │   ├── clickpost/         # 30+ couriers
│           │   ├── nimbuspost/        # 20+ couriers
│           │   ├── tally/
│           │   ├── busy/
│           │   ├── zoho-books/
│           │   ├── quickbooks/
│           │   ├── sap/
│           │   ├── razorpay/
│           │   └── whatsapp/
│           ├── events/               # Inngest event handlers
│           │   ├── inventory-sync.ts
│           │   ├── order-lifecycle.ts
│           │   ├── notifications.ts
│           │   └── reconciliation.ts
│           └── middleware/
│               ├── auth.ts
│               ├── tenant.ts         # Multi-tenancy RLS
│               └── rate-limit.ts
│
├── packages/
│   ├── db/                           # Drizzle schema + migrations
│   │   └── src/schema/
│   │       ├── tenants.ts
│   │       ├── users.ts
│   │       ├── products.ts
│   │       ├── variants.ts
│   │       ├── inventory.ts
│   │       ├── orders.ts
│   │       ├── order-items.ts
│   │       ├── channels.ts
│   │       ├── shipments.ts
│   │       ├── returns.ts
│   │       ├── payments.ts
│   │       ├── warehouses.ts
│   │       ├── invoices.ts
│   │       └── index.ts
│   └── shared/                       # Shared types, constants, utils
│       └── src/
│           ├── types/
│           ├── constants/
│           └── utils/
│
├── turbo.json
├── pnpm-workspace.yaml
└── .env.example
```

---

## 4. DATABASE SCHEMA (Core Tables)

```typescript
// Key tables — Drizzle ORM syntax

// TENANTS (seller accounts)
tenants: id, name, gstNumber, plan, monthlyOrderLimit, currentMonthOrders, createdAt

// PRODUCTS
products: id, tenantId, name, sku, description, price, mrp, gstRate, weight,
          images, category, barcode, isActive,
          // Channel-specific IDs
          shopifyProductId, amazonAsin, flipkartListingId, ondcItemId,
          myntraStyleId, ajioSkuId, nykaaProductId,
          createdAt, updatedAt

// INVENTORY
inventory: id, tenantId, productId, warehouseId, quantity, reservedQuantity,
           lowStockThreshold, batchNumber, expiryDate, updatedAt

// ORDERS (unified from all channels)
orders: id, tenantId, channelOrderId, channel, status,
        customerName, customerPhone, customerEmail, shippingAddress,
        subtotal, shippingCharge, gstAmount, totalAmount,
        paymentStatus, paymentMethod,
        shipmentId, trackingNumber, courierName, invoiceNumber,
        orderedAt, shippedAt, deliveredAt, createdAt, updatedAt

// ORDER ITEMS
orderItems: id, orderId, productId, name, sku, quantity, unitPrice, totalPrice

// CHANNELS (connected marketplace accounts)
channels: id, tenantId, type, name, isActive, credentials (encrypted), lastSyncAt

// SHIPMENTS
shipments: id, tenantId, orderId, aggregator, aggregatorOrderId,
           courierName, trackingNumber, labelUrl, status,
           shippingCost, estimatedDelivery, createdAt

// WAREHOUSES
warehouses: id, tenantId, name, address, pincode, isDefault

// RETURNS
returns: id, tenantId, orderId, channel, reason, status,
         customerPhotos, sellerResponse, refundAmount, createdAt

// PAYMENTS (reconciliation)
payments: id, tenantId, orderId, channel, expectedAmount, receivedAmount,
          discrepancy, commissionCharged, settledAt, status
```

**Multi-tenancy:** PostgreSQL Row Level Security (RLS). Every table has `tenantId`. Every query is auto-filtered. Zero chance of data leakage between sellers.

---

## 5. EVENT-DRIVEN INVENTORY SYNC

```
THE MOST CRITICAL SYSTEM IN THE ENTIRE PRODUCT

When someone buys on Amazon, ALL other channels must update in <2 seconds.

FLOW:
Amazon webhook → API → create order → emit "order/received" event
                                              │
                            ┌─────────────────┼─────────────────┐
                            │                 │                 │
                            ▼                 ▼                 ▼
                    Update Shopify    Update Flipkart    Update ONDC
                    inventory API     inventory API      catalog update
                    (parallel)        (parallel)         (parallel)
                            │                 │                 │
                            └─────────────────┼─────────────────┘
                                              │
                                              ▼
                                    All channels show
                                    updated stock ✅
                                    Total time: <2 seconds

INNGEST HANDLES:
├── Parallel execution (fan-out)
├── Automatic retry if any channel API fails
├── Debouncing (if 5 orders come in 1 second, batch the updates)
├── Dead letter queue (if a channel is down, retry later)
└── Audit log (every sync attempt is recorded)
```

---

## 6. BUILD TIMELINE

### Month 1: Foundation
- Turborepo setup, Neon database, Drizzle schema
- Better Auth (login, register, multi-tenant)
- Product CRUD, Order management, Inventory tracking
- Dashboard with stats

### Month 2-3: Shopify + Amazon
- Shopify adapter (OAuth, products, orders, inventory, webhooks)
- Amazon adapter (LWA OAuth, SP-API, catalog, orders, feeds)
- Cross-channel inventory sync (Inngest events)
- Unified order dashboard

### Month 4-5: Shipping + ONDC
- Shiprocket adapter (rates, booking, labels, tracking)
- ONDC Beckn protocol (staging — all 10 endpoints)
- Returns management
- GST invoice generation

### Month 5-6: Polish + Launch Prep
- Payment reconciliation
- Analytics dashboard
- Mobile PWA optimization
- Razorpay subscription billing
- Multi-user roles
- End-to-end testing

### Month 7: LAUNCH
- Buy domain (₹900)
- Deploy to Vercel + Cloudflare Workers
- Submit to Shopify App Store
- Landing page, blog posts, YouTube demos
- First 10-50 users

### Month 8-14: Phase 2 Integrations
- Flipkart, Meesho, Myntra, AJIO, Nykaa (1 per 2-3 weeks)
- WooCommerce, Meta Commerce
- ClickPost, NimbusPost (more shipping options)
- Tally, Busy, Zoho Books, QuickBooks
- WhatsApp notifications

### Month 15-22: Phase 3 + AI
- AI inventory forecasting (Prophet)
- Smart order routing
- JioMart, Tata CLiQ, Snapdeal, FirstCry
- Noon, Lazada, Shopee, TikTok Shop (international)
- Quick commerce (Blinkit, Zepto, Swiggy Instamart)
- ClickHouse for analytics (when data volume justifies)

### Month 22+: Phase 4
- All remaining marketplaces
- ERP integrations (SAP, Oracle, Dynamics)
- POS systems, CRM, Support tools
- International Amazon variants
- Go/Rust rewrite of hot paths (if needed)

---

## 7. COST PROGRESSION

| Stage | Users | Monthly Cost | Revenue |
|-------|-------|-------------|---------|
| Testing (now) | 0 | ₹0 | ₹0 |
| Launch (Month 7) | 50 | ₹900 (domain only) | ₹5,000 |
| Month 12 | 500 | ₹2,000 | ₹60,000 |
| Month 18 | 2,000 | ₹15,000 | ₹3,00,000 |
| Month 24 | 5,000 | ₹50,000 | ₹10,00,000 |
| Year 3 | 15,000 | ₹2,00,000 | ₹37,50,000 |

**Rule: Costs are always funded by revenue. Never spend money you don't have.**

---

## 8. VERIFICATION (How to Test)

```
LOCAL DEVELOPMENT:
pnpm dev  → starts all apps via Turborepo
Frontend: localhost:3000
API: localhost:8787

TESTING CHECKLIST (Before Launch):
□ Register seller account
□ Connect Shopify dev store
□ Import products from Shopify
□ Create test order in Shopify → appears in dashboard
□ Accept order → Shopify status updates
□ Update inventory in dashboard → Shopify stock changes
□ Connect Amazon sandbox → orders pull correctly
□ Sell on Shopify → Amazon stock decreases (inventory sync)
□ Book shipping via Shiprocket test mode → label generates
□ ONDC staging → search returns products, confirm creates order
□ Razorpay test mode → subscription payment works
□ Multi-user → invite team member → correct role permissions
□ Mobile PWA → dashboard works on phone
□ All above: PASS → ready to launch
```

---

## 9. FIRST DAY COMMANDS

```bash
# 1. Create the project
pnpm create turbo@latest multichannel-oms --example basic
cd multichannel-oms

# 2. Set up database
# Go to console.neon.tech → create project → copy connection string

# 3. Install core dependencies
pnpm add -w drizzle-orm @neondatabase/serverless
pnpm add -w -D drizzle-kit
pnpm add -w better-auth
pnpm add -w hono @hono/trpc-server
pnpm add -w @trpc/server @trpc/client @trpc/next
pnpm add -w zod

# 4. Create database schema
# Write schema files in packages/db/src/schema/

# 5. Push schema to Neon
pnpm drizzle-kit push

# 6. Start building
pnpm dev

# You're coding. Day 1. ₹0 spent.
```

---

---

## 10. POST-MVP FEATURE ROADMAP (Everything We Discussed)

### Phase 2 Features (Month 8-14)

| Feature | What It Does | Build Time |
|---------|-------------|-----------|
| **Flipkart Integration** | Full adapter: catalog, orders, inventory, returns | 5 weeks |
| **Meesho Integration** | Supplier API: orders, inventory | 3 weeks |
| **Myntra Integration** | Including PPMP, JIT, Omni variants | 4 weeks |
| **AJIO Integration** | JIT B2C, B2B, Dropship | 4 weeks |
| **Nykaa Integration** | All 6 variants (com, fashion, omni, intl, dropship) | 4 weeks |
| **WooCommerce Integration** | REST API adapter | 2 weeks |
| **ClickPost Shipping** | 30+ additional couriers | 2 weeks |
| **NimbusPost Shipping** | 20+ additional couriers | 2 weeks |
| **Tally Deep Integration** | ODBC live sync (not just XML export) | 3 weeks |
| **Busy Accounting** | XML export + import | 2 weeks |
| **Zoho Books** | REST API two-way sync | 2 weeks |
| **QuickBooks** | Online + Desktop variants | 3 weeks |
| **WhatsApp Business API** | Order notifications, catalog sharing, customer chat | 1 week |
| **Meta Commerce** | Facebook Shop + Instagram Shop product feeds | 2 weeks |
| **Advanced Returns** | Multi-channel returns dashboard, RMA, reverse logistics auto-booking | 3 weeks |
| **Payment Reconciliation v2** | Amazon/Flipkart commission tracking, discrepancy auto-flagging | 3 weeks |
| **Multi-warehouse** | Multiple warehouse locations, stock per warehouse | 2 weeks |
| **Purchase Orders** | Create POs to suppliers, track incoming stock, GRN | 2 weeks |
| **Barcode System** | Generate barcodes, scan to add/find products, bulk label printing | 2 weeks |
| **Multi-user Roles v2** | Owner, manager, warehouse staff, finance — granular permissions | 2 weeks |
| **Bulk Operations** | Bulk accept orders, bulk print labels, bulk price update, bulk stock update | 2 weeks |

### Phase 3 Features (Month 15-22)

| Feature | What It Does | Build Time |
|---------|-------------|-----------|
| **AI Inventory Forecasting** | Prophet + LightGBM models predict demand per product per channel. "You'll run out of Honey in 3 days. Reorder now." | 4 weeks |
| **Smart Order Routing** | Auto-select optimal warehouse + cheapest courier per order based on buyer location, stock availability, and delivery speed | 3 weeks |
| **AI Catalog Creation** | Photo → Google Vision/OpenAI → auto-generated title, description, category, attributes, ONDC-compliant schema | 2 weeks |
| **Hyperlocal Delivery** | Swiggy Genie, Dunzo, Borzo, Porter integration for same-day/30-min delivery | 3 weeks |
| **Perishable Goods Module** | FIFO/FEFO tracking, batch management, expiry date alerts, spoilage prediction | 3 weeks |
| **Quick Commerce Channels** | Blinkit, Zepto, Swiggy Instamart integration | 4 weeks each |
| **ONDC Production** | Move from staging to production (₹55K/mo — revenue covers it by now) | 2 weeks |
| **Advanced Analytics** | Customer behavior, cohort analysis, channel performance, buyer app analytics (which ONDC buyer app sends best orders) | 3 weeks |
| **Regional Languages** | Hindi, Tamil, Telugu, Bengali, Marathi dashboard | 3 weeks |
| **International Markets** | Noon, Lazada, Shopee, TikTok Shop, Namshi | 3 weeks each |
| **ClickHouse Analytics** | Migrate heavy analytics queries to ClickHouse columnar DB for 20x faster reporting | 2 weeks |

### Phase 4 Features (Month 22+)

| Feature | What It Does | Build Time |
|---------|-------------|-----------|
| **Predictive Returns Analysis** | ML model predicts which orders are likely to be returned. Alert: "This order has 72% return probability" | 3 weeks |
| **Credit/Lending Integration** | Transaction-based working capital loans via NBFC partners. Seller's OMS data feeds into credit scoring | 4 weeks |
| **Advanced WMS** | Full warehouse management: bin locations, zone picking, wave picking, cycle counting, putaway | 6 weeks |
| **B2B/Wholesale Module** | B2B order flow, bulk pricing, dealer management, credit terms | 4 weeks |
| **Dropshipping Support** | Vendor ships directly to customer. Inventory tracked at vendor level | 3 weeks |
| **ERP Integrations** | SAP Business One, SAP S/4 HANA, Oracle, Microsoft Dynamics 365, NetSuite | 3-4 weeks each |
| **POS Integrations** | Ginesys, GoFrugal, QueueBuster, Wondersoft, Lightspeed, Square | 2-3 weeks each |
| **CRM Integrations** | HubSpot, Salesforce, Zoho CRM, Klaviyo | 2 weeks each |
| **Support Tool Integrations** | Zendesk, Gorgias, Freshdesk, Zoho Desk | 2 weeks each |
| **Omnichannel** | Ship-from-store, endless aisle, click-and-collect | 4 weeks |
| **Custom Report Builder** | Drag-and-drop report creation. Export to PDF/Excel. Scheduled email reports | 3 weeks |
| **API for Developers** | Public REST API with OpenAPI docs. Let sellers build custom integrations | 3 weeks |
| **White-label** | Remove our branding. Agencies resell under their brand | 2 weeks |
| **Vyapar Integration** | Two-way API sync (if partnership secured). Vyapar products → our catalog, our orders → Vyapar invoicing | 3 weeks |
| **Webhook System** | Let sellers set up custom webhooks for any event (new order, low stock, etc.) | 2 weeks |
| **Catalog Optimization AI** | Suggest better titles, descriptions, images for higher conversion on each marketplace | 2 weeks |
| **Go/Rust Hot Path Rewrite** | Rewrite inventory sync + webhook handlers in Go for 5-10x performance. Only when scale demands it | 6 weeks |

---

## 11. THE COMPLETE FEATURE LIST (ALL 50+ Features)

### Core OMS (14 features — matches Unicommerce)

| # | Feature | Phase |
|---|---------|-------|
| 1 | Multichannel Order Management | MVP |
| 2 | Real-time Inventory Sync | MVP |
| 3 | Product Catalog Management | MVP |
| 4 | Shipping & Logistics (Shiprocket = 25+ couriers) | MVP |
| 5 | Returns Management | MVP |
| 6 | Payment Reconciliation | MVP |
| 7 | GST-Compliant Invoicing | MVP |
| 8 | Analytics Dashboard | MVP |
| 9 | Multi-warehouse Support | Phase 2 |
| 10 | Purchase Order Management | Phase 2 |
| 11 | Bulk Operations | Phase 2 |
| 12 | Barcode Support | Phase 2 |
| 13 | Multi-user & Roles | MVP (basic) → Phase 2 (advanced) |
| 14 | Accounting Integration (Tally, Busy, Zoho, QB) | Phase 2 |

### Extra Features (20 features — Unicommerce doesn't have these)

| # | Feature | Phase |
|---|---------|-------|
| 15 | Native ONDC (Beckn protocol) | MVP |
| 16 | Free Tier (200 orders/month) | MVP |
| 17 | 5-Minute Onboarding | MVP |
| 18 | Modern Mobile-First PWA | MVP |
| 19 | Transparent Published Pricing | MVP |
| 20 | No Lock-in (cancel anytime) | MVP |
| 21 | API Access (all plans) | MVP |
| 22 | No Batch Processing Limit | MVP |
| 23 | WhatsApp Commerce & Notifications | Phase 2 |
| 24 | AI Inventory Forecasting | Phase 3 |
| 25 | Smart Order Routing | Phase 3 |
| 26 | AI Catalog Creation (photo → listing) | Phase 3 |
| 27 | Hyperlocal Delivery (Swiggy Genie, Dunzo) | Phase 3 |
| 28 | Perishable Goods Module (FIFO/FEFO) | Phase 3 |
| 29 | Regional Language Dashboard | Phase 3 |
| 30 | Quick Commerce Channels (Blinkit, Zepto) | Phase 3 |
| 31 | Predictive Returns Analysis | Phase 4 |
| 32 | Credit/Lending Integration | Phase 4 |
| 33 | Catalog Optimization AI | Phase 4 |
| 34 | White-label / Reseller | Phase 4 |

### Enterprise Features (10 features — for large sellers)

| # | Feature | Phase |
|---|---------|-------|
| 35 | Advanced WMS (bin/zone/wave picking) | Phase 4 |
| 36 | B2B/Wholesale Module | Phase 4 |
| 37 | Dropshipping Support | Phase 4 |
| 38 | Omnichannel (ship-from-store, endless aisle) | Phase 4 |
| 39 | Custom Report Builder | Phase 4 |
| 40 | Public Developer API | Phase 4 |
| 41 | Webhook System | Phase 4 |
| 42 | ERP Integrations (SAP, Oracle, Dynamics) | Phase 4 |
| 43 | POS Integrations (Ginesys, GoFrugal, etc.) | Phase 4 |
| 44 | CRM + Support Tool Integrations | Phase 4 |

### Integration Count by Phase

| Phase | New Integrations | Cumulative | Effective Coverage |
|-------|-----------------|-----------|-------------------|
| Phase 1A MVP (Month 8) | 7 | 7 | Amazon + Flipkart + Meesho + Shopify + ALL ONDC buyer apps + 25+ couriers |
| Phase 1B Enhance (Month 9-12) | +5-8 based on demand | 12-15 | + Tally, WooCommerce, more based on user requests |
| Phase 2 (Month 12-18) | +10-15 | 25-30 | 150+ platforms/couriers |
| Phase 3 (Month 18-24) | +15-20 | 40-50 | 250+ platforms/couriers |
| Phase 4 (Month 24+) | +50+ | 100 | **360+ platforms/couriers** |

---

## 11B. SELLVIO vs UNICOMMERCE — TIER-BY-TIER COMPARISON

### Unicommerce's Exact Plans (From Their Website)

**Standard (₹3/order, min ₹600/mo):** 1 facility, 1 Lakh SKUs, basic returns, VMS, payment reconciliation, mobile app, 3 user roles. NO purchase management, NO barcoding, NO API, NO FIFO, NO vendor management, NO omnichannel, NO ERP.

**Professional (₹3.5/order):** 2 facilities, 3 Lakh SKUs, enhanced returns, VMS, 9 user roles, purchase management, SKU-level barcoding, inward logistics. NO custom reports, NO API, NO FIFO, NO vendor management, NO omnichannel, NO ERP.

**Enterprise (custom pricing):** 3+ facilities, unlimited SKUs, customized returns, unlimited roles, item-level barcoding, custom reports, API access, FIFO/cycle count, vendor management, omnichannel, ERP integration.

### Honest Comparison at Launch (25 Features)

**Sellvio FREE (₹0) vs Unicommerce Standard (₹600+/mo):** **WE WIN**
- We match ALL 7 Standard features (orders, warehouse, returns, reconciliation, mobile, roles, VMS — VMS added in Phase 1B if sellers request)
- We ADD 14 features Standard doesn't have: ONDC, COD fraud, NDR, SLA timers, SKU mapping, inventory buffer, unlimited SKUs, API access, no lock-in, no setup fee, no min billing, bulk printing, manifest, auto-restore
- Price: ₹0 vs ₹600. More features at zero cost.

**Sellvio Starter (₹999) vs Unicommerce Professional (₹3,500/mo for 1K orders):** **WE MOSTLY WIN**
- We match 7 of 11 features
- We miss 4 (purchase management, barcoding, inward logistics, VMS) — added in Phase 1B within weeks if sellers request them
- We ADD 14 features Professional doesn't have
- Price: ₹999 vs ₹3,500. 3.5x cheaper + 14 extras. Missing 4 features available on demand.

**Sellvio Growth (₹2,499) vs Unicommerce Enterprise (₹15,000+/mo):** **NOT OUR LAUNCH TARGET**
- Enterprise sellers need FIFO, vendor management, custom reports, omnichannel, ERP
- We add these in Phase 1B/2 based on demand
- At launch we target Standard/Professional level sellers (90% of the underserved market)

### Our Pricing (Final)

| Plan | Price | Orders | Warehouses | SKUs | Roles |
|------|-------|--------|-----------|------|-------|
| **Free** | ₹0 | 200/mo | 1 | Unlimited | 2 |
| **Starter** | ₹999/mo | 1,000/mo | 2 | Unlimited | 5 |
| **Growth** | ₹2,499/mo + ₹1.50/order above 3K | 5,000/mo | 5 | Unlimited | 10 |
| **Pro** | ₹4,999/mo + ₹1/order above 5K | Unlimited | Unlimited | Unlimited | Unlimited |
| **Enterprise** | Custom | Unlimited | Unlimited | Unlimited | Custom |

**All plans include:** ONDC, COD fraud detection, NDR management, SLA timers, SKU mapping, API access, no lock-in, no setup fee, no min billing, 5-min onboarding, modern 2025 UI, unlimited SKUs, mobile PWA + Play Store.

### Phase 1B Features (Added Based on User Demand, Month 9-12)

These features are ready to build in 3 days to 1 week each. We only build them when sellers ask:

| Feature | Build Time | Triggers When |
|---------|-----------|---------------|
| VMS (video packing) | 3-4 days | First seller reports false return claim |
| Purchase management | 1 week | 5+ sellers ask for PO tracking |
| Barcoding | 4 days | 5+ sellers ask for barcode scanning |
| Inward logistics/GRN | 3 days | 5+ sellers ask for stock receipt tracking |
| Tally export | 1 week | 10+ sellers ask for Tally integration |
| FIFO/Cycle count | 1 week | Sellers with perishable goods request it |
| Vendor management | 1 week | Sellers with 5+ suppliers request it |
| Custom reports | 1 week | Sellers ask for reports we don't have |
| Weight capture | 4 days | Sellers report weight discrepancy losses |
| Pincode serviceability | 2 days | Sellers get orders from unserviceable areas |
| Address validation | 2 days | High NDR rate from bad addresses |
| COD OTP verification | 3 days | High COD fraud rate |
| WhatsApp notifications | 1 week | Revenue covers ₹999/mo BSP cost |

### Phase 2 Updates: Smart Connector Recovery (Post-Launch)

These make Sellvio connectors more reliable than Unicommerce. Build after launch when we have real traffic data:

| Feature | Build Time | What It Does | Triggers When |
|---------|-----------|--------------|---------------|
| Circuit breaker | 2 days | After 5 consecutive API failures → stop calling, auto-recover when API is back | Sellers report sync delays during marketplace outages |
| Health check ping | 1 day | Inngest cron every 15 min checks if each channel is alive → sets status to "error" if dead | Sellers report orders missing without knowing why |
| Missed order catch-up | 3 days | Periodic poll (every 30 min) finds orders on marketplace not in Sellvio DB | Sellers report missing orders (webhook was dropped) |
| Auto-reconnect | 2 days | If token refresh fails 3 times → notify seller, keep retrying silently | Amazon/Flipkart token issues |
| Sync status indicator UI | 1 day | Real-time health on Channels page: last sync, green/yellow/red, error count, retry button | Sellers want visibility into connector health |

**Already built (from audit):**
- Auto-retry with exponential backoff (3 attempts, 1s→2s→4s)
- Auto token refresh for Amazon (hourly) and Flipkart (daily)
- Sync logging in `sync_logs` table (every success/failure)
- Channel status tracking (`connected` / `error` / `syncing`)

---

---

## 12. PHASE COMPLETION CRITERIA (How You Know You're Ready to Move On)

### Phase 1 MVP: DONE When All These Pass ✅

```
FOUNDATION (Month 1):
□ Turborepo monorepo running locally (pnpm dev works)
□ Neon database connected, all tables created
□ Better Auth working (register, login, logout)
□ Can create a tenant (seller account)
→ MOVE ON when: you can register, login, and see an empty dashboard

PRODUCTS (Month 1):
□ Add a product (name, price, SKU, image, stock quantity)
□ Edit a product
□ Delete a product
□ List products with search and filter
□ Product detail page shows all info
→ MOVE ON when: you have 10 test products in the system

ORDERS (Month 1):
□ Order list page shows orders with status badges
□ Order detail page shows items, customer, address
□ Can change order status (new → confirmed → packed → shipped → delivered)
□ Status change updates timestamp automatically
→ MOVE ON when: you can create and process a test order end-to-end

INVENTORY (Month 1):
□ Stock quantity shown per product
□ Creating an order decreases stock
□ Low stock alert shows when stock < threshold
□ Manual stock adjustment works (add/remove)
→ MOVE ON when: create order for 1 unit → stock decreases by 1 → correct

DASHBOARD (Month 1):
□ Shows today's order count
□ Shows today's revenue
□ Shows pending shipments count
□ Shows low stock product count
□ Basic chart (last 7 days orders/revenue)
→ MOVE ON when: dashboard shows real numbers from your test data

SHOPIFY INTEGRATION (Month 2-3):
□ Shopify Partner account created
□ Development store created with 10 test products
□ "Connect Shopify" OAuth flow works
□ Products import from Shopify → your database
□ Orders from Shopify appear in your dashboard
□ Changing stock in your dashboard → Shopify stock updates
□ Shopify webhook: new order → appears in your dashboard within 5 seconds
□ Shopify webhook: order cancelled → status updates in your dashboard
→ MOVE ON when: full two-way sync works with zero manual intervention

AMAZON INTEGRATION (Month 3-4):
□ Amazon SP-API developer account registered
□ Sandbox OAuth flow works
□ Can pull product catalog from sandbox
□ Can pull orders from sandbox
□ Can push inventory updates via feed submission
□ Cross-channel sync: sell on Shopify → Amazon stock decreases
□ Cross-channel sync: sell on Amazon → Shopify stock decreases
→ MOVE ON when: inventory syncs correctly across both channels in <5 seconds

SHIPPING (Month 4-5):
□ Shiprocket test account created
□ Can check serviceability (which couriers deliver to pin code X)
□ Can compare shipping rates (cheapest/fastest)
□ Can create shipment and get tracking number
□ Can generate shipping label PDF
□ Can track shipment status
→ MOVE ON when: full order → shipment → tracking → delivery flow works

ONDC (Month 4-5):
□ Registered at portal.ondc.org
□ Ed25519 + X25519 keys generated
□ Connected to ONDC staging registry
□ /on_search returns your products when reference buyer app searches
□ /on_select returns correct price quote
□ /on_init validates serviceability and returns final quote
□ /on_confirm creates order in your system
□ /on_status returns current order state
□ /on_cancel handles cancellation correctly
□ Tested full flow with ONDC reference buyer app
□ Passed log validation at log-validation.ondc.org
→ MOVE ON when: complete buy flow works on ONDC staging

RETURNS + GST (Month 5-6):
□ Return request can be created (from any channel)
□ Return can be approved or rejected
□ Approved return triggers reverse pickup (Shiprocket)
□ Refund amount calculated correctly
□ GST invoice PDF generated correctly (CGST + SGST + IGST)
□ Invoice number auto-increments
□ Bulk invoice download works
→ MOVE ON when: return flow works end-to-end, invoice PDF looks professional

PAYMENT RECONCILIATION (Month 5-6):
□ Track expected vs received payments per order
□ Flag discrepancies automatically
□ Show reconciliation dashboard (pending/processing/settled/withheld)
□ Export reconciliation report to CSV
→ MOVE ON when: you can see where every rupee is

MOBILE + BILLING (Month 5-6):
□ Dashboard works on mobile phone (responsive PWA)
□ Can install as PWA on phone home screen
□ Works offline (shows cached data)
□ Razorpay test mode: can create subscription
□ Razorpay test mode: payment succeeds with test card
□ Free tier enforced (blocks operations above 200 orders)
□ Upgrade flow works (Free → Starter → Growth → Pro)
→ MOVE ON when: a seller can sign up, use free tier, and upgrade — all on phone

LAUNCH READY (Month 6-7):
□ ALL above checkboxes are ✅
□ End-to-end test: register → connect Shopify → import products →
  receive order → accept → book shipping → track → deliver → get paid
□ No critical bugs in the last 7 days
□ Landing page live
□ Pricing page live
□ 3 blog posts published (SEO)
□ 1-2 YouTube demo videos recorded
□ Domain purchased and connected
□ Deployed to Vercel + Cloudflare Workers
□ Shopify App Store submission ready

→ LAUNCH when: all boxes checked. Not before.
  Ship ugly but working > pretty but delayed.
```

### Phase 2 DONE When: ✅

```
□ Flipkart integration working (orders + inventory sync)
□ Meesho integration working
□ At least 3 more marketplace integrations live
□ Tally export working (sellers can export to Tally with 1 click)
□ WhatsApp notifications working (order alerts to seller)
□ 200+ free users
□ 20+ paid users
□ Revenue > ₹20,000/month
□ Monthly churn < 10%
□ Shopify App Store rating > 4.0 stars
□ No critical bugs in last 14 days

→ MOVE TO PHASE 3 when: revenue is growing, users are staying,
  and you have bandwidth to build AI features
```

### Phase 3 DONE When: ✅

```
□ AI inventory forecasting working (tested on 30+ days of real data)
□ Smart order routing working (for sellers with 2+ warehouses)
□ At least 5 more marketplace integrations live
□ ONDC production live (revenue covers ₹55K/month)
□ 2,000+ free users
□ 200+ paid users
□ Revenue > ₹3,00,000/month
□ Monthly churn < 5%
□ At least 1 seller testimonial video
□ Press coverage (Inc42, YourStory, or similar)
□ G2/Capterra listing with reviews

→ MOVE TO PHASE 4 when: product-market fit confirmed (sellers are
  referring other sellers without you asking)
```

### Phase 4 DONE When: ✅

```
□ 40+ integrations live (matching 250+ of Unicommerce's coverage)
□ Enterprise features (WMS, B2B, API) available
□ 5,000+ total users
□ 500+ paid users
□ Revenue > ₹10,00,000/month
□ Hired first team member
□ Considering fundraise (or already profitable)

→ WHAT'S NEXT: Scale. Hire. Expand to Southeast Asia.
  Consider fundraise at ₹4-5 Cr ARR.
```

---

## 13. DAILY ROUTINE (What You Do Every Day While Building)

```
DURING BUILDING PHASE (Month 1-7):

MORNING (2-3 hours):
├── Code the next feature on your weekly plan
├── Focus on ONE thing at a time
├── Don't jump between features
└── Commit to GitHub after every working session

AFTERNOON (2-3 hours):
├── Continue coding
├── OR test what you built in the morning
├── Fix bugs immediately (don't accumulate tech debt)
└── Write a brief note: "What I built today"

EVENING (1 hour):
├── Talk to 1 seller (WhatsApp/call)
│   "What's your biggest frustration with managing orders?"
│   "How do you sync inventory across platforms today?"
│   "Would you try a free tool that does X?"
├── This is MORE IMPORTANT than coding
└── Build what sellers need, not what you imagine

WEEKLY:
├── Monday: Plan what to build this week (3-5 specific tasks)
├── Friday: Test everything you built this week
├── Sunday: Write 1 blog post or record 1 video (SEO)
└── Track progress against phase completion checklist

AFTER LAUNCH (Month 7+):
├── Morning: Check user feedback, fix urgent bugs
├── Afternoon: Build next integration/feature
├── Evening: Talk to 2-3 sellers, respond to support messages
├── Weekly: Check metrics (users, paid, revenue, churn)
└── Monthly: Review phase completion checklist — ready to advance?
```

---

*Complete implementation plan with phase completion criteria. You know EXACTLY when to move to the next phase — every checkbox must be ✅ before advancing. Total MVP cost: ₹0-900. Start today.*
