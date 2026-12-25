/**
 * Shared API entity shapes for the B1 modules (items, channels, khata),
 * the B2 modules (orders/imports, purchase plans), the B4 modules
 * (packing work orders, segregation), the B5 modules (dispatch,
 * returns/loss, invoices) and the B6 modules (reports/analytics,
 * users & roles, CRM).
 * Numeric fields arrive as decimal strings (or null) — never floats.
 * Row/line counts are plain numbers.
 */

export interface Channel {
  id: string
  name: string
  code: string
  idScheme: string
  adapterKey: string
  /** Nullable INT with no default (0002_masters.sql): a channel that has
   *  never had an import format saved sends null. It is a NUMBER, not a
   *  string — the old declaration was wrong on both counts. */
  activeFormatVersion: number | null
  status: string
}

/**
 * Versioned per-channel mapping from spreadsheet columns to system fields
 * (FR-CHN-05). `layout` picks the sheet shape: 'long' is one row per
 * store+item; 'matrix' is the shape the marketplaces actually send — one row
 * per item and one column per store.
 */
export interface ImportFormatConfig {
  version?: number
  sheet_name?: string
  header_row: number
  layout?: 'long' | 'matrix'
  columns: Record<string, string>
  mandatory_fields: string[]
  ignore_columns?: string[]
}

export interface ImportFormatVersion {
  version: number
  config: ImportFormatConfig
  createdAt: string
}

/** What a candidate config resolves to against a sample workbook. */
export interface ImportFormatPreview {
  sheets: string[]
  sheet: string
  headers: string[]
  mapped: Record<string, string>
  /** Fields whose configured header isn't in the sheet — usually a typo. */
  unresolved: string[]
  storeColumns: string[]
  ignored: string[]
  layout: string
}

/** Go's RowError marshals with exported names. */
export interface PreviewRowError {
  RowNumber: number
  Reason: string
}

export interface ParsedPreviewRow {
  RowNumber: number
  StoreCode: string
  ChannelCode: string
  ItemName: string
  Qty: string
  UOM: string
  Rate: string
}

export interface ImportFormatPreviewResult {
  preview: ImportFormatPreview
  /** Structural problem, reported as data so the operator can fix the config. */
  error?: string
  rows?: ParsedPreviewRow[]
  rowsRead?: number
  rowsParsed?: number
  rejected?: PreviewRowError[]
}

/** One stage of the day's work, in the items' base UOM. */
export interface PipelineStage {
  key: 'ordered' | 'bought' | 'graded' | 'packed' | 'dispatched'
  label: string
  qty: string
  /** Percent of ordered; null when nothing was ordered that day. */
  pct: string | null
}

export interface DayPipeline {
  date: string
  stages: PipelineStage[]
  rejected: string
  money: {
    /** What the day's buying cost. */
    spend: string
    /** Produce paid for and rejected, at the rate it was bought for. */
    wasteValue: string
    /** Capital in stock right now — a running balance, not day-scoped. */
    stockValue: string
  }
  /** Absent when nothing was rejected that day. */
  worstWasteVendor?: { name: string; value: string }
}

/** One row of the top-items ranking (FR-ANL-01). */
export interface TopItemRow {
  itemId: string
  nameEn: string
  /** Base-UOM quantity the indents asked for in the range. */
  demandedQty: string
  /** Dispatched, net of returns, grade B counted at half rate. */
  soldQty: string
  /** sold / demanded as a percentage; null when the item was never ordered. */
  fillPct: string | null
  revenue: string
  stores: number
  orderLines: number
}

export interface TopItemsReport {
  rows: TopItemRow[]
}

export interface ChannelStore {
  id: string
  channelId: string
  storeCode: string
  name: string
  city: string
  address: string
  /** Created automatically by an order import — needs human review. */
  autoCreated: boolean
  status: string
}

/** One item as listed on a channel: its per-channel article code, price, spec. */
export interface ChannelArticle {
  id: string
  /** Null for a quarantined code: the channel uses it but nothing maps to it yet. */
  itemId: string | null
  nameEn: string
  nameHi: string
  baseUom: string
  channelCode: string
  channelName: string
  channelPrice: string | null
  qualitySpec: string
  status: string
}

export interface Item {
  id: string
  productCode: string
  nameEn: string
  nameHi: string
  category: string
  baseUom: string
  // Unit -> factor in the base UOM, as JSON numbers (e.g. { crate: 20, pack: 0.5 }).
  uomConversions: Record<string, number> | null
  /**
   * Products bought as one line on the buying list — "Baby Potato" covering the
   * 300 gm and 500 gm packs. Empty or absent means the item is bought on its
   * own, which is most of them.
   */
  buyGroup?: string
  bufferPct: string | null
  wastagePctOverride: string | null
  wastagePctLearned: string | null
  crateKg: string | null
  catchWeight: boolean
  nominalPackWeight: string | null
  weightVariancePct: string | null
  rateBandMin: string | null
  rateBandMax: string | null
  maxEntryQty: string | null
  /** HSN code + GST rate (%) for the tax invoice; always present from the API. */
  hsnCode?: string
  gstRate?: string
  status: string
  /** FR-IND-05: onboarded by the importer from an unmapped code — needs a
   *  human to confirm its name, UOM and pricing before it is trusted. */
  autoCreated?: boolean
  aliases: string[]
  /**
   * Improvement #1: which channels this item is listed on. Shown in the list so
   * two rows for the same produce are visible as duplicates without opening
   * each one.
   */
  channels?: { channel: string; channelCode: string; channelName: string }[]
}

/** An item's listing on a sales channel (channelCode = the channel's SKU). */
export interface ItemChannelLink {
  id: string
  channelId: string
  channelCode: string
  channelName: string
  channelPrice: string | null
  qualitySpec: string | null
  status: string
  /** ADR 0007: one ordered unit expressed in `purchaseUom`; null = read it from the file's UOM text. */
  packQty: string | null
  /**
   * ADR 0007 rev 2: the unit this channel's demand is BOUGHT in. '' means the
   * item's own base unit, which is the single-unit case.
   *
   * This is also the unit `packQty` is counted in — NOT the item's base UOM,
   * which is only the same thing while this is empty.
   */
  purchaseUom: string
  /**
   * What one pack of THIS channel's SKU weighs, in kg. null falls back to the
   * item's own figure — the marketplaces disagree about the same produce, and
   * one number covering both flags nothing.
   */
  nominalPackWeight: string | null
  /**
   * How far a packed pack may stray from that weight, percent. Per channel for
   * the same reason: bottle gourd is 500 g on both, but Blinkit accepts
   * 400-600 g and Flipkart wants 475-525 — tolerances four times apart on an
   * identical nominal. null falls back to the item's own.
   */
  weightVariancePct: string | null
}

export interface ItemAuditEntry {
  id: string
  /** LEFT JOIN on a nullable user_id — matches ItemAuditEntry.userName. */
  userName: string | null | null
  action: string
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  ts: string
}

/** GET /items/{id}/rate-band-suggestion — trailing-30-day purchase-rate band
 *  (FR-ITM-16). min/max are null and count 0 when there is no history. */
/** GET /items/{id}/wastage-learning (FR-GRD-06): the learned wastage, the
 *  window it was computed over, and when. */
export interface ItemWastageLearning {
  learnedPct: string | null
  windowDays: number
  computedAt: string | null
}

export interface ItemRateBandSuggestion {
  min: string | null
  max: string | null
  count: number
}

/** GET /items/{id}/activity?days=N — trailing-N-day movement rollup sourced
 *  from the kernel ledger (FR-ITM-11). currentStock is total on-hand, not
 *  windowed. All figures are decimal strings in the item's base UOM. */
export interface ItemActivity {
  days: number
  purchased: string
  packed: string
  dispatched: string
  wastage: string
  currentStock: string
}

export interface Vendor {
  id: string
  name: string
  type: 'mandi' | 'farm'
  phone: string
  address: string
  gstin: string
  openingBalance: string
  status: string
  /** Amount payable to the vendor; negative = advance paid. */
  balance: string
  /** How many items this vendor supplies — drives the Assigned items badge. */
  itemCount?: number
}

/**
 * The ledger ref_type of a vendor-khata posting. These are the values the
 * BACKEND emits (grep `RefType:` in internal/modules) — not the mock's
 * spelling. 'stock_in_credit' is mock-only and kept so the demo build still
 * renders; the real API posts a stock receipt as 'stock_in'.
 */
export type KhataEntryType =
  | 'opening_balance'
  | 'stock_in'
  | 'stock_in_credit'
  | 'vendor_payment'
  | 'khata_adjustment'
  | 'rate_correction'
  | 'purchase_correction'
  | 'purchase_edit'
  | 'purchase_void'

export interface KhataEntry {
  ts: string
  type: KhataEntryType
  delta: string
  runningBalance: string
  meta: Record<string, string> | null
}

export interface OutstandingRow {
  vendorId: string
  name: string
  phone: string
  balance: string
  /** Oldest credit not yet covered by payments (FIFO); null when nothing is due. */
  oldestUnpaid: string | null
}

/* ------------------------------------------------------------------ */
/* Orders & imports (B2)                                              */
/* ------------------------------------------------------------------ */

export interface ImportRejectedRow {
  RowNumber: number
  Reason: string
}

export interface ImportSummary {
  rowsRead: number
  matched: number
  quarantined: number
  /** Items the importer onboarded itself from an unmapped code (FR-IND-05). */
  autoCreated?: number
  rejected: ImportRejectedRow[]
}

/** 201 body from POST /imports. */
export interface ImportResponse {
  indentId: string
  summary: ImportSummary
}

/** FR-IND-10: one store's share of a day's requirement for an item. */
export interface RequirementStoreLine {
  /** The order line's own id — what a correction is addressed to. */
  id: string
  itemId: string
  itemName: string
  storeId: string
  channelId: string
  storeCode: string
  storeName: string
  channel: string
  channelCode: string
  qty: string
  uom: string
  baseQty: string
}

export interface Indent {
  id: string
  channelCode: string
  fulfilmentDate: string
  source: string
  status: string
  summary: ImportSummary
  createdAt: string
  /** Importing user's name; always present from the API (empty string if unknown). */
  createdByName?: string
  openQuarantine: number
}

/** An imported order row that didn't match any known item. */
/** One channel's SKU on a mapping-grid row. */
export interface MappingGridCell {
  channelCode: string
  /** Any one open quarantine row for this code; resolving it closes the rest. */
  quarantineRowId: string | null
  itemName: string
  qty: string
  uom: string
  /** How many order rows (one per store) sit behind this code. */
  rows: number
}

export interface MappingGridRow {
  key: string
  kind: 'mapped' | 'unmapped'
  itemId: string | null
  itemName: string
  baseUom: string
  /** channel code -> that channel's SKUs for this product */
  cells: Record<string, MappingGridCell[]>
  suggestions: QuarantineSuggestion[]
  waitingRows: number
}

/** GET /orders/mapping-grid — one row per product, one column per channel. */
export interface MappingGrid {
  date: string
  channels: string[]
  rows: MappingGridRow[]
}

/** An existing item whose name resembles one being typed (duplicate guard). */
export interface SimilarItem {
  itemId: string
  nameEn: string
  productCode: string
  baseUom: string
  reason: string
}

/** A candidate master item for an unmatched imported row (ADR 0007). */
export interface QuarantineSuggestion {
  itemId: string
  nameEn: string
  baseUom: string
  /** Why it is being offered, shown to the operator instead of a hidden score. */
  reason: string
  /**
   * Whether this is safe to accept in one click. False when the existing item
   * is BROADER than the imported name — "Mango" for "Kesar Mango" — which is
   * how distinct varieties collapse into one stock pool.
   */
  confident?: boolean
  /** The words the import carries that this item lacks: the qualifier. */
  extraWords?: string[]
  /** A Cut & Process basket, not a plain item — mapping routes it there and
   *  explodes it into component demand rather than buying it as-is. */
  isRecipe?: boolean
}

export interface QuarantineRow {
  id: string
  channelCode: string
  itemName: string
  storeCode: string
  qty: string
  uom: string
  status: string
  /** Ranked likely matches; absent on an older server. */
  suggestions?: QuarantineSuggestion[]
}

/** Aggregated demand for one item on a fulfilment date. */
/** GET /purchases/progress?date= — buying progress against the day's plan. */
export interface PurchaseProgressRow {
  itemId: string
  nameEn: string
  nameHi: string
  required: string
  purchased: string
  remaining: string
}

export interface RequirementItem {
  itemId: string
  nameEn: string
  nameHi: string
  baseUom: string
  totalQty: string
  /** Channel code → quantity, e.g. { BLK: "60", FLP: "40" }. */
  byChannel: Record<string, string>
}

/* ------------------------------------------------------------------ */
/* Purchase plans (B2)                                                */
/* ------------------------------------------------------------------ */

/** The working behind a plan line, for the expandable explanation row. */
export interface PlanLineInputs {
  poQty: string
  bufferPct: string
  wastagePct: string
  /** Where the wastage % came from: "override" or "learned". */
  wastageSrc: string
  usableStock: string
  gross: string
  net: string
  /** Plain-words rounding step, e.g. "6 crates × 20 kg", or "none". */
  rounding: string
  formula: string
}

export interface PlanLine {
  id: string
  itemId: string
  nameEn: string
  nameHi: string
  baseUom: string
  computedQty: string
  adjustedQty: string | null
  finalQty: string
  inputs: PlanLineInputs
  /** Demand moved after the buyer adjusted this line — needs a re-look. */
  changedSinceAdjust: boolean
  byChannel: Record<string, string>
  /** ISO timestamp of the item's last physical stock count, or null if never
   *  counted (FR-STK-12). */
  lastCountedAt: string | null
  /** True when the item has not been counted within the configured window, so
   *  its on-hand figure (which the net-required subtraction leans on) is
   *  unverified. */
  countStale: boolean
}

export interface PurchasePlan {
  date: string
  lines: PlanLine[]
  /** False when unmapped codes mean this list is missing demand. */
  complete?: boolean
  unmappedCodes?: number
  unmappedRows?: number
  /**
   * Whether the buyers' phones can see this day's list.
   *
   * The plan is built the moment an indent is imported so buying never waits on
   * an admin login (FR-PUR-01) — but it stays off the phones until somebody
   * releases it, because a plan built while codes are still in quarantine is
   * real, plausible and short. The admin sees it either way; that is precisely
   * who should be looking at an incomplete list.
   */
  released?: boolean
  releasedAt?: string | null
  releasedBy?: string | null
}

/* ------------------------------------------------------------------ */
/* Purchase entries — mandi flow, edit + Admin correction (FR-PUR-11) */
/* ------------------------------------------------------------------ */

/** One line of a recorded purchase. `stockInId` is null until the stock-in
 *  is confirmed; once set, the entry is frozen to plain edits. */
export interface PurchaseEntryLine {
  id: string
  itemId: string
  nameEn: string
  qty: string
  uom: string
  rate: string
  rateStatus: string
  amount: string
  cratesTaken: number
  stockInId: string | null
  /** FR-PUR-13: set when an out-of-band entry was explicitly confirmed. */
  deviation: { deviations?: string[]; confirmedBy?: string } | null
  /** FR-PUR-08: false when the purchase list had no line for this item. */
  planned: boolean
  /** The purchase-list line this entry fulfils, when it was planned. */
  planLineId: string | null
}

export interface PurchaseEntry {
  id: string
  vendorId: string
  vendorName: string
  datetime: string
  paymentStatus: string
  status: string
  lines: PurchaseEntryLine[]
}

/** PATCH /purchases/{id} — edit qty/rate/crates of a not-yet-stocked-in line.
 *  Nil fields are left unchanged; amount recomputes as qty*rate. */
export interface PurchaseEditLine {
  lineId: string
  qty?: string
  rate?: string
  cratesTaken?: number
}

/** POST /purchases/{id}/admin-correct — Admin-only reversal of a confirmed
 *  purchase; returns the compensating deltas it posted. */
export interface PurchaseCorrectionResult {
  ok: boolean
  reversedKhata: string
  reversedStockU: string
  reversedCrates: number
}

/* ------------------------------------------------------------------ */
/* Packing board & work orders (B4)                                   */
/* ------------------------------------------------------------------ */

/** One row on the packing board — a worker's day at a glance. */
export interface PackingBoardWorker {
  userId: string
  name: string
  target: string
  packed: string
  openLines: number
  atRisk: number
}

/** An assignable packing worker (for the work-order form). */
export interface PackingWorker {
  id: string
  name: string
  role: string
}

export interface WorkOrderLine {
  id: string
  itemId: string
  nameEn: string
  nameHi: string
  grade: string
  targetQty: string
  packCount: number | null
  storeCode: string | null
  /** The marketplace this line is packed for. Null when the line has none. */
  channelName?: string | null
  /** assigned | in_progress | packed | labeled | segregated | cancelled. */
  status: string
  packedQty: string
  /** FR-PCK-09: open line idle past the tenant's threshold. Not a status. */
  atRisk: boolean
}

export interface WorkOrder {
  id: string
  assignedName: string
  assignedUserId: string
  status: string
  lines: WorkOrderLine[]
}

/* ------------------------------------------------------------------ */
/* Segregation (B4)                                                   */
/* ------------------------------------------------------------------ */

/** delta = (confirmedQty ?? packedQty) − poQty. */
export interface SegregationLine {
  id: string
  itemId: string
  nameEn: string
  grade: string
  packedQty: string
  confirmedQty: string | null
  /** Number of packs (from the work-order line) and label print status. */
  packCount?: number | null
  labelStatus?: 'printed' | 'queued' | 'none'
  status: string
  poQty: string
  delta: string
}

export interface SegregationStore {
  storeId: string
  storeCode: string
  /** Store's channel code; always present from the API. */
  channel?: string
  complete: boolean
  /** FR-SEG-06: why the store was completed with lines still unconfirmed. */
  overrideReason?: string | null
  completedBy?: string | null
  completedAt?: string | null
  lines: SegregationLine[]
}

/* ------------------------------------------------------------------ */
/* Dispatch (B5)                                                      */
/* ------------------------------------------------------------------ */

/** One row of GET /drivers. Name/phone come from the linked user. */
export interface Driver {
  userId: string
  name: string
  phone: string
  licenseNumber: string
  /** yyyy-mm-dd. */
  licenseExpiry: string
  /** Licence runs out within the warning window — show the amber pill. */
  expiringSoon: boolean
  address?: string
  /** media_assets ids (kind 'kyc') for the licence / ID photos on file. */
  kycMediaIds?: string[]
}

/** A driver whose licence falls due within the warning window (FR-DSP-10). */
export interface ExpiringDriver {
  userId: string
  name: string
  phone: string
  licenseNumber: string
  licenseExpiry: string
  /** Days until expiry; 0 or negative means already expired. */
  daysLeft: number
}

/** One row of GET /dispatches?date= — a trip at a glance. */
export interface DispatchSummary {
  id: string
  fulfilmentDate?: string
  driverName: string
  driverUserId: string
  /** Driver's phone, for the trips view. */
  driverPhone?: string
  vehicleNumber: string
  status: string
  /** Line count on the trip. */
  lines: number
  /** Distinct store codes the trip covers. */
  stores?: string[]
  /** Total quantity loaded across all lines. */
  totalQty?: string
  /** Containers going out on the trip. */
  crates?: number
  boxes?: number
}

/** One line of GET /dispatches/{id}/trip. */
/** One barcode scanned at the gate against a dispatch line (FR-DSP-06). */
export interface GateScan {
  barcode: string
  gate?: string
  driverId?: string
  scannedBy?: string
  ts?: string
  /**
   * Whether the barcode matched the code this line's label was printed from.
   * `false` means a box that was not this line's went past the gate; the trip
   * was deliberately not blocked, so this flag is the only record of it.
   * `null`/absent = nothing to compare against, or a scan taken before the
   * check existed — neither is a mismatch.
   */
  matched?: boolean | null
}

export interface TripLine {
  id: string
  storeCode: string
  nameEn: string
  nameHi: string
  grade: string
  qty: string
  /** Gate scans on this line; absent on an older server. */
  scans?: GateScan[]
  /** Set only when the line was sent WITHOUT a gate scan; null = scanned normally. */
  verifiedAt?: string | null
  /** Who decided to send it unscanned — resolve through DispatchTrip.people. */
  verifiedById?: string | null
  /** Why it travelled without a scan, in their words. */
  verifyReason?: string | null
}

/** Containers loaded for one store on this trip (FR-DSP-05). */
export interface TripContainer {
  storeId: string
  storeCode: string
  assetType: string
  count: number
}

/** One recorded firing of the FR-DSP-10 licence check. */
export interface LicenceExpiryRun {
  id: string
  state: string
  ranAt: string
  error: string | null
  summary?: {
    expiringCount?: number
    drivers?: {
      userId: string
      name: string
      licenseNumber: string
      licenseExpiry: string
      daysLeft: number
    }[]
  }
}

export interface DispatchTrip {
  vehicleNumber: string
  status: string
  lines: TripLine[]
  containers?: TripContainer[]
  /** userId → name, for the ids inside scans and line verifications. */
  people?: Record<string, string>
  /** Request #10: when the vehicle actually left, set by the driver. Distinct
   *  from the confirmation, which is when the trip was signed off. */
  departedAt?: string | null
  /** When the driver reported back; null while the trip is still out. */
  returnedAt?: string | null
}

/* ------------------------------------------------------------------ */
/* Returns / RTV & loss (B5)                                          */
/* ------------------------------------------------------------------ */

export type RtvLineType = 'not_sent' | 'damaged' | 'gate_rejected'

/** One dispatched line with what the store signed for (FR-RTV-01). */
export interface RtvDelivery {
  dispatchLineId: string
  storeCode: string
  nameEn: string
  grade: string
  dispatchedQty: string
  acceptedQty: string | null
  returnedQty: string
  acknowledgmentRef: string
  /** Request #9: the photo the driver took at the door, if any. */
  proofMediaId?: string | null
  /** What the driver reported at the door — damage, a refusal, a store issue. */
  driverNote?: string
}

/** One line of GET /dispatches/{id}/rtv. */
export interface RtvLine {
  id: string
  type: RtvLineType
  reasonCode: string
  qty: string
  nameEn: string
  grade: string
  storeCode: string
  /** ₹ value of the loss (or not-sent value) at the billing rate. */
  /** Nullable: rtv.go reads loss_value with no COALESCE on this path. */
  lossValue: string | null
  reinspected: boolean
}

/** Per-channel row of GET /loss?date=. */
export interface LossChannel {
  channel: string
  nameEn?: string
  damageLoss: string
  notSentValue: string
}

export interface LossReport {
  date: string
  channels: LossChannel[]
  /** Day-close state — close/reopen via POST /days/{date}/close|reopen. */
  closed: boolean
  /** Provisional while any dispatch's RTV window is open; final once elapsed (FR-RTV-12). */
  status?: 'provisional' | 'final'
}

/* ------------------------------------------------------------------ */
/* Invoices (B5)                                                      */
/* ------------------------------------------------------------------ */

/** One row of GET /pos?date= — a channel PO an invoice can be cut from. */
export interface PoSummary {
  id: string
  storeCode: string
  channel: string
  /** Line count on the PO. */
  lines: number
}

/** One row of GET /invoices?date=. */
export interface InvoiceSummary {
  id: string
  /** FY number once issued, null while draft. */
  number: string | null
  status: string
  channel: string
  storeCode: string
  date: string
  totals: { grandTotal: string }
}

/** billable = dispatched − notSent − gateRejected − damaged (unless overridden). */
export interface InvoiceLine {
  id: string
  nameEn: string
  grade: string
  dispatchedQty: string
  notSentQty: string
  gateRejectedQty: string
  damagedQty: string
  billableQty: string
  overridden: boolean
  /** The unit every quantity AND the rate on this line are in. Since the
   *  billing fix these are PACKS whenever the marketplace orders in packs, so
   *  a bare number here means something different from the warehouse figure. */
  uom: string
  rate: string
  amount: string
}

export interface InvoiceDetail {
  id: string
  status: string
  date: string
  number: string | null
  storeCode: string
  channel: string
  totals: { grandTotal: string }
  lines: InvoiceLine[]
}

/* ------------------------------------------------------------------ */
/* Reports & analytics (B6)                                           */
/* ------------------------------------------------------------------ */

/** Where a wastage quantity was recorded. */
export type WastageSource = 'grading' | 'packing' | 'rtv'

/** One row of GET /analytics/wastage?from=&to=. */
export interface WastageRow {
  day: string
  itemId: string
  nameEn: string
  nameHi: string
  source: WastageSource
  qty: string
  /** ₹ value of the wastage at the billing rate. */
  value: string
  /** Wastage as a % of the item's throughput (received) in the window (FR-ANL-03). */
  pctOfThroughput?: string | null
}

/** One wastage record behind an aggregate cell, with its source document (FR-ANL-07). */
export interface WastageDrillLine {
  id: string
  ts: string
  source: WastageSource
  qty: string
  value: string
  /** Evidence video/photo, when the source required one. */
  mediaId: string | null
  /** The grading record, packing record, or RTV line this came from. */
  refId: string
  /** Grader or packer who recorded it. */
  actor: string
  reason: string
  /** RTV only: not_sent | damaged | gate_rejected. */
  rtvType: string
  /** RTV only: the store the return came from. */
  storeCode: string
}

export interface WastageReport {
  from: string
  to: string
  rows: WastageRow[]
}

/** One row of GET /analytics/sales?from=&to=. */
export interface SalesRow {
  day: string
  channel: string
  storeCode?: string
  category?: string
  itemId: string
  nameEn: string
  qty: string
  value: string
}

export interface SalesReport {
  from: string
  to: string
  rows: SalesRow[]
}

/** One confirmed dispatch line behind a sales cell (drill-through). */
export interface SalesDrillLine {
  dispatchId: string
  vehicleNumber: string
  gate: string
  storeCode: string
  grade: string
  qty: string
  returnedQty: string
  netQty: string
  rate: string
  value: string
  confirmedAt: string | null
}

/** An invoice document that bills a sales cell's store-day. */
export interface SalesDrillDocument {
  invoiceId: string
  formattedNumber: string
  status: string
  storeCode: string
}

/** Source rows + documents behind one aggregated sales cell. */
export interface SalesDrill {
  date: string
  itemId: string
  store: string
  lines: SalesDrillLine[]
  documents: SalesDrillDocument[]
}

/** One row of GET /analytics/fill-rate?date=. */
export interface FillRateRow {
  channel: string
  storeCode: string
  nameEn?: string
  ordered: string
  delivered: string
  /** delivered / ordered × 100, one decimal. */
  fillPct: string
}

export interface FillRateReport {
  date: string
  rows: FillRateRow[]
}

/** Per-store performance over the trailing 30 days (FR-CHN-07). */
export interface StoreReportRow {
  storeCode: string
  ordered: string
  delivered: string
  /** delivered / ordered × 100; "—" when nothing was ordered. */
  fillPct: string
}

export interface StoreReport {
  rows: StoreReportRow[]
}

/* ------------------------------------------------------------------ */
/* Users & roles (B6)                                                 */
/* ------------------------------------------------------------------ */

/** Per-module access level (mirrors lib/auth PermissionLevel). */
export type RolePermissionLevel = 'none' | 'read' | 'write_own' | 'write' | 'full'

/** One row of GET /users. */
export interface AppUser {
  id: string
  name: string
  phone: string
  /** The PRIMARY role — what their token carries and what the row is labelled with. */
  roleId: string
  roleName: string
  /**
   * Every role held, primary included (developer request #11). Effective
   * permissions are the union of these, highest level per module.
   */
  roles: { id: string; name: string }[]
  status: 'active' | 'deactivated'
  /** Free-form extra fields (address, id numbers, notes…). */
  details: Record<string, string> | null
}

/** One row of GET /roles. Core roles are read-only. */
export interface Role {
  id: string
  name: string
  isCore: boolean
  /** Backend module code → level; missing modules mean "none". */
  permissions: Record<string, RolePermissionLevel>
}

/** One row of GET /audit-log?entity=. */
export interface AuditEntry {
  id: string
  userName: string
  action: string
  entity: string
  entityId: string
  before: unknown
  after: unknown
  ts: string
}

/* ------------------------------------------------------------------ */
/* CRM (B6)                                                           */
/* ------------------------------------------------------------------ */

export type CrmEntityType = 'channel' | 'store' | 'vendor'

/** One row of GET /contacts?entityType=&entityId=. */
export interface CrmContact {
  id: string
  entityType: CrmEntityType
  entityId: string
  name: string
  roleTitle: string
  phone: string
  email: string
  notes: string
}

/** One row of GET /crm/notes?entityType=&entityId=. */
export interface CrmNote {
  id: string
  entityType: CrmEntityType
  entityId: string
  body: string
  /** LEFT JOIN on a nullable author_id. */
  authorName: string | null
  createdAt: string
}

/** One row of GET /crm/reminders. */
export interface CrmReminder {
  id: string
  entityType: CrmEntityType
  entityId: string
  title: string
  dueAt: string
  /** Assignment is optional, so an unassigned reminder sends null. */
  assigneeName: string | null
  status: 'open' | 'done'
  /** Open past its due time — show the red pill. */
  overdue: boolean
}

/* ------------------------------------------------------------------ */
/* Stock                                                              */
/* ------------------------------------------------------------------ */

/** One row of GET /stock/current — on-hand quantity split by grade. */
export interface StockRow {
  itemId: string
  nameEn: string
  /** The unit every quantity on this row is counted in — 'kg', 'piece', 'pack'. */
  baseUom: string
  byGrade: { A?: string; B?: string; P?: string; U?: string }
  total: string
}

export interface StockCurrent {
  stock: StockRow[]
}

/** FR-STK-07: the day's pipeline per item, from requirement through dispatch. */
export interface StockVsIndentRow {
  itemId: string
  nameEn: string
  requirement: string
  stockedIn: string
  /** Graded stock free to allot: on hand minus open work-order claims. */
  gradedUsable: string
  /** FR-PCK-03: already claimed by open work orders. */
  reserved: string
  packed: string
  dispatched: string
  shortfall: string
}
export interface StockVsIndentResponse {
  rows: StockVsIndentRow[]
}

export interface VendorWasteRow {
  vendorId: string
  vendor: string
  inspected: string
  reject: string
  wastePct: string
}

export interface VendorWasteItemRow {
  vendorId: string
  itemId: string
  nameEn: string
  inspected: string
  reject: string
  wastePct: string
}

/** GET /api/v1/analytics/vendor-waste — grading reject rate per vendor and per
 *  vendor×item; drives the buying-screen buffer hint (buy extra from high-waste
 *  vendors) and the vendor-quality scorecard. */
export interface VendorWasteReport {
  vendors: VendorWasteRow[]
  items: VendorWasteItemRow[]
}

/** Countable/adjustable buckets: loose physical grades (packed P is reserved). */
export type StockGrade = 'A' | 'B' | 'U'

/** A manual adjustment (FR-STK-06) or a physical count (FR-STK-12). Both post a
 *  compensating stock_item ledger delta; `countedQty` is set only for counts. */
export interface StockAdjustment {
  id: string
  itemId: string
  nameEn: string
  grade: StockGrade
  source: 'manual' | 'count'
  systemQty: string
  countedQty: string | null
  delta: string
  reason: string
  by: string | null
  at: string
}

export interface StockAdjustmentsResponse {
  adjustments: StockAdjustment[]
}

/** Response of POST /stock/adjustments and POST /stock/counts. */
export interface StockAdjustmentResult {
  id: string
  grade: StockGrade
  systemQty: string
  /** Present on a manual adjustment. */
  delta?: string
  /** Present on a count. */
  countedQty?: string
  variance?: string
  newQty: string
}

export interface CountVarianceRow {
  day: string
  itemId: string
  nameEn: string
  nameHi: string
  grade: StockGrade
  variance: string
  value: string
}

export interface CountVarianceReport {
  from: string
  to: string
  rows: CountVarianceRow[]
}

/** On-hand stock valued at the item's weighted-average purchase rate (FR-STK-10). */
export interface StockValuationRow {
  itemId: string
  nameEn: string
  nameHi: string
  baseUom: string
  onHand: string
  avgRate: string
  value: string
  /** Days since the item's most recent confirmed stock-in (null if none). */
  ageDaysSinceLastIn?: string | null
  /** Movement over the selected range: qty in / out from the stock ledger. */
  movedIn?: string
  movedOut?: string
}

export interface StockValuationReport {
  rows: StockValuationRow[]
}

/** An indent a lot serves (FR-STK-11). */
export interface StockLotIndent {
  indentId: string
  channel: string
}

/** One received lot (a confirmed stock-in) in the lot view (FR-STK-11). */
export interface StockLot {
  lotId: string
  date: string
  vendorId: string
  vendorName: string
  received: string
  rate: string
  excessQty: string
  isExcess: boolean
  gradeA: string
  gradeB: string
  reject: string
  graded: boolean
  /** Graded-good yield (A + B) once graded, else the received qty. */
  remaining: string
  indents: StockLotIndent[]
}

export interface StockLotsResponse {
  itemId: string
  onHand: { A?: string; B?: string; U?: string; total: string }
  lots: StockLot[]
}

/* ------------------------------------------------------------------ */
/* Crate & asset dashboard (M8 / CRT)                                 */
/* ------------------------------------------------------------------ */

export type CrateAssetType = 'crate' | 'insulated_box'

export interface CrateVendorBalance {
  vendorId: string
  name: string
  crates: string
  ageDays: number
}

export interface CrateStoreBalance {
  storeId: string
  storeName: string
  channel: string
  assetType: CrateAssetType
  outstanding: string
  returned: string
  adjusted: string
  ageDays: number
}

/** One crate/box movement from the ledger (FR-CRT-03/05): who, when, why. */
export interface CrateMovement {
  ts: string
  side: 'store' | 'vendor'
  party: string
  assetType: string
  count: number
  /** 'out' = issued to the party; 'back' = returned to us. */
  direction: 'out' | 'back'
  /** The ledger ref_type verbatim (store_return, dispatch, opening, ...). */
  reason: string
  by: string
}

export interface CrateMovementsResponse {
  movements: CrateMovement[]
}

export interface CrateBalances {
  vendorSide: CrateVendorBalance[]
  storeSide: CrateStoreBalance[]
}

/* ------------------------------------------------------------------ */
/* Tenant settings (M17 / TEN)                                        */
/* ------------------------------------------------------------------ */

/**
 * GET/PUT /tenant/branding — white-label identity used by the admin shell,
 * mobile theming, printed labels, and (imminent) the GST invoice PDF. Field
 * names mirror the backend JSON exactly (snake_case).
 */
export interface TenantBranding {
  business_name: string
  logo_asset_id?: string
  primary_color?: string
  legal_name?: string
  gstin?: string
  pan?: string
  address_line1?: string
  address_line2?: string
  city?: string
  state?: string
  state_code?: string
  pincode?: string
  phone?: string
  email?: string
  invoice_header?: string
  invoice_footer?: string
  invoice_terms?: string
  bank_name?: string
  bank_account_no?: string
  bank_ifsc?: string
  bank_branch?: string
  label_footer?: string
}

/**
 * GET/PUT /tenant/config — operational knobs. Each field has a real backend
 * consumer (purchase gross-up, wastage learning, RTV window, invoice series).
 */
export interface TenantConfig {
  wastage_window_days?: number
  default_buffer_pct?: string
  day_close_time?: string
  invoice_series?: string
  /** additive (default) or yield gross-up formula. */
  purchase_formula?: 'additive' | 'yield'
  enabled_channels?: string[]
  rtv_window_days?: number
}

export interface TenantUsage {
  users: number
  documentsToday: number
  storageFiles: number
  storageBytes: number
}

export interface GradingRecord {
  id: string
  itemId: string
  nameEn: string
  nameHi: string
  inspected: string
  gradeA: string
  gradeB: string
  reject: string
  yieldPct: string | null
  learnedPct: string | null
  hasVideo: boolean
  videoMediaId: string | null
  grader: string | null
  status: 'active' | 'corrected'
  gradedAt: string
}

export interface GradingsResponse {
  date: string
  gradings: GradingRecord[]
}

export interface PackingEvidenceRecord {
  id: string
  nameEn: string
  nameHi: string
  wastageQty: string
  shortageQty: string
  /** Wastage reason (FR-PCK-05). */
  reasonCode: string
  /** Distinct shortage reason; always present from the API. */
  shortageReasonCode?: string
  mediaId: string | null
  mediaKind: string | null
  packer: string | null
  ts: string
}

export interface PackingEvidenceResponse {
  records: PackingEvidenceRecord[]
}

/** One row of GET /days/{date}/fulfilment (developer request #12). */
export interface FulfilmentRow {
  channel: string
  storeCode: string
  itemId: string
  nameEn: string
  /** The item's own unit — quantities are decimal STRINGS on the wire. */
  uom: string
  ordered: string
  /** Dispatched minus what came back not-sent or rejected at the gate. */
  delivered: string
  shortfall: string
  fillPct: string
}

/** GET /days/{date}/fulfilment — the day-close verdict plus its evidence. */
export interface FulfilmentReport {
  date: string
  rows: FulfilmentRow[]
  /**
   * 'complete' only when nothing is short AND nothing is still unmapped.
   * 'nothing_ordered' is a day with no demand at all — distinct from complete,
   * so a wrong date cannot read as a day that went well.
   */
  status: 'complete' | 'incomplete' | 'nothing_ordered'
  shortRows: number
  totalRows: number
  shortByChannel: Record<string, number>
  openQuarantine: number
  dayClosed: boolean
}

/** One receipt where the goods-in count disagreed with what was recorded (#6). */
export interface GateMismatchRow {
  stockInId: string
  fulfilmentDate: string
  nameEn: string
  vendorName: string
  /** What the buyer claimed, before the gate corrected it. Decimal STRING. */
  recordedQty: string
  /** What was physically counted — this is what entered stock. */
  verifiedQty: string
  /** counted − recorded; negative means less arrived than was claimed. */
  difference: string
  buyerName: string | null
  gatedByName: string | null
  gatedAt: string
  note: string
  hasProof: boolean
  status: string
}

/** GET /stock-ins/gate-mismatches — Admin only. */
export interface GateMismatchReport {
  rows: GateMismatchRow[]
  shortRows: number
  overRows: number
}

/**
 * One receipt from GET /stock-ins?date= (improvement #9).
 *
 * `gated` is false while it is still waiting for the goods-in check;
 * `recordedByMe` is true for the person who keyed it, who may NOT also verify
 * it — the server refuses with 403, so the action is hidden from them.
 */
export interface StockInRow {
  id: string
  itemId: string
  nameEn: string
  nameHi: string
  vendorName: string
  qty: string
  rate: string
  status: string
  graded: boolean
  excessQty: string
  gated: boolean
  recordedByMe: boolean
}

/**
 * A grade change made AFTER grading — Grade A that sat two days and became
 * Grade B, or went to waste.
 *
 * Not a grading correction (same batch, same day, same total) and not a stock
 * adjustment (a count that was always wrong). Keeping the three apart is what
 * lets a report tell a typo from produce going over.
 */
export interface Regrade {
  id: string
  itemId: string
  nameEn: string
  fromGrade: string
  toGrade: string
  qty: string
  reason: string
  by: string
  at: string
}
