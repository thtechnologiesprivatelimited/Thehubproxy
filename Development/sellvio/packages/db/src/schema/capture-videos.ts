import {
  pgTable,
  text,
  integer,
  boolean,
  timestamp,
  index,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { orders } from "./orders";

/**
 * Metadata for a packing video. Never the video itself.
 *
 * The bytes live in the seller's own Drive or OneDrive; we keep the provider's
 * file ID and enough context to find, play and eventually delete it. Storing
 * the blob — even "temporarily, as a fallback" — is what turns a zero-cost
 * feature into a storage bill, so there is deliberately nowhere to put one.
 */
export const captureVideos = pgTable(
  "capture_videos",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),

    provider: text("provider").notNull(),
    providerFileId: text("provider_file_id"),
    /** SELLVIO/{date}/{order}_{marketplace}.webm */
    providerPath: text("provider_path").notNull(),
    marketplace: text("marketplace"),

    capturedAt: timestamp("captured_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    sizeBytes: integer("size_bytes"),
    durationMs: integer("duration_ms"),

    /** Flagged clips are evidence and are kept indefinitely. */
    isFlagged: boolean("is_flagged").notNull().default(false),
    /**
     * When the retention pass may remove this. Null means keep forever.
     * Flagging an order MUST clear this before the pass can reach it, or a
     * dispute raised on day 6 loses its evidence on day 7.
     */
    deleteAfter: timestamp("delete_after", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),

    /** pending | stored | failed | deleted */
    status: text("status").notNull().default("pending"),
  },
  (table) => [
    index("capture_videos_order_idx").on(table.tenantId, table.orderId),
    index("capture_videos_retention_idx").on(table.tenantId, table.deleteAfter),
  ]
);
