import {
  pgTable,
  text,
  timestamp,
  boolean,
  integer,
  pgEnum,
  jsonb,
  index,
  unique,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";

export const channelTypeEnum = pgEnum("channel_type", [
  "shopify",
  "amazon",
  "flipkart",
  "meesho",
  "ondc",
  "myntra",
  "ajio",
  "nykaa",
  "woocommerce",
  "shiprocket",
  "custom",
]);

export const channelStatusEnum = pgEnum("channel_status", [
  "connected",
  "disconnected",
  "error",
  "syncing",
]);

export const channels = pgTable("channels", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  type: channelTypeEnum("type").notNull(),
  name: text("name").notNull(),
  /**
   * The marketplace's own identifier for this seller account.
   *
   * A seller may run several accounts on one marketplace — separate brands,
   * categories or entities — and without a discriminator the second one
   * silently overwrote the first, taking its orders offline with no error.
   * Amazon supplies selling_partner_id; other channels fall back to whatever
   * identifies the account there.
   */
  externalAccountId: text("external_account_id"),
  /**
   * Opaque token that forms this channel's webhook URL.
   *
   * A push-based marketplace has to say which seller an order belongs to, and
   * the body cannot be trusted for that — anyone can post a body. The token is
   * in the URL, so the sender proves which channel it holds before anything is
   * read.
   */
  webhookToken: text("webhook_token").unique(),
  /**
   * How this channel's orders are accepted.
   *
   *   auto       confirm on arrival (default, and how every channel behaved)
   *   inventory  confirm only when the stock exists, otherwise hold
   *   manual     always hold for the seller to accept
   */
  acceptMode: text("accept_mode"),
  /**
   * Hours from order to dispatch for this channel, set by the seller.
   *
   * Sellvio cannot know a seller's real SLA — it varies by fulfilment type,
   * category and seller tier — so this is their figure, not a marketplace
   * rule we invented. Null falls back to a conservative default.
   */
  slaHours: integer("sla_hours"),
  status: channelStatusEnum("status").notNull().default("disconnected"),
  isActive: boolean("is_active").notNull().default(true),
  storeUrl: text("store_url"), // e.g., "mystore.myshopify.com" — used for webhook tenant isolation
  credentials: jsonb("credentials").$type<Record<string, string>>().default({}),
  settings: jsonb("settings").$type<Record<string, unknown>>().default({}),
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}, (table) => [
  unique("channels_tenant_type_store_unique").on(table.tenantId, table.type, table.storeUrl),
  unique("channels_tenant_type_account_unique").on(
    table.tenantId,
    table.type,
    table.externalAccountId
  ),
  index("channels_tenant_type_idx").on(table.tenantId, table.type),
]);
