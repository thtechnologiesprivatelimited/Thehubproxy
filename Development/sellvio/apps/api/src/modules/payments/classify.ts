import { and, eq, inArray } from "drizzle-orm";
import { payments, paymentLineItems, returns } from "@repo/db/schema";
import type { Database } from "@repo/db";
import { detectStatusConflicts } from "../orders/status-events";

export type DiscrepancyType =
  | "return_not_received"
  | "unauthorized_deduction"
  | "order_status_conflict"
  | "payment_amount_mismatch"
  | "unclassified";

export type Classification = {
  type: DiscrepancyType;
  reasons: string[];
};

/** A return counts as physically back once it reaches any of these. */
const RETURN_SETTLED = [
  "received",
  "inspected",
  "refund_initiated",
  "refund_completed",
  "closed",
] as const;

const RETURN_LABEL = /return|rto|rvp|reverse|refund/i;

const money = (n: number) => `Rs.${Math.abs(n).toFixed(2)}`;

/**
 * Work out *why* a payment came up short.
 *
 * Checks run most-specific first and the first match wins. An order can
 * satisfy several at once — a return that never arrived will usually also make
 * the arithmetic disagree — and reporting "amount mismatch" when the real
 * story is "you were charged for a return you never received" gives the seller
 * a number instead of an action.
 */
export async function classifyPayment(
  db: Database,
  tenantId: string,
  paymentId: string
): Promise<Classification | null> {
  const payment = await db.query.payments.findFirst({
    where: (p, { eq: e, and: a }) =>
      a(e(p.tenantId, tenantId), e(p.id, paymentId)),
  });
  if (!payment) return null;

  // A seller's own call outranks ours and survives re-classification.
  if (payment.classificationSource === "seller") return null;

  // Only shortfalls need explaining.
  if (payment.status !== "discrepancy") return null;

  const lines = await db
    .select()
    .from(paymentLineItems)
    .where(
      and(
        eq(paymentLineItems.tenantId, tenantId),
        eq(paymentLineItems.paymentId, paymentId)
      )
    );

  const order = await db.query.orders.findFirst({
    where: (o, { eq: e }) => e(o.id, payment.orderId),
    columns: { id: true, status: true, orderNumber: true },
  });

  const reasons: string[] = [];

  // --- A. Charged for a return that never physically came back -------------
  const returnCharges = lines.filter(
    (l) => Number(l.amount) < 0 && RETURN_LABEL.test(l.label)
  );
  const orderSaysReturned =
    order?.status === "returned" || order?.status === "rto";

  if (returnCharges.length > 0 || orderSaysReturned) {
    const settled = await db
      .select({ id: returns.id, status: returns.status })
      .from(returns)
      .where(
        and(
          eq(returns.tenantId, tenantId),
          eq(returns.orderId, payment.orderId),
          inArray(returns.status, RETURN_SETTLED as never)
        )
      )
      .limit(1);

    if (settled.length === 0) {
      const charged = returnCharges.reduce((t, l) => t + Number(l.amount), 0);
      if (returnCharges.length > 0) {
        reasons.push(
          `Charged ${money(charged)} for a return, but no return has been recorded as received.`
        );
        for (const l of returnCharges) {
          reasons.push(`  ${l.label}: ${money(Number(l.amount))}`);
        }
      } else {
        reasons.push(
          `Order is marked ${order?.status} but no return has been recorded as received.`
        );
      }
      return { type: "return_not_received", reasons };
    }
  }

  // --- B. Fees nobody can name ---------------------------------------------
  const unexpected = lines.filter(
    (l) => !l.isExpected && Number(l.amount) < 0
  );
  if (unexpected.length > 0) {
    const total = unexpected.reduce((t, l) => t + Number(l.amount), 0);
    reasons.push(
      `${money(total)} deducted across ${unexpected.length} charge(s) that do not match a known fee type.`
    );
    for (const l of unexpected) {
      reasons.push(`  ${l.label}: ${money(Number(l.amount))}`);
    }
    return { type: "unauthorized_deduction", reasons };
  }

  // --- C. Sources telling different stories --------------------------------
  const conflicts = await detectStatusConflicts(db, tenantId, payment.orderId);
  if (conflicts.length > 0) {
    for (const c of conflicts) reasons.push(c.detail);
    return { type: "order_status_conflict", reasons };
  }

  // --- D. The numbers simply do not agree ----------------------------------
  const received = Number(payment.receivedAmount ?? 0);
  const lineTotal = lines.reduce((t, l) => t + Number(l.amount), 0);
  if (lines.length > 0 && Math.abs(lineTotal - received) > 0.01) {
    reasons.push(
      `Settlement lines total ${money(lineTotal)} but ${money(received)} was received — a gap of ${money(lineTotal - received)}.`
    );
    return { type: "payment_amount_mismatch", reasons };
  }

  const expected = Number(payment.expectedAmount ?? 0);
  if (lines.length === 0 && Math.abs(expected - received) > 0.01) {
    reasons.push(
      `Expected ${money(expected)}, received ${money(received)}. Import the settlement report to see which fees explain the gap.`
    );
    return { type: "payment_amount_mismatch", reasons };
  }

  return { type: "unclassified", reasons: ["No specific cause identified."] };
}

/** Classify and persist. Returns the type written, or null if left alone. */
export async function classifyAndSave(
  db: Database,
  tenantId: string,
  paymentId: string
): Promise<DiscrepancyType | null> {
  const result = await classifyPayment(db, tenantId, paymentId);
  if (!result) return null;

  await db
    .update(payments)
    .set({
      discrepancyType: result.type,
      discrepancyReasons: result.reasons.join("\n"),
      classifiedAt: new Date(),
      classificationSource: "auto",
    })
    .where(and(eq(payments.tenantId, tenantId), eq(payments.id, paymentId)));

  // Feed the discrepancy back into risk scoring for this customer/pincode.
  const payment = await db.query.payments.findFirst({
    where: (p, { eq: e }) => e(p.id, paymentId),
    columns: { orderId: true },
  });
  if (payment) {
    const order = await db.query.orders.findFirst({
      where: (o, { eq: e }) => e(o.id, payment.orderId),
      columns: {
        customerPhone: true,
        shippingPincode: true,
        shippingAddress: true,
        courierName: true,
      },
    });
    if (order) {
      const { bumpRiskSignals } = await import("../cod/risk-stats");
      await bumpRiskSignals(db, tenantId, order, ["discrepancies"]);
    }
  }

  return result.type;
}

/** Re-run classification across every unresolved discrepancy for a tenant. */
export async function reclassifyAll(
  db: Database,
  tenantId: string
): Promise<Record<string, number>> {
  const rows = await db
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(eq(payments.tenantId, tenantId), eq(payments.status, "discrepancy"))
    );

  const counts: Record<string, number> = {};
  for (const row of rows) {
    const type = await classifyAndSave(db, tenantId, row.id);
    if (type) counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}
