/* eslint-disable @typescript-eslint/no-explicit-any */
// Renders a printable GST invoice document for the browser print dialog.
import { formatCurrency } from "./utils";
function invoiceBody(invoice: any): string {
  const items: any[] = invoice.items || [];
  const invoiceDate = invoice.invoiceDate
    ? new Date(invoice.invoiceDate).toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      })
    : "--";

  const hasIgst = parseFloat(invoice.igst || "0") > 0;

  const itemRows = items
    .map(
      (item: any, i: number) => `
      <tr>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:12px">${i + 1}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:12px">${item.name || "--"}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:12px">${item.sku || "--"}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:12px">${item.hsnCode || "--"}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:12px;text-align:center">${item.quantity}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:12px;text-align:right;font-variant-numeric:tabular-nums">${formatCurrency(item.unitPrice)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:12px;text-align:center">${item.gstRate || 0}%</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:12px;text-align:right;font-variant-numeric:tabular-nums">${formatCurrency(item.totalPrice)}</td>
      </tr>`
    )
    .join("");

  const gstRows = hasIgst
    ? `<tr><td style="text-align:right;padding:4px 8px;font-size:12px;color:#6b7280">IGST</td><td style="text-align:right;padding:4px 8px;font-size:13px;font-variant-numeric:tabular-nums">${formatCurrency(parseFloat(invoice.igst))}</td></tr>`
    : `<tr><td style="text-align:right;padding:4px 8px;font-size:12px;color:#6b7280">CGST</td><td style="text-align:right;padding:4px 8px;font-size:13px;font-variant-numeric:tabular-nums">${formatCurrency(parseFloat(invoice.cgst))}</td></tr>
       <tr><td style="text-align:right;padding:4px 8px;font-size:12px;color:#6b7280">SGST</td><td style="text-align:right;padding:4px 8px;font-size:13px;font-variant-numeric:tabular-nums">${formatCurrency(parseFloat(invoice.sgst))}</td></tr>`;

  return `<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:32px">
  <div>
    <h1 style="font-size:20px;font-weight:700;letter-spacing:-0.01em">TAX INVOICE</h1>
    <p style="font-size:12px;color:#6b7280;margin-top:4px">${invoice.invoiceNumber}</p>
    <p style="font-size:12px;color:#6b7280">Date: ${invoiceDate}</p>
  </div>
  <div style="text-align:right">
    <p style="font-size:14px;font-weight:600">Sellvio</p>
    ${invoice.sellerGstin ? `<p style="font-size:11px;color:#6b7280;margin-top:2px">GSTIN: ${invoice.sellerGstin}</p>` : ""}
    ${invoice.placeOfSupply ? `<p style="font-size:11px;color:#6b7280">Place of Supply: ${invoice.placeOfSupply}</p>` : ""}
  </div>
</div>

${invoice.buyerGstin ? `<div style="margin-bottom:24px"><p style="font-size:11px;color:#6b7280">Buyer GSTIN: ${invoice.buyerGstin}</p></div>` : ""}

<table style="width:100%;border-collapse:collapse;margin-bottom:24px">
  <thead>
    <tr style="background:#f9fafb">
      <th style="padding:8px;text-align:left;font-size:10px;font-weight:500;text-transform:uppercase;letter-spacing:0.05em;color:#6b7280;border-bottom:1px solid #e5e7eb">#</th>
      <th style="padding:8px;text-align:left;font-size:10px;font-weight:500;text-transform:uppercase;letter-spacing:0.05em;color:#6b7280;border-bottom:1px solid #e5e7eb">Item</th>
      <th style="padding:8px;text-align:left;font-size:10px;font-weight:500;text-transform:uppercase;letter-spacing:0.05em;color:#6b7280;border-bottom:1px solid #e5e7eb">SKU</th>
      <th style="padding:8px;text-align:left;font-size:10px;font-weight:500;text-transform:uppercase;letter-spacing:0.05em;color:#6b7280;border-bottom:1px solid #e5e7eb">HSN</th>
      <th style="padding:8px;text-align:center;font-size:10px;font-weight:500;text-transform:uppercase;letter-spacing:0.05em;color:#6b7280;border-bottom:1px solid #e5e7eb">Qty</th>
      <th style="padding:8px;text-align:right;font-size:10px;font-weight:500;text-transform:uppercase;letter-spacing:0.05em;color:#6b7280;border-bottom:1px solid #e5e7eb">Rate</th>
      <th style="padding:8px;text-align:center;font-size:10px;font-weight:500;text-transform:uppercase;letter-spacing:0.05em;color:#6b7280;border-bottom:1px solid #e5e7eb">GST</th>
      <th style="padding:8px;text-align:right;font-size:10px;font-weight:500;text-transform:uppercase;letter-spacing:0.05em;color:#6b7280;border-bottom:1px solid #e5e7eb">Total</th>
    </tr>
  </thead>
  <tbody>
    ${itemRows}
  </tbody>
</table>

<div style="display:flex;justify-content:flex-end;margin-bottom:32px">
  <table style="min-width:240px">
    <tr>
      <td style="text-align:right;padding:4px 8px;font-size:12px;color:#6b7280">Subtotal</td>
      <td style="text-align:right;padding:4px 8px;font-size:13px;font-variant-numeric:tabular-nums">${formatCurrency(parseFloat(invoice.subtotal))}</td>
    </tr>
    ${gstRows}
    <tr style="border-top:1px solid #e5e7eb">
      <td style="text-align:right;padding:8px;font-size:13px;font-weight:700">Total</td>
      <td style="text-align:right;padding:8px;font-size:14px;font-weight:700;font-variant-numeric:tabular-nums">${formatCurrency(parseFloat(invoice.totalAmount))}</td>
    </tr>
  </table>
</div>

<div style="text-align:center;font-size:10px;color:#9ca3af;border-top:1px solid #e5e7eb;padding-top:16px">
  This is a computer-generated invoice and does not require a signature.
</div>`;
}

const DOC_STYLE = `<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111827; padding: 32px; max-width: 800px; margin: 0 auto; }
  .invoice-sheet + .invoice-sheet { margin-top: 48px; }
  @media print {
    body { padding: 16px; }
    .no-print { display: none !important; }
    /* One invoice per sheet, and never split a table across pages. */
    .invoice-sheet { break-after: page; page-break-after: always; }
    .invoice-sheet:last-child { break-after: auto; page-break-after: auto; }
    table { break-inside: avoid; page-break-inside: avoid; }
  }
</style>`;

function wrapDocument(title: string, bodies: string[]): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${title}</title>
${DOC_STYLE}
</head>
<body>
${bodies.map((b) => `<div class="invoice-sheet">${b}</div>`).join("\n")}
</body>
</html>`;
}

/** One invoice, one document. */
export function generateInvoiceHTML(invoice: any): string {
  return wrapDocument(`Invoice ${invoice.invoiceNumber}`, [invoiceBody(invoice)]);
}

/**
 * Many invoices in a single printable document, one per page.
 *
 * Printing them one at a time means one dialog, one confirmation and one
 * paper-tray trip per order. At fifty orders a day that is the difference
 * between a task and a morning.
 */
export function generateInvoicesHTML(invoices: any[]): string {
  return wrapDocument(
    invoices.length === 1
      ? `Invoice ${invoices[0]?.invoiceNumber}`
      : `${invoices.length} invoices`,
    invoices.map(invoiceBody)
  );
}
