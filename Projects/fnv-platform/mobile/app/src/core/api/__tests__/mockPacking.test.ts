import type {
  LabelPayload,
  PackingBoardResponse,
  SegregationResponse,
  WorkOrdersResponse,
} from '../contracts';
import { handleMockRequest, resetMockState } from '../mockServer';
import { todayISO } from '../../util/date';

const DATE = todayISO();

async function call(path: string, method: 'GET' | 'POST' | 'PATCH' = 'GET', body?: unknown) {
  const res = await handleMockRequest(path, method, body);
  if (!res) throw new Error(`Mock did not handle ${method} ${path}`);
  return res;
}

beforeEach(() => {
  resetMockState();
});

describe('mock packing endpoints', () => {
  it('seeds one packer work order with a partially packed line', async () => {
    const res = await call(`/api/v1/work-orders?date=${DATE}`);
    const data = res.data as WorkOrdersResponse;
    const wo1 = data.workOrders.find((o) => o.id === 'wo-1');
    expect(wo1?.assignedUserId).toBe('u-packer-1');
    expect(wo1?.lines).toHaveLength(2);
    expect(wo1?.lines[0].packedQty).toBe(0);
    expect(wo1?.lines[1].packedQty).toBeGreaterThan(0);
    expect(wo1?.lines[1].status).toBe('in_progress');
  });

  it('rejects a packing whose parts do not sum to the input, naming the total', async () => {
    const res = await call('/api/v1/work-order-lines/wol-1/packing', 'POST', {
      inputQty: 20, goodQty: 15, packsProduced: 8, wastageQty: 1, shortageQty: 1, reasonCode: 'X',
    });
    expect(res.status).toBe(400);
    expect(res.error).toContain('sum to 20 kg');
  });

  it('requires a reasonCode when wastage or shortage > 0', async () => {
    const res = await call('/api/v1/work-order-lines/wol-1/packing', 'POST', {
      inputQty: 20, goodQty: 18, packsProduced: 9, wastageQty: 2, shortageQty: 0,
    });
    expect(res.status).toBe(400);
    expect(res.error).toContain('reasonCode');
  });

  it('books good qty onto the line, flips status at target, and updates segregation', async () => {
    const res = await call('/api/v1/work-order-lines/wol-1/packing', 'POST', {
      inputQty: 42, goodQty: 40, packsProduced: 20, wastageQty: 2, shortageQty: 0, reasonCode: 'DAMAGED',
    });
    expect(res.status).toBe(201);
    expect((res.data as { lineStatus: string }).lineStatus).toBe('packed');

    const seg = (await call(`/api/v1/segregation?date=${DATE}`)).data as SegregationResponse;
    const st1 = seg.stores.find((s) => s.storeCode === 'ST-01');
    const tomato = st1?.lines.find((l) => l.itemId === 'i-1');
    expect(tomato?.packedQty).toBe(40);
    expect(tomato?.delta).toBe(0);
  });

  it('serves an EAN13 and a Code128 label and creates/patches print jobs', async () => {
    const ean = (await call('/api/v1/work-order-lines/wol-1/label')).data as LabelPayload;
    expect(ean.symbology).toBe('EAN13');
    expect(ean.price).toBeDefined();
    expect(ean.defaultCount).toBe(20);

    const code128 = (await call('/api/v1/work-order-lines/wol-2/label')).data as LabelPayload;
    expect(code128.symbology).toBe('Code128');

    const job = await call('/api/v1/work-order-lines/wol-1/print-jobs', 'POST', { count: 5 });
    expect(job.status).toBe(201);
    const jobId = (job.data as { id: string }).id;
    const patched = await call(`/api/v1/print-jobs/${jobId}`, 'PATCH', { status: 'printed' });
    expect(patched.ok).toBe(true);
  });

  it('shows a board with 2 workers, one at risk', async () => {
    const board = (await call(`/api/v1/packing/board?date=${DATE}`)).data as PackingBoardResponse;
    expect(board.workers).toHaveLength(2);
    expect(board.workers.filter((w) => w.atRisk).map((w) => w.userId)).toEqual(['u-packer-2']);
  });

  it('creates a work order for a picked worker', async () => {
    const res = await call('/api/v1/work-orders', 'POST', {
      assignedUserId: 'u-packer-1',
      lines: [{ itemId: 'i-4', grade: 'A', targetQty: 25, packCount: 10, channelId: 'ch-1' }],
    });
    expect(res.status).toBe(201);
    const orders = (await call(`/api/v1/work-orders?date=${DATE}`)).data as WorkOrdersResponse;
    expect(orders.workOrders).toHaveLength(3);
  });
});

describe('mock segregation endpoints', () => {
  it('seeds 2 stores, one complete', async () => {
    const seg = (await call(`/api/v1/segregation?date=${DATE}`)).data as SegregationResponse;
    expect(seg.stores).toHaveLength(2);
    expect(seg.stores.filter((s) => s.complete).map((s) => s.storeId)).toEqual(['st-2']);
  });

  it('confirms at packed qty on an empty PATCH body and at the given qty otherwise', async () => {
    const empty = await call('/api/v1/segregation/lines/sg-2', 'PATCH', {});
    expect(empty.data).toEqual({ id: 'sg-2', confirmedQty: 5, status: 'confirmed' });

    const adjusted = await call('/api/v1/segregation/lines/sg-1', 'PATCH', { confirmedQty: 3 });
    expect(adjusted.data).toEqual({ id: 'sg-1', confirmedQty: 3, status: 'confirmed' });
  });

  it('409s on complete with pending lines and no reason; override succeeds', async () => {
    const blocked = await call('/api/v1/segregation/stores/st-1/complete', 'POST', { date: DATE });
    expect(blocked.status).toBe(409);
    expect(blocked.error).toContain('override');

    const forced = await call('/api/v1/segregation/stores/st-1/complete', 'POST', {
      date: DATE,
      overrideReason: 'Truck leaving',
    });
    expect(forced.ok).toBe(true);

    const seg = (await call(`/api/v1/segregation?date=${DATE}`)).data as SegregationResponse;
    expect(seg.stores.find((s) => s.storeId === 'st-1')?.complete).toBe(true);
  });
});
