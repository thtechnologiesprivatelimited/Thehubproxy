// Ping the Render.com API to prevent it from sleeping (free tier sleeps after 15 min)
// Set up a free cron service (cron-job.org) to hit this endpoint every 14 minutes:
// URL: https://sellvio-xi.vercel.app/api/keep-alive

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8787";

export async function GET() {
  try {
    const res = await fetch(`${API_URL}/health`, {
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json();
    return Response.json({ ok: true, api: data });
  } catch {
    return Response.json({ ok: false, error: "API unreachable" }, { status: 503 });
  }
}
