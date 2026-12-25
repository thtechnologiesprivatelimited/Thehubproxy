import crypto from "crypto";

const RAZORPAY_BASE = "https://api.razorpay.com/v1";

export class RazorpayAdapter {
  private keyId: string;
  private keySecret: string;

  constructor() {
    this.keyId = process.env.RAZORPAY_KEY_ID || "";
    this.keySecret = process.env.RAZORPAY_KEY_SECRET || "";
  }

  private get authHeader(): string {
    return "Basic " + Buffer.from(`${this.keyId}:${this.keySecret}`).toString("base64");
  }

  async createPlan(name: string, amount: number, period: "monthly" | "yearly" = "monthly"): Promise<any> {
    const res: Response = await fetch(`${RAZORPAY_BASE}/plans`, {
      method: "POST",
      headers: {
        Authorization: this.authHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        period: period === "monthly" ? "monthly" : "yearly",
        interval: 1,
        item: {
          name,
          amount: amount * 100, // Razorpay uses paise
          currency: "INR",
        },
      }),
    });

    if (!res.ok) throw new Error(`Razorpay plan creation failed: ${res.status}`);
    return res.json();
  }

  async createSubscription(planId: string, customerEmail: string, customerPhone?: string): Promise<any> {
    const res: Response = await fetch(`${RAZORPAY_BASE}/subscriptions`, {
      method: "POST",
      headers: {
        Authorization: this.authHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        plan_id: planId,
        total_count: 120, // Max billing cycles
        quantity: 1,
        customer_notify: 1,
        notes: {
          email: customerEmail,
          phone: customerPhone || "",
        },
      }),
    });

    if (!res.ok) throw new Error(`Razorpay subscription creation failed: ${res.status}`);
    return res.json();
  }

  async getSubscription(subscriptionId: string): Promise<any> {
    const res: Response = await fetch(`${RAZORPAY_BASE}/subscriptions/${subscriptionId}`, {
      headers: { Authorization: this.authHeader },
    });

    if (!res.ok) throw new Error(`Razorpay subscription fetch failed: ${res.status}`);
    return res.json();
  }

  async cancelSubscription(subscriptionId: string, cancelAtEnd: boolean = true): Promise<any> {
    const res: Response = await fetch(`${RAZORPAY_BASE}/subscriptions/${subscriptionId}/cancel`, {
      method: "POST",
      headers: {
        Authorization: this.authHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ cancel_at_cycle_end: cancelAtEnd ? 1 : 0 }),
    });

    if (!res.ok) throw new Error(`Razorpay subscription cancel failed: ${res.status}`);
    return res.json();
  }

  verifyWebhookSignature(body: string, signature: string, secret: string): boolean {
    const expectedSignature = crypto
      .createHmac("sha256", secret)
      .update(body)
      .digest("hex");
    return expectedSignature === signature;
  }
}

export const razorpayAdapter = new RazorpayAdapter();
