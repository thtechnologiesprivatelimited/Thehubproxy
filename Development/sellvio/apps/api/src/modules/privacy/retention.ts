import { sql } from "drizzle-orm";
import { getDb } from "../../lib/db";

/**
 * Buyer PII retention.
 *
 * Amazon's Data Protection Policy requires that buyer personal information
 * sourced from the marketplace is not retained beyond 30 days after the order
 * is delivered, except where a longer period is legally required for tax or
 * accounting. Flipkart and Meesho carry comparable terms.
 *
 * This redacts the identifying fields in place rather than deleting rows, so
 * order history, revenue figures, SKU-level analytics and the seller's own
 * reporting all survive. What goes: buyer name, phone, email and street
 * address. What stays: order number, totals, line items, dates, and city /
 * state / pincode, which are area-level and drive the delivery-risk features
 * without identifying a person.
 *
 * Own-store channels (Shopify, WooCommerce) are excluded by default. There the
 * seller is the data controller and the buyer relationship is theirs to keep;
 * deleting it would be us making that call for them.
 *
 * Disabled unless PII_RETENTION_ENABLED is set. Run with dryRun first.
 */

const REDACTED = "[redacted]";

const DEFAULT_CHANNELS = ["amazon", "flipkart", "meesho"];

/**
 * How long buyer PII is kept after a return, NDR or dispute closes.
 * Defaults to the same window as delivery: the clock simply restarts.
 */
export function reverseGraceDays(): number {
  const days = Number(process.env.REVERSE_PII_GRACE_DAYS);
  if (Number.isFinite(days) && days > 0) return Math.floor(days);
  const base = Number(process.env.PII_RETENTION_DAYS);
  return Number.isFinite(base) && base > 0 ? Math.floor(base) : 30;
}

export type RetentionConfig = {
  enabled: boolean;
  retentionDays: number;
  channels: string[];
};

export function retentionConfig(): RetentionConfig {
  const days = Number(process.env.PII_RETENTION_DAYS);
  const channels = (process.env.PII_RETENTION_CHANNELS || "")
    .split(",")
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);

  return {
    enabled: process.env.PII_RETENTION_ENABLED === "true",
    retentionDays: Number.isFinite(days) && days > 0 ? Math.floor(days) : 30,
    channels: channels.length > 0 ? channels : DEFAULT_CHANNELS,
  };
}

export type RetentionResult = {
  dryRun: boolean;
  retentionDays: number;
  channels: string[];
  cutoff: string;
  /** Orders past the window that still hold buyer PII. */
  eligible: number;
  /** Orders actually redacted (0 when dryRun). */
  ordersRedacted: number;
  /** COD fraud-check rows whose stored phone was cleared. */
  codPhonesCleared: number;
  /** Skipped because a GST invoice with a buyer GSTIN requires retention. */
  skippedForTax: number;
  /** Skipped: a return, NDR or dispute is open, or closed within the grace window. */
  skippedReverseShipment: number;
  /** Days of grace after a reverse shipment closes. */
  reverseGraceDays: number;
  sample: Array<{ orderNumber: string; channel: string; deliveredAt: string }>;
};

/**
 * Redact buyer PII on delivered orders past the retention window.
 *
 * @param opts.dryRun  Report what would be redacted, change nothing. Default true.
 */
/**
 * An unresolved reverse shipment, or one that closed recently.
 *
 * The record itself is never deleted: this pass only redacts buyer fields, so
 * the AWB, courier timeline, financials and packing video survive whatever
 * happens here and remain provable years later.
 *
 * What is finite is the buyer's name, phone and street address. Holding those
 * indefinitely on every order that ever came back is exactly what a
 * marketplace data protection audit looks for, and it is not needed to prove
 * what was shipped or where it went. So the clock restarts when the matter
 * closes rather than never starting: PII is kept while a return, NDR or
 * payment dispute is open, and for a grace period after it resolves.
 */
function openReverseMatter(graceCutoff: Date) {
  return sql`(
    EXISTS (
      SELECT 1 FROM returns r
      WHERE r.order_id = o.id
        AND (
          r.status NOT IN ('refund_completed', 'closed', 'rejected')
          OR r.updated_at > ${graceCutoff}
        )
    )
    OR EXISTS (
      SELECT 1 FROM ndr_records n
      WHERE n.order_id = o.id
        AND (n.resolved_at IS NULL OR n.resolved_at > ${graceCutoff})
    )
    OR EXISTS (
      SELECT 1 FROM payments p
      WHERE p.order_id = o.id AND p.status = 'discrepancy'
    )
    OR (
      -- Came back with nothing tracking its resolution; treat the last change
      -- to the order as the closing date.
      o.status IN ('returned', 'rto') AND o.updated_at > ${graceCutoff}
    )
  )`;
}

export async function runPiiRetention(
  opts: { dryRun?: boolean } = {}
): Promise<RetentionResult> {
  const dryRun = opts.dryRun !== false;
  const db = getDb();
  const { retentionDays, channels } = retentionConfig();

  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  // Measured from when the reverse shipment closed, not from delivery.
  const graceCutoff = new Date(
    Date.now() - reverseGraceDays() * 24 * 60 * 60 * 1000
  );
  const reverseShipment = openReverseMatter(graceCutoff);

  // An order is eligible when it is delivered, past the window, on a
  // marketplace channel, still holds at least one identifying field, and is not
  // attached to a GST invoice carrying a buyer GSTIN (a B2B sale, where tax law
  // requires the buyer's details to stay on the record).
  const eligibleWhere = sql`
    o.delivered_at IS NOT NULL
    AND o.delivered_at < ${cutoff}
    AND lower(o.channel) IN (${sql.join(
      channels.map((c) => sql`${c}`),
      sql`, `
    )})
    AND (
      o.customer_name <> ${REDACTED}
      OR o.customer_phone IS NOT NULL
      OR o.customer_email IS NOT NULL
      OR o.shipping_address IS NOT NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM invoices i
      WHERE i.order_id = o.id AND i.buyer_gstin IS NOT NULL
    )
    AND NOT (${reverseShipment})
  `;

  const counted = await db.execute(sql`
    SELECT count(*)::int AS n FROM orders o WHERE ${eligibleWhere}
  `);
  const eligible = Number((counted.rows?.[0] as { n?: number })?.n ?? 0);

  const skipped = await db.execute(sql`
    SELECT count(*)::int AS n
    FROM orders o
    WHERE o.delivered_at IS NOT NULL
      AND o.delivered_at < ${cutoff}
      AND lower(o.channel) IN (${sql.join(
        channels.map((c) => sql`${c}`),
        sql`, `
      )})
      AND EXISTS (
        SELECT 1 FROM invoices i
        WHERE i.order_id = o.id AND i.buyer_gstin IS NOT NULL
      )
  `);
  const skippedForTax = Number((skipped.rows?.[0] as { n?: number })?.n ?? 0);

  const reverse = await db.execute(sql`
    SELECT count(*)::int AS n
    FROM orders o
    WHERE o.delivered_at IS NOT NULL
      AND o.delivered_at < ${cutoff}
      AND lower(o.channel) IN (${sql.join(
        channels.map((c) => sql`${c}`),
        sql`, `
      )})
      AND (${reverseShipment})
  `);
  const skippedReverseShipment = Number(
    (reverse.rows?.[0] as { n?: number })?.n ?? 0
  );

  const preview = await db.execute(sql`
    SELECT o.order_number, o.channel, o.delivered_at
    FROM orders o
    WHERE ${eligibleWhere}
    ORDER BY o.delivered_at ASC
    LIMIT 5
  `);
  const sample = (preview.rows as Array<Record<string, unknown>>).map((r) => ({
    orderNumber: String(r.order_number ?? ""),
    channel: String(r.channel ?? ""),
    deliveredAt: String(r.delivered_at ?? ""),
  }));

  if (dryRun || eligible === 0) {
    return {
      dryRun: true,
      retentionDays,
      channels,
      cutoff: cutoff.toISOString(),
      eligible,
      ordersRedacted: 0,
      codPhonesCleared: 0,
      skippedForTax,
      skippedReverseShipment,
      reverseGraceDays: reverseGraceDays(),
      sample,
    };
  }

  // Clear the phone held alongside the COD risk score first. The computed
  // flags (repeat phone, previous RTO count) stay — they are the useful part
  // and carry no identifier.
  const cod = await db.execute(sql`
    UPDATE cod_fraud_checks c
    SET customer_phone = NULL
    WHERE c.customer_phone IS NOT NULL
      AND c.order_id IN (SELECT o.id FROM orders o WHERE ${eligibleWhere})
  `);
  const codPhonesCleared = cod.rowCount ?? 0;

  const redacted = await db.execute(sql`
    UPDATE orders o
    SET customer_name    = ${REDACTED},
        customer_phone   = NULL,
        customer_email   = NULL,
        shipping_address = NULL,
        updated_at       = now()
    WHERE ${eligibleWhere}
  `);
  const ordersRedacted = redacted.rowCount ?? 0;

  return {
    dryRun: false,
    retentionDays,
    channels,
    cutoff: cutoff.toISOString(),
    eligible,
    ordersRedacted,
    codPhonesCleared,
    skippedForTax,
    skippedReverseShipment,
    reverseGraceDays: reverseGraceDays(),
    sample,
  };
}
