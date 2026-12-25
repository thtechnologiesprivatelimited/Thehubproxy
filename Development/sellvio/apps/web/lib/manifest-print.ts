/**
 * Courier pickup manifest.
 *
 * The API returns structured data, not a URL — the old UI tried to open
 * `manifest.url`, which never existed. This renders it into something a
 * courier can sign.
 */

type ManifestShipment = {
  orderNumber: string;
  awbNumber: string | null;
  courierName: string | null;
  customerName: string | null;
  city: string | null;
  pincode: string | null;
  weight: string | null;
  amount: string;
  isCod: boolean;
};

export type Manifest = {
  date: string;
  shipments: ManifestShipment[];
  summary: {
    totalShipments: number;
    totalWeight: string;
    totalCodAmount: string;
    codCount: number;
    prepaidCount: number;
  };
};

const esc = (v: unknown) =>
  String(v ?? "—").replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string
  );

export function generateManifestHTML(m: Manifest, businessName = "Sellvio"): string {
  const date = new Date(m.date).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  const rows = m.shipments
    .map(
      (s, i) => `<tr>
  <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb">${i + 1}</td>
  <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-family:monospace;font-size:11px">${esc(s.awbNumber)}</td>
  <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-family:monospace;font-size:11px">${esc(s.orderNumber)}</td>
  <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb">${esc(s.courierName)}</td>
  <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb">${esc(s.city)}${s.pincode ? " " + esc(s.pincode) : ""}</td>
  <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${esc(s.weight)}</td>
  <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${s.isCod ? "Rs." + esc(s.amount) : "Prepaid"}</td>
</tr>`
    )
    .join("\n");

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Pickup manifest ${date}</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#111827;padding:32px;max-width:900px;margin:0 auto}
  table{width:100%;border-collapse:collapse;font-size:12px}
  th{text-align:left;padding:6px 8px;border-bottom:2px solid #111827;font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:#6b7280}
  @media print{body{padding:12px} thead{display:table-header-group} tr{break-inside:avoid}}
</style></head><body>

<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px">
  <div>
    <h1 style="font-size:20px;font-weight:700">PICKUP MANIFEST</h1>
    <p style="font-size:12px;color:#6b7280;margin-top:4px">${esc(businessName)} &middot; ${date}</p>
  </div>
  <div style="text-align:right;font-size:12px;color:#6b7280">
    <p><strong style="color:#111827">${m.summary.totalShipments}</strong> shipments</p>
    <p>${m.summary.codCount} COD &middot; ${m.summary.prepaidCount} prepaid</p>
    <p>${m.summary.totalWeight} kg total</p>
  </div>
</div>

<table>
  <thead><tr>
    <th>#</th><th>AWB</th><th>Order</th><th>Courier</th><th>Destination</th>
    <th style="text-align:right">Weight</th><th style="text-align:right">COD</th>
  </tr></thead>
  <tbody>${rows}</tbody>
</table>

<div style="margin-top:16px;font-size:12px;display:flex;justify-content:space-between">
  <span>COD to collect: <strong>Rs.${esc(m.summary.totalCodAmount)}</strong></span>
</div>

<div style="margin-top:48px;display:flex;justify-content:space-between;font-size:11px;color:#6b7280">
  <div style="border-top:1px solid #9ca3af;padding-top:6px;width:220px">Handed over by</div>
  <div style="border-top:1px solid #9ca3af;padding-top:6px;width:220px">Picked up by (courier)</div>
</div>

</body></html>`;
}
