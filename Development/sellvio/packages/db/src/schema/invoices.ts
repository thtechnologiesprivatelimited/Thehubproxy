import {
  pgTable,
  text,
  timestamp,
  numeric,
  jsonb,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { orders } from "./orders";

export const invoices = pgTable("invoices", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  orderId: text("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  invoiceNumber: text("invoice_number").notNull(),
  /**
   * supplier_to_reseller | reseller_to_customer
   *
   * A marketplace sale is two transactions: the seller invoices the
   * marketplace, and the marketplace invoices the buyer. One invoice per order
   * only ever described half of it.
   */
  invoiceType: text("invoice_type"),
  invoiceDate: timestamp("invoice_date", { withTimezone: true }).notNull(),
  // Amounts
  subtotal: numeric("subtotal", { precision: 12, scale: 2 }).notNull(),
  cgst: numeric("cgst", { precision: 12, scale: 2 }).default("0"),
  sgst: numeric("sgst", { precision: 12, scale: 2 }).default("0"),
  igst: numeric("igst", { precision: 12, scale: 2 }).default("0"),
  totalGst: numeric("total_gst", { precision: 12, scale: 2 }).default("0"),
  totalAmount: numeric("total_amount", { precision: 12, scale: 2 }).notNull(),
  // GST details
  sellerGstin: text("seller_gstin"),
  buyerGstin: text("buyer_gstin"),
  placeOfSupply: text("place_of_supply"),
  // Line items snapshot
  items: jsonb("items")
    .$type<
      Array<{
        name: string;
        sku: string;
        quantity: number;
        unitPrice: number;
        hsnCode: string;
        gstRate: number;
        totalPrice: number;
      }>
    >()
    .default([]),
  pdfUrl: text("pdf_url"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
