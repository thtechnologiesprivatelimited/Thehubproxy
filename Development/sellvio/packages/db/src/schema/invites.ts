import { pgTable, text, timestamp, pgEnum } from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { roleEnum } from "./users";

export const inviteStatusEnum = pgEnum("invite_status", [
  "pending",
  "accepted",
  "expired",
  "cancelled",
]);

export const teamInvites = pgTable("team_invites", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: roleEnum("role").notNull().default("staff"),
  status: inviteStatusEnum("status").notNull().default("pending"),
  invitedBy: text("invited_by").notNull(),
  token: text("token").notNull(), // unique invite token
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
