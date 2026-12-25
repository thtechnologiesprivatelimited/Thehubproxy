import { getDb } from "../../lib/db";
import { codFraudChecks } from "@repo/db/schema";
import {
  keysForOrder,
  lookupRiskSignals,
  tenantRtoBaseline,
  isPincodeRisky,
  normalizePhone,
  PINCODE_MIN_ORDERS,
} from "./risk-stats";

const HIGH_VALUE_THRESHOLD = 5000; // Rs.5,000

/**
 * Score a COD order at intake.
 *
 * Reads pre-aggregated counters rather than scanning the seller's order
 * history, so cost does not grow with the seller. Every signal is drawn from
 * *this seller's own* data — the marketplace cannot see it, which is the only
 * reason this is worth anything to them.
 *
 * Reasons are kept human: the seller has to be able to act on "3 previous RTOs
 * from this phone", not on a bare number.
 */
export async function runCodFraudCheck(orderId: string, tenantId: string) {
  const db = getDb();

  const order = await db.query.orders.findFirst({
    where: (o, { eq: e, and: a }) => a(e(o.id, orderId), e(o.tenantId, tenantId)),
  });

  if (!order || !order.isCod) return null;

  const phone = normalizePhone(order.customerPhone) || "";
  const keys = keysForOrder(order);
  const [signals, baseline] = await Promise.all([
    lookupRiskSignals(db, tenantId, keys),
    tenantRtoBaseline(db, tenantId),
  ]);

  // The current order is already counted, so discount it from "previous".
  const prior = (n: number) => Math.max(0, n - 1);

  const phoneStats = signals.phone;
  const addressStats = signals.address_hash;
  const pincodeStats = signals.pincode;
  const courierStats = signals.courier;

  const previousOrderCount = prior(phoneStats.orders);
  const previousCancelCount = phoneStats.cancelled;
  const previousRtoCount = phoneStats.rto;
  const previousDiscrepancies = phoneStats.discrepancies;
  const isRepeatPhone = previousOrderCount > 0;

  const isHighValue = parseFloat(order.totalAmount) >= HIGH_VALUE_THRESHOLD;
  const isNewCustomer = !isRepeatPhone;
  const isPincodeFlagged = isPincodeRisky(pincodeStats, baseline);

  let riskScore = 0;
  const riskReasons: string[] = [];

  if (isHighValue) {
    riskScore += 20;
    riskReasons.push("High value COD order");
  }
  if (isNewCustomer) {
    riskScore += 15;
    riskReasons.push("New customer");
  }
  if (isPincodeFlagged) {
    riskScore += 25;
    const rate = Math.round((pincodeStats.rto / pincodeStats.orders) * 100);
    riskReasons.push(
      `${rate}% of your ${pincodeStats.orders} orders to ${keys.pincode} came back (your average is ${Math.round(baseline.rate * 100)}%)`
    );
  }
  if (previousCancelCount > 2) {
    riskScore += 30;
    riskReasons.push(`${previousCancelCount} previous cancellations`);
  }
  if (previousRtoCount > 1) {
    riskScore += 35;
    riskReasons.push(`${previousRtoCount} previous RTOs`);
  }
  // Repeat address with returns, even from a different phone number.
  if (addressStats.rto > 1 && !phone) {
    riskScore += 20;
    riskReasons.push(`${addressStats.rto} previous returns to this address`);
  }
  // Discrepancy history — the signal step 3 started producing.
  if (previousDiscrepancies > 0) {
    riskScore += Math.min(25, previousDiscrepancies * 10);
    riskReasons.push(
      `${previousDiscrepancies} previous flagged order(s) from this customer`
    );
  }
  // Courier context: informational, never punishes the buyer for it.
  if (
    courierStats.orders >= PINCODE_MIN_ORDERS &&
    baseline.rate > 0 &&
    courierStats.rto / courierStats.orders > baseline.rate * 2
  ) {
    riskReasons.push(
      `${keys.courier} returns ${Math.round((courierStats.rto / courierStats.orders) * 100)}% of your orders`
    );
  }
  if (isRepeatPhone && previousCancelCount === 0 && previousRtoCount === 0) {
    riskScore = Math.max(0, riskScore - 20); // Good repeat customer = lower risk
    riskReasons.push("Repeat customer with a clean history");
  }

  riskScore = Math.min(100, riskScore);

  const riskLevel =
    riskScore >= 60 ? "high" : riskScore >= 30 ? "medium" : "low";

  const [check] = await db
    .insert(codFraudChecks)
    .values({
      tenantId,
      orderId,
      customerPhone: phone,
      riskLevel,
      isRepeatPhone,
      previousOrderCount,
      previousCancelCount,
      previousRtoCount,
      isHighValue,
      isNewCustomer,
      isPincodeFlagged,
      riskScore,
      riskReasons: riskReasons.join(", "),
      isApproved: riskLevel === "low" ? true : null, // Auto-approve low risk
    })
    .returning();

  return check;
}
