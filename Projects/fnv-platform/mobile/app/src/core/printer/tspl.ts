import type { LabelPayload } from '../api/contracts';

/**
 * Pure TSPL renderer for 50×25 mm pack labels (ADR 0002 spike). Deterministic:
 * the output depends only on the label payload and options, so it is directly
 * unit-testable and the preview shown in Expo Go is byte-identical to what a
 * TSC-compatible printer receives over TCP 9100.
 */

export interface RenderTsplOptions {
  /** Label width in mm. */
  widthMm?: number;
  /** Label height in mm. */
  heightMm?: number;
  /** Print head density (dots per inch); 203 is the TSC/label-printer norm. */
  dpi?: number;
  /** Copies for the trailing PRINT command. */
  count?: number;
}

/** TSPL string arguments may not contain double quotes or line breaks. */
function sanitize(value: string): string {
  return value.replace(/["\r\n]/g, ' ').trim();
}

export function renderTSPL(label: LabelPayload, opts: RenderTsplOptions = {}): string {
  const widthMm = opts.widthMm ?? 50;
  const heightMm = opts.heightMm ?? 25;
  const dpi = opts.dpi ?? 203;
  const count = Math.max(1, Math.floor(opts.count ?? 1));

  const dotsPerMm = dpi / 25.4;
  const dot = (mm: number) => Math.round(mm * dotsPerMm);
  const text = (xMm: number, yMm: number, font: string, content: string) =>
    `TEXT ${dot(xMm)},${dot(yMm)},"${font}",0,1,1,"${sanitize(content)}"`;

  const lines: string[] = [
    `SIZE ${widthMm} mm,${heightMm} mm`,
    'GAP 2 mm,0 mm',
    'CLS',
  ];

  // Left column: text rows top to bottom.
  lines.push(text(1.5, 1, '3', `${label.itemName}  Grade ${label.grade}`));
  lines.push(text(1.5, 5.5, '2', `${label.packSize}  ${label.packDate}`));
  lines.push(text(1.5, 9.5, '2', `${label.storeCode}  ${label.channel}`));
  let y = 13.5;
  if (label.price !== undefined) {
    lines.push(text(1.5, y, '2', `MRP ₹${label.price}`));
    y += 4;
  }
  if (label.footer) {
    lines.push(text(1.5, y, '1', label.footer));
  }

  // Barcode along the bottom; symbology per the label payload.
  const symbology = label.symbology === 'EAN13' ? 'EAN13' : '128';
  lines.push(
    `BARCODE ${dot(1.5)},${dot(heightMm - 8.5)},"${symbology}",${dot(6)},1,0,2,2,"${sanitize(label.channelCode)}"`,
  );

  lines.push(`PRINT ${count}`);
  return `${lines.join('\r\n')}\r\n`;
}
