import type { WorkOrder, WorkOrderLine } from '../../../core/api/contracts';
import { buildArticles } from '../articles';
import { packSizeLabel, toPacks, isPackView, packBaseFactor } from '../packMath';

function line(over: Partial<WorkOrderLine>): WorkOrderLine {
  return {
    id: Math.random().toString(36).slice(2),
    itemId: 'item-fb',
    nameEn: 'FRENCH BEANS',
    nameHi: 'फ्रेंच बीन्स',
    grade: 'A',
    targetQty: 0,
    packCount: null,
    storeCode: 'S1',
    status: 'assigned',
    channelName: 'Blinkit',
    packedQty: 0,
    uomMode: 'kg',
    kgPerPack: null,
    unitsPerPack: null,
    baseUom: 'kg',
    packQty: '0.265',
    channelCode: '10002243',
    ...over,
  };
}

function order(lines: WorkOrderLine[]): WorkOrder {
  return { id: 'wo1', assignedName: '', assignedUserId: '', status: 'assigned', lines };
}

describe('packMath', () => {
  it('reads a 0.265 kg link pack as "265 g" and converts kg to packs', () => {
    const l = line({ targetQty: 21.995 });
    expect(isPackView(l)).toBe(true);
    expect(packBaseFactor(l)).toBe(0.265);
    expect(packSizeLabel(l)).toBe('265 g');
    expect(toPacks(21.995, l)).toBe(83);
  });

  it('shows a whole-kilo pack in kg and a counted pack in its base unit', () => {
    expect(packSizeLabel(line({ packQty: '1', baseUom: 'kg' }))).toBe('1 kg');
    expect(packSizeLabel(line({ packQty: '2', baseUom: 'piece' }))).toBe('2 piece');
  });

  it('is not a pack view when the item has no pack size', () => {
    const l = line({ packQty: null, uomMode: 'kg', kgPerPack: null });
    expect(isPackView(l)).toBe(false);
    expect(packBaseFactor(l)).toBe(1);
    expect(packSizeLabel(l)).toBe('');
  });
});

describe('buildArticles', () => {
  it('compiles the same item+channel+pack size across stores into one article', () => {
    const arts = buildArticles(
      [
        order([
          line({ storeCode: 'S1', targetQty: 10.6, packedQty: 5.3 }), // 40 / 20 packs
          line({ storeCode: 'S2', targetQty: 5.3, packedQty: 0 }), //   20 / 0 packs
        ]),
      ],
      'No channel',
    );
    expect(arts).toHaveLength(1);
    const a = arts[0];
    expect(a.storeCount).toBe(2);
    expect(a.lines).toHaveLength(2);
    expect(toPacks(a.targetQty, a)).toBe(60);
    expect(toPacks(a.packedQty, a)).toBe(20);
  });

  it('keeps two pack sizes of one item as two articles', () => {
    const arts = buildArticles(
      [
        order([
          line({ storeCode: 'S1', packQty: '0.25', targetQty: 5 }),
          line({ storeCode: 'S1', packQty: '0.5', targetQty: 5 }),
        ]),
      ],
      'No channel',
    );
    expect(arts).toHaveLength(2);
    expect(arts.map((a) => a.packQty).sort()).toEqual(['0.25', '0.5']);
  });

  it('splits by channel and excludes cancelled lines', () => {
    const arts = buildArticles(
      [
        order([
          line({ channelName: 'Blinkit', targetQty: 5 }),
          line({ channelName: 'Flipkart', targetQty: 5, channelCode: 'FLIP', packQty: '0.26' }),
          line({ channelName: 'Blinkit', status: 'cancelled', targetQty: 99 }),
        ]),
      ],
      'No channel',
    );
    expect(arts).toHaveLength(2);
    // cancelled line's 99 must not be in any article
    expect(arts.every((a) => a.targetQty === 5)).toBe(true);
  });

  it('rolls status up to packed only when every store line is packed', () => {
    const [mixed] = buildArticles(
      [order([line({ storeCode: 'S1', status: 'packed' }), line({ storeCode: 'S2', status: 'assigned' })])],
      'No channel',
    );
    expect(mixed.status).toBe('in_progress');
    const [done] = buildArticles(
      [order([line({ storeCode: 'S1', status: 'packed' }), line({ storeCode: 'S2', status: 'segregated' })])],
      'No channel',
    );
    expect(done.status).toBe('packed');
  });
});

// Real preview data for 2026-09-10: FRENCH BEANS is a single kg item sold at two
// pack sizes on two channels, plus its cut basket. This is the "bean like this"
// case — it must compile into three distinct articles with correct pack counts.
describe('real French Beans data (2026-09-10)', () => {
  const rows = [
    line({ channelName: 'Blinkit', channelCode: '10002243', packQty: '0.265', baseUom: 'kg', targetQty: 7.685, storeCode: 'Indent', nameEn: 'FRENCH BEANS' }),
    line({ channelName: 'Flipkart', channelCode: 'VEGFF2S8YA5P3BDH', packQty: '0.26', baseUom: 'kg', targetQty: 0.26, storeCode: 'Jab_103', nameEn: 'FRENCH BEANS' }),
    line({ channelName: 'Blinkit', channelCode: '10098524', packQty: '1', baseUom: 'piece', uomMode: 'pack', targetQty: 4, storeCode: 'Indent', nameEn: 'FRENCH BEANS CUT', category: 'CUT', itemId: 'item-fbcut' }),
  ];
  const arts = buildArticles([order(rows)], 'No channel');

  it('makes three articles: Blinkit beans, Flipkart beans, Blinkit cut', () => {
    expect(arts).toHaveLength(3);
  });
  it('Blinkit French Beans = 29 packs × 265 g', () => {
    const a = arts.find((x) => x.channelName === 'Blinkit' && x.nameEn === 'FRENCH BEANS')!;
    expect(packSizeLabel(a)).toBe('265 g');
    expect(toPacks(a.targetQty, a)).toBe(29);
  });
  it('Flipkart French Beans = 1 pack × 260 g', () => {
    const a = arts.find((x) => x.channelName === 'Flipkart')!;
    expect(packSizeLabel(a)).toBe('260 g');
    expect(toPacks(a.targetQty, a)).toBe(1);
  });
  it('French Beans Cut = 4 packs, CUT category', () => {
    const a = arts.find((x) => x.nameEn === 'FRENCH BEANS CUT')!;
    expect(a.category).toBe('CUT');
    expect(toPacks(a.targetQty, a)).toBe(4);
  });
});
