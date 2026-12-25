const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const FROM_EMAIL = process.env.FROM_EMAIL || "Sellvio <noreply@sellvio.com>";

async function sendEmail(to: string, subject: string, html: string): Promise<boolean> {
  if (!RESEND_API_KEY) {
    console.warn("RESEND_API_KEY not set — email not sent:", subject, "→", to);
    return false;
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from: FROM_EMAIL, to, subject, html }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function sendTeamInviteEmail(
  email: string,
  inviterName: string,
  businessName: string,
  role: string,
  inviteToken: string
) {
  const registerUrl = `${process.env.FRONTEND_URL || "http://localhost:3000"}/register?invite=${inviteToken}`;

  return sendEmail(email, `You're invited to join ${businessName} on Sellvio`, `
    <div style="font-family:Inter,sans-serif;max-width:480px;margin:0 auto;padding:32px">
      <div style="text-align:center;margin-bottom:24px">
        <div style="display:inline-block;width:40px;height:40px;background:#4f46e5;border-radius:8px;line-height:40px;color:#fff;font-weight:800;font-size:18px">S</div>
      </div>
      <h2 style="font-size:18px;font-weight:600;color:#111827;margin:0 0 8px">You're invited!</h2>
      <p style="font-size:14px;color:#6b7280;margin:0 0 24px">
        <strong>${inviterName}</strong> has invited you to join <strong>${businessName}</strong> on Sellvio as <strong>${role}</strong>.
      </p>
      <a href="${registerUrl}" style="display:inline-block;background:#4f46e5;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-size:14px;font-weight:600">
        Accept Invite
      </a>
      <p style="font-size:12px;color:#9ca3af;margin-top:24px">This invite expires in 7 days.</p>
    </div>
  `);
}

export async function sendOrderConfirmationEmail(
  email: string,
  orderNumber: string,
  totalAmount: string,
  customerName: string
) {
  return sendEmail(email, `Order #${orderNumber} Confirmed — Sellvio`, `
    <div style="font-family:Inter,sans-serif;max-width:480px;margin:0 auto;padding:32px">
      <div style="text-align:center;margin-bottom:24px">
        <div style="display:inline-block;width:40px;height:40px;background:#4f46e5;border-radius:8px;line-height:40px;color:#fff;font-weight:800;font-size:18px">S</div>
      </div>
      <h2 style="font-size:18px;font-weight:600;color:#111827;margin:0 0 8px">Order Confirmed!</h2>
      <p style="font-size:14px;color:#6b7280;margin:0 0 16px">Hi ${customerName}, your order has been confirmed.</p>
      <div style="background:#f9fafb;border:1px solid #f0f0f0;border-radius:8px;padding:16px;margin-bottom:24px">
        <p style="font-size:13px;color:#6b7280;margin:0">Order Number</p>
        <p style="font-size:18px;font-weight:700;color:#111827;margin:4px 0 0">#${orderNumber}</p>
        <p style="font-size:13px;color:#6b7280;margin:12px 0 0">Total</p>
        <p style="font-size:18px;font-weight:700;color:#111827;margin:4px 0 0">₹${totalAmount}</p>
      </div>
      <p style="font-size:12px;color:#9ca3af">You'll receive tracking info once shipped.</p>
    </div>
  `);
}

export async function sendShippingEmail(
  email: string,
  orderNumber: string,
  courier: string,
  trackingNumber: string,
  customerName: string
) {
  return sendEmail(email, `Order #${orderNumber} Shipped! — Sellvio`, `
    <div style="font-family:Inter,sans-serif;max-width:480px;margin:0 auto;padding:32px">
      <div style="text-align:center;margin-bottom:24px">
        <div style="display:inline-block;width:40px;height:40px;background:#4f46e5;border-radius:8px;line-height:40px;color:#fff;font-weight:800;font-size:18px">S</div>
      </div>
      <h2 style="font-size:18px;font-weight:600;color:#111827;margin:0 0 8px">Your order is on the way!</h2>
      <p style="font-size:14px;color:#6b7280;margin:0 0 16px">Hi ${customerName}, your order #${orderNumber} has been shipped.</p>
      <div style="background:#f9fafb;border:1px solid #f0f0f0;border-radius:8px;padding:16px">
        <p style="font-size:13px;color:#6b7280;margin:0">Courier: <strong>${courier}</strong></p>
        <p style="font-size:13px;color:#6b7280;margin:8px 0 0">Tracking: <strong>${trackingNumber}</strong></p>
      </div>
    </div>
  `);
}

export async function sendLowStockAlert(email: string, productName: string, sku: string, currentStock: number) {
  return sendEmail(email, `Low Stock Alert: ${productName} — Sellvio`, `
    <div style="font-family:Inter,sans-serif;max-width:480px;margin:0 auto;padding:32px">
      <h2 style="font-size:18px;font-weight:600;color:#111827;margin:0 0 8px">⚠️ Low Stock Alert</h2>
      <p style="font-size:14px;color:#6b7280;margin:0 0 16px">
        <strong>${productName}</strong> (SKU: ${sku}) has only <strong>${currentStock} units</strong> remaining.
      </p>
      <a href="${process.env.FRONTEND_URL || "http://localhost:3000"}/inventory" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 20px;border-radius:8px;text-decoration:none;font-size:13px;font-weight:600">
        View Inventory
      </a>
    </div>
  `);
}
