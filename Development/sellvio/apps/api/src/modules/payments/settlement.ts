/**
 * Marketplace settlement report parsing.
 *
 * Settlement reports arrive in two shapes and this has to handle both:
 *
 *   long  - one row per fee component, many rows per order. Amazon's settlement
 *           flat file works this way: order-id repeats, and an
 *           amount-description column names the fee.
 *   wide  - one row per order, one column per fee. Flipkart and Meesho are
 *           closer to this.
 *
 * Columns are matched by *header name*, never by position. Marketplaces
 * reorder and add columns between report versions, and positional parsing
 * silently mis-assigns money when they do.
 */

type Row = Record<string, string>;

export type LineKind =
  | "principal"
  | "commission"
  | "shipping"
  | "tax"
  | "tax_withheld"
  | "penalty"
  | "refund"
  | "other";

export type SettlementLine = {
  kind: LineKind;
  /** The marketplace's own wording, preserved so a dispute can quote it. */
  label: string;
  /** Negative = deduction from the seller, positive = credit. */
  amount: number;
  isExpected: boolean;
};

export type ParsedSettlementOrder = {
  channelOrderId: string;
  settlementRef: string | null;
  transactionId: string | null;
  lines: SettlementLine[];
  /** Net stated by the report itself, when it says. */
  netReported: number | null;
};

export type ParseResult = {
  format: "long" | "wide";
  orders: ParsedSettlementOrder[];
  rowsRead: number;
  skipped: number;
  warnings: string[];
};

const ORDER_ID_KEYS = [
  "order-id",
  "order id",
  "order_id",
  "orderid",
  "order-item-id",
  "order item id",
  "sub order id",
  "suborderid",
  "sub_order_no",
];

const SETTLEMENT_REF_KEYS = [
  "settlement-id",
  "settlement id",
  "settlement_id",
  "payment reference",
  "payment_ref",
  "utr",
  "neft reference",
];

const TRANSACTION_KEYS = ["transaction-id", "transaction id", "transaction_id"];

const AMOUNT_DESC_KEYS = [
  "amount-description",
  "amount description",
  "fee type",
  "fee-type",
  "amount-type",
  "amount type",
  "transaction-type",
  "transaction type",
];

const AMOUNT_KEYS = ["amount", "amount (inr)", "amount inr", "value"];

const NET_KEYS = [
  "settlement value",
  "settlement amount",
  "net amount",
  "net settlement",
  "total amount",
  "final settlement amount",
  "amount settled",
];

/** Fee buckets, checked in order — first match wins, so specific before broad. */
const CLASSIFIERS: Array<{ kind: LineKind; expected: boolean; match: string[] }> = [
  { kind: "tax_withheld", expected: true, match: ["tds", "tcs", "withhold"] },
  {
    kind: "principal",
    expected: true,
    match: [
      "principal",
      "item price",
      "item-price",
      "product price",
      "sale value",
      "sale amount",
      "gross",
      "order value",
      "invoice amount",
    ],
  },
  {
    kind: "commission",
    expected: true,
    match: ["commission", "referral", "marketplace fee", "collection fee", "closing fee"],
  },
  {
    kind: "shipping",
    expected: true,
    match: [
      "shipping",
      "delivery",
      "logistics",
      "weight handling",
      "courier",
      "fulfilment",
      "fulfillment",
      "pick and pack",
    ],
  },
  { kind: "refund", expected: true, match: ["refund", "reimbursement", "credit note"] },
  {
    kind: "penalty",
    expected: false,
    match: ["penalty", "fine", "chargeback", "sla breach", "recovery", "claim", "damage"],
  },
  { kind: "tax", expected: true, match: ["gst", "tax"] },
];

export function classifyFee(label: string): { kind: LineKind; isExpected: boolean } {
  const l = label.toLowerCase();
  for (const c of CLASSIFIERS) {
    if (c.match.some((m) => l.includes(m))) {
      return { kind: c.kind, isExpected: c.expected };
    }
  }
  // Anything we cannot name is exactly what the seller should be looking at.
  return { kind: "other", isExpected: false };
}

const DEDUCTION_KINDS = new Set<LineKind>([
  "commission",
  "shipping",
  "tax",
  "tax_withheld",
  "penalty",
]);

/** "1,234.50", "(120.00)", "Rs. 45", "-" → number */
export function parseAmount(raw: string | undefined): number | null {
  if (!raw) return null;
  let s = raw.trim();
  if (!s || s === "-" || s === "--") return null;
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[₹$]|rs\.?/gi, "").replace(/,/g, "").trim();
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -Math.abs(n) : n;
}

function splitLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((v) => v.trim());
}

function pick(row: Row, keys: string[]): string | null {
  for (const k of keys) {
    const v = row[k];
    if (v !== undefined && v !== "") return v;
  }
  return null;
}

/**
 * Match in *key* priority order, not header order. Amazon's report carries both
 * `transaction-type` ("Order") and `amount-description` ("Commission"); only the
 * latter names the fee, and it appears later in the file. Scanning headers
 * first would pick the useless one.
 */
function findHeader(headers: string[], keys: string[]): string | null {
  for (const k of keys) {
    if (headers.includes(k)) return k;
  }
  return null;
}

/**
 * Parse a settlement report into per-order fee breakdowns.
 * Throws only on an unusable file; bad individual rows are skipped and counted.
 */
export function parseSettlementCsv(raw: string): ParseResult {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) {
    throw new Error("File has no data rows");
  }

  // Amazon ships tab-separated; most others are comma-separated.
  const headerLine = lines[0]!;
  const delimiter = headerLine.split("\t").length > headerLine.split(",").length ? "\t" : ",";

  const headers = splitLine(headerLine, delimiter).map((h) => h.toLowerCase());
  const rows: Row[] = [];
  for (const line of lines.slice(1)) {
    const cols = splitLine(line, delimiter);
    const row: Row = {};
    headers.forEach((h, i) => {
      row[h] = cols[i] ?? "";
    });
    rows.push(row);
  }

  const orderKey = findHeader(headers, ORDER_ID_KEYS);
  if (!orderKey) {
    throw new Error(
      `No order ID column found. Looked for: ${ORDER_ID_KEYS.slice(0, 4).join(", ")}`
    );
  }

  const descKey = findHeader(headers, AMOUNT_DESC_KEYS);
  const amountKey = findHeader(headers, AMOUNT_KEYS);
  const isLong = Boolean(descKey && amountKey);

  const warnings: string[] = [];
  const byOrder = new Map<string, ParsedSettlementOrder>();
  let skipped = 0;

  const ensure = (id: string, row: Row): ParsedSettlementOrder => {
    let entry = byOrder.get(id);
    if (!entry) {
      entry = {
        channelOrderId: id,
        settlementRef: pick(row, SETTLEMENT_REF_KEYS),
        transactionId: pick(row, TRANSACTION_KEYS),
        lines: [],
        netReported: null,
      };
      byOrder.set(id, entry);
    }
    return entry;
  };

  for (const row of rows) {
    const orderId = row[orderKey]?.trim();
    if (!orderId) {
      skipped++;
      continue;
    }

    const entry = ensure(orderId, row);

    if (isLong) {
      const label = (row[descKey!] || "").trim();
      const amount = parseAmount(row[amountKey!]);
      if (!label || amount === null) {
        skipped++;
        continue;
      }
      const { kind, isExpected } = classifyFee(label);
      // Long-format reports carry their own signs; trust them.
      entry.lines.push({ kind, label, amount, isExpected });
    } else {
      // Wide: every column that is not an identifier is a candidate fee.
      for (const h of headers) {
        if (h === orderKey) continue;
        if (ORDER_ID_KEYS.includes(h)) continue;
        if (SETTLEMENT_REF_KEYS.includes(h)) continue;
        if (TRANSACTION_KEYS.includes(h)) continue;

        const amount = parseAmount(row[h]);
        if (amount === null || amount === 0) continue;

        if (NET_KEYS.includes(h)) {
          entry.netReported = amount;
          continue;
        }

        const { kind, isExpected } = classifyFee(h);
        // Wide reports usually state deductions as positive numbers in a
        // column whose name says "fee". Normalise so a deduction is negative
        // everywhere, without flipping a value that is already negative.
        const signed =
          DEDUCTION_KINDS.has(kind) && amount > 0 ? -amount : amount;
        entry.lines.push({ kind, label: h, amount: signed, isExpected });
      }
    }
  }

  const orders = [...byOrder.values()].filter((o) => o.lines.length > 0);
  if (orders.length === 0) {
    throw new Error("No fee lines could be read from this file");
  }

  const unnamed = orders.reduce(
    (n, o) => n + o.lines.filter((l) => l.kind === "other").length,
    0
  );
  if (unnamed > 0) {
    warnings.push(
      `${unnamed} fee line(s) could not be matched to a known fee type and are marked unexpected for review`
    );
  }

  return {
    format: isLong ? "long" : "wide",
    orders,
    rowsRead: rows.length,
    skipped,
    warnings,
  };
}
