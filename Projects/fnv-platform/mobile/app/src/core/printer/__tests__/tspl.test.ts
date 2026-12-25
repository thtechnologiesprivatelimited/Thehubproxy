import type { LabelPayload } from '../../api/contracts';
import { renderTSPL } from '../tspl';

const EAN_LABEL: LabelPayload = {
  itemName: 'Tomato',
  channelCode: '890123456789',
  symbology: 'EAN13',
  packSize: '2 kg',
  packDate: '2026-07-15',
  storeCode: 'ST-01',
  price: 40,
  grade: 'A',
  channel: 'Zepto',
  footer: 'FnV Warehouse',
  defaultCount: 20,
};

const CODE128_LABEL: LabelPayload = {
  itemName: 'Onion',
  channelCode: 'FNV-ONI-B-ST02',
  symbology: 'Code128',
  packSize: '2 kg',
  packDate: '2026-07-15',
  storeCode: 'ST-02',
  grade: 'B',
  channel: 'Mandi Bulk',
  defaultCount: 15,
};

describe('renderTSPL', () => {
  it('emits the label setup commands for the default 50x25 geometry', () => {
    const out = renderTSPL(EAN_LABEL);
    expect(out).toContain('SIZE 50 mm,25 mm');
    expect(out).toContain('GAP 2 mm,0 mm');
    expect(out).toContain('CLS');
  });

  it('renders the item name with a grade chip, pack info, store/channel and price', () => {
    const out = renderTSPL(EAN_LABEL);
    expect(out).toContain('Tomato  Grade A');
    expect(out).toContain('2 kg  2026-07-15');
    expect(out).toContain('ST-01  Zepto');
    expect(out).toContain('MRP ₹40');
    expect(out).toContain('FnV Warehouse');
  });

  it('uses the EAN13 barcode symbology with the channel code as content', () => {
    const out = renderTSPL(EAN_LABEL);
    expect(out).toMatch(/BARCODE \d+,\d+,"EAN13",\d+,1,0,2,2,"890123456789"/);
  });

  it('uses "128" for Code128 labels and omits the price line when absent', () => {
    const out = renderTSPL(CODE128_LABEL);
    expect(out).toMatch(/BARCODE \d+,\d+,"128",\d+,1,0,2,2,"FNV-ONI-B-ST02"/);
    expect(out).not.toContain('"EAN13"');
    expect(out).not.toContain('MRP');
  });

  it('emits PRINT with the requested copy count (default 1, floor >= 1)', () => {
    expect(renderTSPL(EAN_LABEL)).toContain('PRINT 1\r\n');
    expect(renderTSPL(EAN_LABEL, { count: 12 })).toContain('PRINT 12\r\n');
    expect(renderTSPL(EAN_LABEL, { count: 0 })).toContain('PRINT 1\r\n');
  });

  it('is deterministic for the same input', () => {
    expect(renderTSPL(EAN_LABEL, { count: 3 })).toBe(renderTSPL(EAN_LABEL, { count: 3 }));
  });

  it('strips quotes and line breaks that would corrupt TSPL strings', () => {
    const out = renderTSPL({ ...EAN_LABEL, itemName: 'Tomato "Desi"\nHybrid' });
    expect(out).toContain('Tomato  Desi  Hybrid  Grade A');
    expect(out).not.toContain('"Desi"');
  });
});
