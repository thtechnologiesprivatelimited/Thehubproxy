import type { ApiClient } from '../../core/api/client';
import type { GateScanResponse } from '../../core/api/contracts';
import type { OutboxStore } from '../../core/outbox/types';

/** POST target for one gate scan against a dispatch line (FR-DSP-06). */
export function gateScanEndpoint(lineId: string): string {
  return `/api/v1/dispatch-lines/${lineId}/scan`;
}

/** The barcode must be non-empty after trimming — mirrors the server check. */
export function validateBarcode(barcode: string): boolean {
  return barcode.trim().length > 0;
}

export type SubmitScanResult =
  | { status: 'created'; scanCount: number; matched?: boolean | null; expected?: string }
  | { status: 'queued' }
  | { status: 'rejected'; message: string };

/**
 * Record one gate scan for a dispatch line. Online it returns the running
 * scan count; on a network failure it enqueues the scan into the outbox for
 * later replay (a gate with no signal must not block loading), and the caller
 * increments its count optimistically.
 */
export async function submitGateScan(
  api: ApiClient,
  outbox: OutboxStore,
  lineId: string,
  barcode: string,
): Promise<SubmitScanResult> {
  const endpoint = gateScanEndpoint(lineId);
  const body = { barcode: barcode.trim() };
  let res;
  try {
    res = await api.send<GateScanResponse>(endpoint, { method: 'POST', body });
  } catch {
    await outbox.enqueue({ endpoint, method: 'POST', payload: body, entityKind: 'gate_scan' });
    return { status: 'queued' };
  }
  if (res.ok) {
    return {
      status: 'created',
      scanCount: res.data?.scanCount ?? 0,
      matched: res.data?.matched,
      expected: res.data?.expected,
    };
  }
  return { status: 'rejected', message: res.error ?? `HTTP ${res.status}` };
}
