/**
 * Every payload that carries a quantity must also carry the unit that quantity
 * is in.
 *
 * The bug this exists to prevent: none of these payloads had a unit field, so
 * the screens printed a hardcoded "kg" after the number. A count of 36 avocados
 * displayed as "36 kg" on grading, packing, dispatch and receiving alike.
 * Nothing failed — the tests, the types and the mock all agreed, because every
 * seeded item happened to be weighed.
 *
 * These assertions are deliberately about the *shape*: a screen may render the
 * unit however it likes, but it must have one to render.
 */

import { handleMockRequest, resetMockState } from '../mockServer';
import { todayISO } from '../../util/date';

const DATE = todayISO();

async function get(path: string): Promise<any> {
  const res = await handleMockRequest(path, 'GET', undefined);
  if (!res) throw new Error(`Mock did not handle GET ${path}`);
  return res.data;
}

beforeEach(() => {
  resetMockState();
});

describe('quantity payloads carry their unit', () => {
  it('serves a counted item, so a kg-only assumption cannot pass unnoticed', async () => {
    const { items } = await get('/api/v1/items');
    expect(items.filter((i: any) => i.baseUom !== 'kg').length).toBeGreaterThan(0);
  });

  it('purchase lines say which unit the qty is in', async () => {
    const { purchases } = await get(`/api/v1/purchases?date=${DATE}`);
    const lines = purchases.flatMap((p: any) => p.lines);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(typeof line.uom).toBe('string');
  });

  it('stock-ins say which unit the qty is in', async () => {
    const { stockIns } = await get(`/api/v1/stock-ins?date=${DATE}`);
    expect(stockIns.length).toBeGreaterThan(0);
    for (const row of stockIns) expect(typeof row.baseUom).toBe('string');
  });

  it('on-hand stock rows say which unit the balance is in', async () => {
    const { stock } = await get('/api/v1/stock/current');
    expect(stock.length).toBeGreaterThan(0);
    for (const row of stock) expect(typeof row.baseUom).toBe('string');
  });

  it('segregation lines say which unit the packed qty is in', async () => {
    const { stores } = await get(`/api/v1/segregation?date=${DATE}`);
    const lines = stores.flatMap((s: any) => s.lines);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(typeof line.baseUom).toBe('string');
  });

  it('the packing board reports its bases, because its totals sum across items', async () => {
    // A per-worker target sums whatever items that worker was given, so it only
    // has a unit when every one of them shares it. The board cannot decide that
    // without knowing the set.
    const board = await get(`/api/v1/packing/board?date=${DATE}`);
    expect(Array.isArray(board.bases)).toBe(true);
  });
});
