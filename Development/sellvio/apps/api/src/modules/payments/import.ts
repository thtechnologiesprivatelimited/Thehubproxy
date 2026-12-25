import { and, eq } from "drizzle-orm";
import { payments, paymentLineItems } from "@repo/db/schema";
import type { Database } from "@repo/db";
import { parseSettlementCsv, type ParsedSettlementOrder } from "./settlement";

export type ImportResult = {
  format: "long" | "wide";
  rowsRead: number;
  ordersInFile: number;
  created: number;
  updated: number;
  /** In the file but not in Sellvio — usually orders never synced. */
  unmatched: number;
  unmatchedSamples: string[];
  flagged: number;
  totalUnexplained: number;
  /** Flagged orders broken down by why, e.g. { unauthorized_deduction: 3 }. */
  byType: Record<string, number>;
  warnings: string[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const sumWhere = (
  o: ParsedSettlementOrder,
  fn: (l: ParsedSettlementOrder["lines"][number]) => boolean
) => round2(o.lines.filter(fn).reduce((t, l) => t + l.amount, 0));

/**
 * Import a marketplace settlement report.
 *
 * Reconciliation is only as good as what it can explain. For every order we
 * total the fees the marketplace charged, split into those we recognise and
 * those we do not, and flag the order when either the unrecognised total is
 * non-zero or the arithmetic simply does not add up. A large deduction that is
 * fully explained by commission is not a discrepancy; a small one nobody can
 * name is.
 *
 * Re-importing the same report is safe: payment rows are matched on order and
 * their settlement-sourced line items are replaced, not appended.
 */
export async function importSettlement(
  db: Database,
  tenantId: string,
  channel: string,
  csvData: string
): Promise<ImportResult> {
  const parsed = parseSettlementCsv(csvData);

  const result: ImportResult = {
    format: parsed.format,
    rowsRead: parsed.rowsRead,
    ordersInFile: parsed.orders.length,
    created: 0,
    updated: 0,
    unmatched: 0,
    unmatchedSamples: [],
    flagged: 0,
    totalUnexplained: 0,
    byType: {},
    warnings: [...parsed.warnings],
  };

  for (const entry of parsed.orders) {
    const order = await db.query.orders.findFirst({
      where: (o, { eq: e, and: a }) =>
        a(
          e(o.tenantId, tenantId),
          e(o.channel, channel),
          e(o.channelOrderId, entry.channelOrderId)
        ),
      columns: { id: true, totalAmount: true },
    });

    if (!order) {
      result.unmatched++;
      if (result.unmatchedSamples.length < 10) {
        result.unmatchedSamples.push(entry.channelOrderId);
      }
      continue;
    }

    const gross = sumWhere(entry, (l) => l.amount > 0);
    const unexplained = sumWhere(entry, (l) => !l.isExpected);
    const netComputed = sumWhere(entry, () => true);
    const received = entry.netReported ?? netComputed;

    const commission = Math.abs(sumWhere(entry, (l) => l.kind === "commission"));
    const shipping = Math.abs(sumWhere(entry, (l) => l.kind === "shipping"));
    const tds = Math.abs(sumWhere(entry, (l) => l.kind === "tax_withheld"));

    const expected = Number(order.totalAmount);
    // Does the report's own net match the sum of its own lines?
    const arithmeticOff = Math.abs(round2(netComputed - received)) > 0.01;
    const isDiscrepancy = unexplained !== 0 || arithmeticOff;

    if (isDiscrepancy) {
      result.flagged++;
      result.totalUnexplained = round2(result.totalUnexplained + unexplained);
    }

    const values = {
      channel,
      expectedAmount: String(expected),
      receivedAmount: String(received),
      discrepancy: String(round2(expected - received)),
      commissionCharged: commission ? String(commission) : null,
      commissionRate: gross > 0 ? String(round2((commission / gross) * 100)) : null,
      tdsDeducted: tds ? String(tds) : null,
      shippingDeducted: shipping ? String(shipping) : null,
      netPayable: String(received),
      transactionId: entry.transactionId,
      settlementRef: entry.settlementRef,
      status: (isDiscrepancy ? "discrepancy" : "matched") as
        | "discrepancy"
        | "matched",
    };

    const existing = await db.query.payments.findFirst({
      where: (p, { eq: e, and: a }) =>
        a(e(p.tenantId, tenantId), e(p.orderId, order.id)),
      columns: { id: true },
    });

    let paymentId: string;
    if (existing) {
      await db.update(payments).set(values).where(eq(payments.id, existing.id));
      paymentId = existing.id;
      result.updated++;
    } else {
      const [row] = await db
        .insert(payments)
        .values({ tenantId, orderId: order.id, ...values })
        .returning({ id: payments.id });
      paymentId = row!.id;
      result.created++;
    }

    // Replace rather than append, so a corrected re-import does not double up.
    await db
      .delete(paymentLineItems)
      .where(
        and(
          eq(paymentLineItems.paymentId, paymentId),
          eq(paymentLineItems.source, "settlement_csv")
        )
      );

    for (const line of entry.lines) {
      await db.insert(paymentLineItems).values({
        tenantId,
        paymentId,
        orderId: order.id,
        kind: line.kind,
        label: line.label,
        amount: String(round2(line.amount)),
        isExpected: line.isExpected,
        source: "settlement_csv",
        settlementRef: entry.settlementRef,
      });
    }

    // Classify now that the breakdown exists — the classifier reads the line
    // items, so this has to run after they are written, not alongside.
    if (isDiscrepancy) {
      const { classifyAndSave } = await import("./classify");
      const type = await classifyAndSave(db, tenantId, paymentId);
      if (type) result.byType[type] = (result.byType[type] ?? 0) + 1;
    }
  }

  if (result.unmatched > 0) {
    result.warnings.push(
      `${result.unmatched} order(s) in the file are not in Sellvio. Sync the channel first, then re-import.`
    );
  }

  return result;
}
