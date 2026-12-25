import { pgTable, text, timestamp, boolean, pgEnum } from "drizzle-orm/pg-core";
import { createId } from "../utils";

export const announcementTypeEnum = pgEnum("announcement_type", [
  "info",
  "warning",
  "maintenance",
  "feature",
]);

export const announcements = pgTable("announcements", {
  id: text("id").primaryKey().$defaultFn(createId),
  title: text("title").notNull(),
  message: text("message").notNull(),
  type: announcementTypeEnum("type").notNull().default("info"),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
});
