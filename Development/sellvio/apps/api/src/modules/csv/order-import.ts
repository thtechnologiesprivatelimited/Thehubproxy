/**
 * Import orders from a marketplace's own export.
 *
 * Every Indian marketplace lets a seller download their orders, and most of
 * them will never give a small platform API access. This turns that export
 * into real orders, so Myntra, Ajio, Nykaa, Snapdeal and Meesho work today
 * with nobody's permission.
 *
 * Columns are matched by header name, never by position — the same rule the
 * settlement parser follows, and for the same reason: marketplaces reorder
 * columns between report versions and positional parsing silently mis-assigns
 * data when they do.
 *
 * Exports are line-item rows, so several rows make one order. Grouping by
 * order id is what turns a spreadsheet back into orders.
 */

export type ParsedOrderLine = {
  sku: string;
  name: string;
  quantity: number;
  unitPrice: number;
};

export type ParsedOrder = {
  channelOrderId: string;
  orderedAt: Date | null;
  status: string | null;
  customerName: string | null;
  customerPhone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  isCod: boolean;
  lines: ParsedOrderLine[];
  total: number;
};

export type OrderParseResult = {
  orders: ParsedOrder[];
  rowsRead: number;
  skipped: number;
  warnings: string[];
};

const ORDER_ID = [
  "sub order no", "suborderid", "sub_order_no", "sub order id",
  "order id", "order-id", "order_id", "orderid", "order no", "order number",
  "order item id", "item id",
];
const DATE = ["order date", "ordered on", "order_date", "purchase date", "created at", "invoice date", "date"];
const SKU = ["sku", "seller sku", "sku id", "sku code", "vendor sku", "seller_sku", "style id"];
const NAME = ["product name", "item name", "product title", "title", "item", "product"];
const QTY = ["quantity", "qty", "units", "item quantity", "no of items"];
const PRICE = ["selling price", "item price", "unit price", "price", "final amount", "invoice amount", "amount", "total"];
const CUSTOMER = ["customer name", "buyer name", "customer", "name"];
const PHONE = ["phone", "mobile", "customer phone", "contact", "mobile number"];
const ADDRESS = ["shipping address", "address", "address line 1", "delivery address"];
const CITY = ["city", "customer city", "shipping city"];
const STATE = ["state", "customer state", "shipping state"];
const PIN = ["pincode", "pin code", "postal code", "zip", "customer pincode"];
const STATUS = ["order status", "status", "current status", "shipment status"];
const PAYMENT = ["payment mode", "payment method", "payment type", "payment"];

function splitLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur); cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((v) => v.trim());
}

/** Key priority, not header order — the first alias that exists wins. */
function findHeader(headers: string[], keys: string[]): string | null {
  for (const k of keys) if (headers.includes(k)) return k;
  return null;
}

function num(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[₹$]|rs\.?/gi, "").replace(/,/g, "").trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function parseDate(raw: string | undefined): Date | null {
  if (!raw?.trim()) return null;
  const s = raw.trim();
  // Indian exports are overwhelmingly day-first, which Date.parse reads as
  // month-first and silently turns 03/11 into 11 March.
  const dmy = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})/);
  if (dmy) {
    const [, d, m, y] = dmy;
    const year = Number(y!.length === 2 ? `20${y}` : y);
    // Built in UTC deliberately. new Date(y, m, d) is local midnight, which in
    // IST is the previous day once stored, so every imported order would drift
    // back a day — and order dates drive the profit report and the retention
    // window.
    const dt = new Date(Date.UTC(year, Number(m) - 1, Number(d)));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const dt = new Date(s);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function parseOrderCsv(raw: string): OrderParseResult {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new Error("File has no data rows");

  const headerLine = lines[0]!;
  const delimiter =
    headerLine.split("\t").length > headerLine.split(",").length ? "\t" : ",";
  const headers = splitLine(headerLine, delimiter).map((h) => h.toLowerCase());

  const kOrder = findHeader(headers, ORDER_ID);
  if (!kOrder) {
    throw new Error(
      `No order ID column found. Looked for: ${ORDER_ID.slice(0, 5).join(", ")}`
    );
  }
  const kSku = findHeader(headers, SKU);
  const kName = findHeader(headers, NAME);
  if (!kSku && !kName) {
    throw new Error("No SKU or product name column found");
  }

  const k = {
    date: findHeader(headers, DATE),
    qty: findHeader(headers, QTY),
    price: findHeader(headers, PRICE),
    customer: findHeader(headers, CUSTOMER),
    phone: findHeader(headers, PHONE),
    address: findHeader(headers, ADDRESS),
    city: findHeader(headers, CITY),
    state: findHeader(headers, STATE),
    pin: findHeader(headers, PIN),
    status: findHeader(headers, STATUS),
    payment: findHeader(headers, PAYMENT),
  };

  const byOrder = new Map<string, ParsedOrder>();
  let skipped = 0;

  for (const line of lines.slice(1)) {
    const cols = splitLine(line, delimiter);
    const row: Record<string, string> = {};
    headers.forEach((h, i) => (row[h] = cols[i] ?? ""));

    const orderId = row[kOrder]?.trim();
    if (!orderId) { skipped++; continue; }

    let entry = byOrder.get(orderId);
    if (!entry) {
      const payment = (k.payment ? row[k.payment] : "") || "";
      entry = {
        channelOrderId: orderId,
        orderedAt: k.date ? parseDate(row[k.date]) : null,
        status: k.status ? row[k.status]?.trim() || null : null,
        customerName: k.customer ? row[k.customer]?.trim() || null : null,
        customerPhone: k.phone ? row[k.phone]?.trim() || null : null,
        address: k.address ? row[k.address]?.trim() || null : null,
        city: k.city ? row[k.city]?.trim() || null : null,
        state: k.state ? row[k.state]?.trim() || null : null,
        pincode: k.pin ? row[k.pin]?.replace(/\D/g, "") || null : null,
        isCod: /cod|cash/i.test(payment),
        lines: [],
        total: 0,
      };
      byOrder.set(orderId, entry);
    }

    const sku = (kSku ? row[kSku]?.trim() : "") || "";
    const name = (kName ? row[kName]?.trim() : "") || sku || "Item";
    const quantity = Math.max(1, Math.round(k.qty ? num(row[k.qty]) : 1));
    const amount = k.price ? num(row[k.price]) : 0;

    // Exports differ on whether the price column is the line total or the unit
    // price. Treating a line total as a unit price would multiply revenue by
    // the quantity, so assume the total and derive the unit.
    const unitPrice = quantity > 0 ? amount / quantity : amount;

    entry.lines.push({ sku, name, quantity, unitPrice });
    entry.total += amount;
  }

  const orders = [...byOrder.values()].filter((o) => o.lines.length > 0);
  if (orders.length === 0) throw new Error("No orders could be read from this file");

  const warnings: string[] = [];
  if (!k.price) warnings.push("No price column found — orders imported with zero value");
  if (!k.date) warnings.push("No order date column found — today's date used");
  const noSku = orders.reduce((n, o) => n + o.lines.filter((l) => !l.sku).length, 0);
  if (noSku > 0) {
    warnings.push(
      `${noSku} line(s) have no SKU and will not link to a product, so they carry no cost or stock movement`
    );
  }

  return { orders, rowsRead: lines.length - 1, skipped, warnings };
}
