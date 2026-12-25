/**
 * Tally ERP Integration Adapter
 *
 * Generates Tally-compatible XML for importing sales and purchase vouchers.
 * Tally Prime / Tally ERP 9 is the most widely used accounting software
 * among Indian sellers, and it uses XML for data exchange.
 */

interface TallySalesInvoice {
  invoiceNumber: string;
  date: Date;
  customerName: string;
  items: Array<{
    name: string;
    quantity: number;
    rate: number;
    amount: number;
    gstRate: number;
  }>;
  totalAmount: number;
  cgst: number;
  sgst: number;
  igst: number;
}

interface TallyPurchase {
  poNumber: string;
  date: Date;
  supplierName: string;
  items: Array<{
    name: string;
    quantity: number;
    rate: number;
    amount: number;
  }>;
  totalAmount: number;
}

export class TallyAdapter {
  /**
   * Generate Tally-compatible XML for sales vouchers.
   * Each invoice becomes a TALLYMESSAGE > VOUCHER with VCHTYPE="Sales".
   */
  generateSalesXml(invoices: TallySalesInvoice[]): string {
    let xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
    xml += "<ENVELOPE>\n";
    xml +=
      "<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>\n";
    xml +=
      "<BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC>\n";
    xml += "<REQUESTDATA>\n";

    for (const inv of invoices) {
      xml += '<TALLYMESSAGE xmlns:UDF="TallyUDF">\n';
      xml += '<VOUCHER VCHTYPE="Sales" ACTION="Create">\n';
      xml += `<DATE>${formatTallyDate(inv.date)}</DATE>\n`;
      xml += `<VOUCHERNUMBER>${escapeXml(inv.invoiceNumber)}</VOUCHERNUMBER>\n`;
      xml += `<PARTYLEDGERNAME>${escapeXml(inv.customerName)}</PARTYLEDGERNAME>\n`;

      // Inventory entries (stock items sold)
      for (const item of inv.items) {
        xml += "<ALLINVENTORYENTRIES.LIST>\n";
        xml += `<STOCKITEMNAME>${escapeXml(item.name)}</STOCKITEMNAME>\n`;
        xml += `<RATE>${item.rate}</RATE>\n`;
        xml += `<AMOUNT>-${item.amount}</AMOUNT>\n`;
        xml += `<ACTUALQTY>${item.quantity}</ACTUALQTY>\n`;
        xml += "</ALLINVENTORYENTRIES.LIST>\n";
      }

      // GST ledger entries
      if (inv.cgst > 0) {
        xml += `<LEDGERENTRIES.LIST><LEDGERNAME>CGST</LEDGERNAME><AMOUNT>-${inv.cgst}</AMOUNT></LEDGERENTRIES.LIST>\n`;
      }
      if (inv.sgst > 0) {
        xml += `<LEDGERENTRIES.LIST><LEDGERNAME>SGST</LEDGERNAME><AMOUNT>-${inv.sgst}</AMOUNT></LEDGERENTRIES.LIST>\n`;
      }
      if (inv.igst > 0) {
        xml += `<LEDGERENTRIES.LIST><LEDGERNAME>IGST</LEDGERNAME><AMOUNT>-${inv.igst}</AMOUNT></LEDGERENTRIES.LIST>\n`;
      }

      // Party (debtor) ledger entry — total receivable
      xml += `<LEDGERENTRIES.LIST><LEDGERNAME>${escapeXml(inv.customerName)}</LEDGERNAME><AMOUNT>${inv.totalAmount}</AMOUNT></LEDGERENTRIES.LIST>\n`;
      xml += "</VOUCHER>\n</TALLYMESSAGE>\n";
    }

    xml += "</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>";
    return xml;
  }

  /**
   * Generate Tally-compatible XML for purchase vouchers.
   * Each PO becomes a TALLYMESSAGE > VOUCHER with VCHTYPE="Purchase".
   */
  generatePurchaseXml(purchases: TallyPurchase[]): string {
    let xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
    xml += "<ENVELOPE>\n";
    xml +=
      "<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>\n";
    xml +=
      "<BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC>\n";
    xml += "<REQUESTDATA>\n";

    for (const p of purchases) {
      xml += '<TALLYMESSAGE xmlns:UDF="TallyUDF">\n';
      xml += '<VOUCHER VCHTYPE="Purchase" ACTION="Create">\n';
      xml += `<DATE>${formatTallyDate(p.date)}</DATE>\n`;
      xml += `<VOUCHERNUMBER>${escapeXml(p.poNumber)}</VOUCHERNUMBER>\n`;
      xml += `<PARTYLEDGERNAME>${escapeXml(p.supplierName)}</PARTYLEDGERNAME>\n`;

      for (const item of p.items) {
        xml += "<ALLINVENTORYENTRIES.LIST>\n";
        xml += `<STOCKITEMNAME>${escapeXml(item.name)}</STOCKITEMNAME>\n`;
        xml += `<RATE>${item.rate}</RATE>\n`;
        xml += `<AMOUNT>${item.amount}</AMOUNT>\n`;
        xml += `<ACTUALQTY>${item.quantity}</ACTUALQTY>\n`;
        xml += "</ALLINVENTORYENTRIES.LIST>\n";
      }

      xml += "</VOUCHER>\n</TALLYMESSAGE>\n";
    }

    xml += "</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>";
    return xml;
  }
}

/** Format a Date to Tally's YYYYMMDD format */
function formatTallyDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

/** Escape special XML characters */
function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const tallyAdapter = new TallyAdapter();
