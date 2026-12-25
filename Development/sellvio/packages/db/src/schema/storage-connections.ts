import {
  pgTable,
  text,
  boolean,
  timestamp,
  jsonb,
  unique,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";

/**
 * A seller's own cloud storage account.
 *
 * Kept separate from `channels` on purpose. A channel is a sales channel with
 * an adapter contract about orders and inventory; folding storage into it
 * would break that contract and pollute channel listing, sync and status
 * handling with something that has none of those concepts.
 *
 * Credentials are encrypted with the same AES-256-GCM helper as marketplace
 * credentials — a refresh token for someone's Drive deserves no less care than
 * one for their Amazon account.
 */
export const storageConnections = pgTable(
  "storage_connections",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** google_drive | onedrive */
    provider: text("provider").notNull(),
    credentials: jsonb("credentials"),
    accountEmail: text("account_email"),
    /** Where new clips go when the seller has connected more than one. */
    isDefault: boolean("is_default").notNull().default(false),
    /** connected | error | revoked */
    status: text("status").notNull().default("connected"),
    lastError: text("last_error"),
    connectedAt: timestamp("connected_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [unique("storage_connections_tenant_provider").on(table.tenantId, table.provider)]
);
