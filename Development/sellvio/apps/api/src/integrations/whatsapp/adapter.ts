const WHATSAPP_API = "https://graph.facebook.com/v18.0";

export class WhatsAppAdapter {
  private phoneNumberId: string;
  private accessToken: string;

  constructor() {
    this.phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
    this.accessToken = process.env.WHATSAPP_ACCESS_TOKEN || "";
  }

  private normalizePhone(to: string): string {
    let phone = to.replace(/\D/g, "");
    if (phone.length === 10) phone = "91" + phone;
    if (!phone.startsWith("91")) phone = "91" + phone;
    return phone;
  }

  /** Send free-form text message (requires 24-hour window) */
  async sendText(to: string, message: string): Promise<unknown> {
    const phone = this.normalizePhone(to);

    const res = await fetch(
      `${WHATSAPP_API}/${this.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: phone,
          type: "text",
          text: { body: message },
        }),
      },
    );

    if (!res.ok) {
      throw new Error(`WhatsApp text send failed: ${res.status}`);
    }
    return res.json();
  }

  async sendOrderConfirmation(
    phone: string,
    orderNumber: string,
    amount: string,
    itemCount: number,
    trackingUrl?: string,
  ): Promise<unknown> {
    const lines = [
      "\u2705 *Order Confirmed*",
      "",
      `Order: #${orderNumber}`,
      `Items: ${itemCount}`,
      `Total: \u20B9${amount}`,
      "",
      "Thank you for your order! We'll notify you when it ships.",
    ];
    if (trackingUrl) lines.push("", `Track your order anytime: ${trackingUrl}`);
    return this.sendText(phone, lines.join("\n"));
  }

  async sendShippingUpdate(
    phone: string,
    orderNumber: string,
    courier: string,
    trackingNumber: string,
    trackingUrl?: string,
  ): Promise<unknown> {
    const lines = [
      "\uD83D\uDCE6 *Order Shipped*",
      "",
      `Order: #${orderNumber}`,
      `Courier: ${courier}`,
      `Tracking: ${trackingNumber}`,
    ];
    if (trackingUrl) lines.push(`Track: ${trackingUrl}`);
    return this.sendText(phone, lines.join("\n"));
  }

  async sendDeliveryConfirmation(
    phone: string,
    orderNumber: string,
  ): Promise<unknown> {
    const message = [
      "\uD83C\uDF89 *Order Delivered*",
      "",
      `Order: #${orderNumber}`,
      "",
      "Your order has been delivered. Thank you for shopping with us!",
    ].join("\n");
    return this.sendText(phone, message);
  }

  async sendReturnUpdate(
    phone: string,
    orderNumber: string,
    status: string,
    refundAmount?: string,
  ): Promise<unknown> {
    const lines = [
      "\u21A9\uFE0F *Return Update*",
      "",
      `Order: #${orderNumber}`,
      `Status: ${status}`,
    ];
    if (refundAmount) lines.push(`Refund: \u20B9${refundAmount}`);
    return this.sendText(phone, lines.join("\n"));
  }

  async sendNdrNotification(
    phone: string,
    orderNumber: string,
    reason: string,
    trackingUrl?: string,
  ): Promise<unknown> {
    const lines = [
      "\u26A0\uFE0F *Delivery Failed*",
      "",
      `Order: #${orderNumber}`,
      `Reason: ${reason}`,
      "",
      "Please confirm your address and availability. We'll reattempt delivery.",
    ];
    if (trackingUrl) lines.push("", `Order status: ${trackingUrl}`);
    return this.sendText(phone, lines.join("\n"));
  }
}

export const whatsappAdapter = new WhatsAppAdapter();
