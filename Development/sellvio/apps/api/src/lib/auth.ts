import { config } from "dotenv";
config({ path: "../../.env" });
config();

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "@repo/db/schema";
import { eq } from "drizzle-orm";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL environment variable is not set");
}

// Notify admin when a new seller signs up
async function notifyAdminNewSignup(name: string, email: string) {
  const adminEmail = process.env.ADMIN_NOTIFICATION_EMAIL;
  const adminPhone = process.env.ADMIN_NOTIFICATION_PHONE;
  const timestamp = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

  // Log to console (always works)
  console.log(`🆕 NEW SIGNUP: ${name} (${email}) at ${timestamp}`);

  // Try WhatsApp notification
  if (adminPhone && process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_ACCESS_TOKEN) {
    try {
      const { whatsappAdapter } = await import("../integrations/whatsapp/adapter");
      await whatsappAdapter.sendText(
        adminPhone,
        `🆕 *New Sellvio Signup*\n\nName: ${name}\nEmail: ${email}\nTime: ${timestamp}\n\nGo to Admin Panel → Sellers → Activate`
      );
    } catch {}
  }

  // Try email notification
  if (adminEmail && process.env.RESEND_API_KEY) {
    try {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: process.env.FROM_EMAIL || "Sellvio <noreply@sellvio.com>",
          to: adminEmail,
          subject: `New Sellvio Signup: ${name}`,
          html: `<p><strong>${name}</strong> (${email}) just signed up on Sellvio at ${timestamp}.</p><p>Go to Admin Panel → Sellers → Activate their account.</p>`,
        }),
      });
    } catch {}
  }
}

const sql = neon(process.env.DATABASE_URL);
const db = drizzle(sql, { schema });

export const auth = betterAuth({
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.users,
      session: schema.sessions,
      account: schema.accounts,
      verification: schema.verifications,
    },
  }),
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: !!process.env.RESEND_API_KEY, // Auto-enabled when Resend is configured
  },
  trustedOrigins: [
    "http://localhost:3000",
    process.env.FRONTEND_URL || "",
    process.env.ALLOWED_ORIGINS || "",
  ].filter(Boolean),
  advanced: {
    crossSubDomainCookies: {
      enabled: !!process.env.COOKIE_DOMAIN, // Only enable cross-subdomain when explicitly configured
    },
    defaultCookieAttributes: {
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    },
  },
  user: {
    additionalFields: {
      tenantId: {
        type: "string",
        required: false,
      },
      phone: {
        type: "string",
        required: false,
      },
      role: {
        type: "string",
        required: false,
      },
      isActive: {
        type: "boolean",
        required: false,
      },
    },
  },
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          // Auto-create a tenant for new signups (free plan, 200 order limit)
          const slug = user.email
            .split("@")[0]!
            .toLowerCase()
            .replace(/[^a-z0-9]/g, "-")
            .replace(/-+/g, "-")
            .slice(0, 30)
            + "-" + Date.now().toString(36);

          // AUTO_APPROVE_SIGNUPS=false restores the manual admin-approval gate after beta.
          const autoApprove = process.env.AUTO_APPROVE_SIGNUPS !== "false";

          const [tenant] = await db
            .insert(schema.tenants)
            .values({
              name: user.name || "My Business",
              slug,
              email: user.email,
              plan: "free",
              monthlyOrderLimit: 1000,
              isActive: autoApprove,
              ...(autoApprove ? { approvedAt: new Date() } : {}),
            })
            .returning({ id: schema.tenants.id });

          if (tenant) {
            // Link user to the new tenant
            await db
              .update(schema.users)
              .set({ tenantId: tenant.id, role: "owner" })
              .where(eq(schema.users.id, user.id));

            // Notify admin about new signup
            notifyAdminNewSignup(user.name || "Unknown", user.email).catch((err) => {
              console.error("[Auth] Failed to notify admin of new signup:", err instanceof Error ? err.message : err);
            });
          }
        },
      },
    },
  },
});
