import type { WorkOrder, WorkOrderLineStatus } from '../../core/api/contracts';

/**
 * A work order line moves assigned → in_progress → packed → labeled →
 * segregated. Two checks in the packing screen tested `status === 'packed'`
 * exactly, which is true for one step of that sequence and false for every step
 * after it — so a line that had gone on to be labeled or segregated read as
 * "not packed yet".
 *
 * The consequence was a finished line showing an empty packing form with a Save
 * button, inviting a second packing of goods already on their way to the store,
 * and no way to reach the label. Both are questions about whether the packing
 * is DONE, not about which particular step it stopped on.
 */
const PACKED_OR_BEYOND: readonly WorkOrderLineStatus[] = ['packed', 'labeled', 'segregated'];

/** True once the line's packing is complete, however far it has since moved. */
export function isPackedOrBeyond(status: WorkOrderLineStatus): boolean {
  return PACKED_OR_BEYOND.includes(status);
}

/**
 * True while the line still needs a packer.
 *
 * Deliberately a whitelist of the two open states rather than `!== 'packed'`.
 * `packed` is almost never observable: the moment the last packing record
 * lands, the same transaction runs materializeSegregation and advances any
 * store-assigned line straight to `segregated` (pck.go). On preview, of 10
 * work order lines, 0 were at `packed` — 5 segregated, 4 cancelled, 1
 * in_progress. So "not packed" counted finished and cancelled work as
 * outstanding, and the "packing done" message could never appear.
 *
 * Matches the backend's own board metric, which counts open lines as
 * `l.status IN ('assigned','in_progress')`.
 */
export function isOpenForPacking(status: WorkOrderLineStatus): boolean {
  return status === 'assigned' || status === 'in_progress';
}

/**
 * The packer works the list top-down, so a finished order must get out of the
 * way: anything with work left floats up, finished sinks. Stable within each
 * group, so the list does not reshuffle as lines complete.
 *
 * Lives here rather than inline in WorkOrdersView so the test can exercise the
 * REAL function. The previous test copied this logic into its own file and so
 * stayed green while the screen was broken.
 */
export function sortWorkOrders<T extends Pick<WorkOrder, 'lines'>>(orders: T[]): T[] {
  // An order with no lines has nothing to pack, but it is not finished either
  // — calling it done would hide an empty order the supervisor should notice.
  const done = (o: T) => o.lines.length > 0 && !o.lines.some((l) => isOpenForPacking(l.status));
  return [...orders.filter((o) => !done(o)), ...orders.filter(done)];
}
