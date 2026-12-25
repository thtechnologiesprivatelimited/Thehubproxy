import type { ApiClient } from '../api/client';
import type { LabelPayload, PrintJobResponse } from '../api/contracts';
import { loadPrinterSettings, transportForSettings } from './printerSettings';
import { PrinterUnavailableError, type PrinterTransport } from './transport';
import { renderTSPL } from './tspl';

/**
 * End-to-end label print (ADR 0002): fetch label → render TSPL → create the
 * print job on the server → send via the transport → PATCH the job printed
 * or failed. The job is created BEFORE sending so a transport failure leaves
 * it visible server-side, and failures always rethrow — never silently drop.
 */

export interface PrintLabelOptions {
  /** Copies to print; defaults to the label's defaultCount. */
  count?: number;
  /** Id of the print job being reprinted, forwarded to the server. */
  reprintOfId?: string;
  /** Overrides the transport from persisted settings (tests, previews). */
  transport?: PrinterTransport;
}

export interface PrintLabelResult {
  jobId: string;
  count: number;
  label: LabelPayload;
  /** Rendered TSPL — shown as the on-screen preview. */
  payload: string;
  transportKind: string;
}

export class PrintFailedError extends Error {
  constructor(
    message: string,
    /** The server-side print job left in 'failed' state (still visible). */
    public readonly jobId: string,
    /** Rendered TSPL so the UI can still show the preview. */
    public readonly payload: string,
    /** True when the native TCP module is missing (Expo Go — use dev build). */
    public readonly printerUnavailable: boolean,
  ) {
    super(message);
    this.name = 'PrintFailedError';
  }
}

export async function printLabel(
  api: ApiClient,
  lineId: string,
  options: PrintLabelOptions = {},
): Promise<PrintLabelResult> {
  const label = await api.request<LabelPayload>(`/api/v1/work-order-lines/${lineId}/label`);
  const count = options.count ?? label.defaultCount ?? 1;
  const payload = renderTSPL(label, { count });
  const transport = options.transport ?? transportForSettings(await loadPrinterSettings());

  const job = await api.request<PrintJobResponse>(
    `/api/v1/work-order-lines/${lineId}/print-jobs`,
    {
      method: 'POST',
      body: { count, ...(options.reprintOfId ? { reprintOfId: options.reprintOfId } : {}) },
    },
  );

  try {
    await transport.send(payload);
  } catch (error) {
    // Best-effort failure mark; the job stays visible either way.
    try {
      await api.request(`/api/v1/print-jobs/${job.id}`, {
        method: 'PATCH',
        body: { status: 'failed' },
      });
    } catch {
      // Offline while failing: the server job stays 'created', still visible.
    }
    const unavailable = error instanceof PrinterUnavailableError;
    const detail = error instanceof Error ? error.message : String(error);
    const message = unavailable
      ? 'Printing needs the dev build — showing preview'
      : `Could not print label: ${detail}`;
    throw new PrintFailedError(message, job.id, payload, unavailable);
  }

  await api.request(`/api/v1/print-jobs/${job.id}`, {
    method: 'PATCH',
    body: { status: 'printed' },
  });

  return { jobId: job.id, count: job.count ?? count, label, payload, transportKind: transport.kind };
}
