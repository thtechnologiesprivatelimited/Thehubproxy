import type { Metadata } from "next";
import { CheckCircle2, Circle, Package, Truck, XCircle, ExternalLink } from "lucide-react";
import { getTrackingUrl } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Track your order — Sellvio",
  robots: { index: false },
};

type TrackData = {
  orderNumber: string;
  sellerName: string;
  status: string;
  customerFirstName: string | null;
  city: string | null;
  courierName: string | null;
  trackingNumber: string | null;
  items: Array<{ name: string; quantity: number }>;
  timeline: {
    orderedAt: string | null;
    confirmedAt: string | null;
    shippedAt: string | null;
    deliveredAt: string | null;
    cancelledAt: string | null;
  };
};

async function fetchTracking(orderId: string): Promise<TrackData | null> {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8787";
  try {
    const res = await fetch(`${apiUrl}/public/track/${orderId}`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as TrackData;
  } catch {
    return null;
  }
}

function fmt(date: string | null): string {
  if (!date) return "";
  return new Date(date).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default async function TrackOrderPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const data = await fetchTracking(id);

  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f7f7fb] px-4">
        <div className="w-full max-w-sm rounded-2xl border border-black/[0.05] bg-white p-8 text-center shadow-[0_4px_16px_rgba(79,70,229,0.06)]">
          <Package className="mx-auto h-8 w-8 text-[#9ca3af]" />
          <h1 className="mt-4 text-base font-semibold text-[#111827]">Order not found</h1>
          <p className="mt-2 text-sm text-[#6b7280]">
            This tracking link is invalid or the order no longer exists. Please
            check the link you received from the seller.
          </p>
        </div>
      </main>
    );
  }

  const t = data.timeline;
  const cancelled = !!t.cancelledAt || data.status === "cancelled";
  const steps = [
    { label: "Order placed", at: t.orderedAt },
    { label: "Confirmed", at: t.confirmedAt },
    { label: "Shipped", at: t.shippedAt },
    { label: "Delivered", at: t.deliveredAt },
  ];
  const lastDone = steps.reduce((acc, s, i) => (s.at ? i : acc), -1);

  return (
    <main className="min-h-screen bg-[#f7f7fb] px-4 py-10">
      <div className="mx-auto w-full max-w-md">
        {/* Header */}
        <div className="mb-6 text-center">
          <p className="text-[11px] font-semibold uppercase tracking-[0.15em] text-[#4f46e5]">
            {data.sellerName}
          </p>
          <h1 className="tabular-nums mt-1 text-lg font-bold text-[#111827]">
            Order #{data.orderNumber}
          </h1>
          {data.customerFirstName && (
            <p className="mt-1 text-sm text-[#6b7280]">
              Hi {data.customerFirstName}, here&rsquo;s where your order is
              {data.city ? ` on its way to ${data.city}` : ""}.
            </p>
          )}
        </div>

        {/* Status card */}
        <div className="rounded-2xl border border-black/[0.05] bg-white p-6 shadow-[0_1px_2px_rgba(15,15,40,0.04),0_4px_16px_rgba(79,70,229,0.06)]">
          {cancelled ? (
            <div className="flex items-center gap-3 rounded-xl bg-red-50 p-4">
              <XCircle className="h-5 w-5 shrink-0 text-red-500" />
              <div>
                <p className="text-sm font-semibold text-red-700">Order cancelled</p>
                {t.cancelledAt && (
                  <p className="text-xs text-red-600/70">{fmt(t.cancelledAt)}</p>
                )}
              </div>
            </div>
          ) : (
            <ol className="flex flex-col">
              {steps.map((step, i) => {
                const done = i <= lastDone;
                const current = i === lastDone;
                return (
                  <li key={step.label} className="relative flex gap-3 pb-6 last:pb-0">
                    {i < steps.length - 1 && (
                      <span
                        className={`absolute left-[9px] top-6 h-[calc(100%-24px)] w-0.5 ${
                          i < lastDone ? "bg-[#4f46e5]" : "bg-[#e5e7eb]"
                        }`}
                      />
                    )}
                    {done ? (
                      <CheckCircle2
                        className={`h-5 w-5 shrink-0 ${current ? "text-[#4f46e5]" : "text-[#4f46e5]/70"}`}
                      />
                    ) : (
                      <Circle className="h-5 w-5 shrink-0 text-[#d1d5db]" />
                    )}
                    <div className="min-w-0">
                      <p
                        className={`text-sm ${
                          done ? "font-semibold text-[#111827]" : "font-medium text-[#9ca3af]"
                        }`}
                      >
                        {step.label}
                      </p>
                      {step.at && (
                        <p className="tabular-nums text-xs text-[#6b7280]">{fmt(step.at)}</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}

          {/* Courier */}
          {!cancelled && data.trackingNumber && (
            <div className="mt-6 rounded-xl border border-black/[0.05] bg-[#fafafe] p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <Truck className="h-4 w-4 shrink-0 text-[#4f46e5]" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#111827]">
                      {data.courierName || "Courier"}
                    </p>
                    <p className="tabular-nums truncate text-xs text-[#6b7280]">
                      {data.trackingNumber}
                    </p>
                  </div>
                </div>
                <a
                  href={getTrackingUrl(data.courierName, data.trackingNumber)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-[#4f46e5] px-3 text-xs font-semibold text-white hover:opacity-90"
                >
                  <ExternalLink className="h-3 w-3" />
                  Track live
                </a>
              </div>
            </div>
          )}
        </div>

        {/* Items */}
        {data.items.length > 0 && (
          <div className="mt-4 rounded-2xl border border-black/[0.05] bg-white p-6 shadow-[0_1px_2px_rgba(15,15,40,0.04)]">
            <p className="mb-3 text-[10px] font-semibold uppercase tracking-[0.15em] text-[#9ca3af]">
              In this order
            </p>
            <ul className="flex flex-col gap-2">
              {data.items.map((item, i) => (
                <li key={i} className="flex items-center justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate text-[#111827]">{item.name}</span>
                  <span className="tabular-nums shrink-0 text-xs text-[#6b7280]">
                    × {item.quantity}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="mt-6 text-center text-[11px] text-[#9ca3af]">
          Powered by Sellvio
        </p>
      </div>
    </main>
  );
}
