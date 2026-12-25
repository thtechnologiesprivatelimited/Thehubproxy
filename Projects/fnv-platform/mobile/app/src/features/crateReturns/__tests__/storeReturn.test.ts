import { buildCrateReturn, CrateReturnValidationError } from '../crateReturnsSubmit';

describe('collecting crates back from a store', () => {
  it('posts to the store endpoint with the store id', () => {
    const req = buildCrateReturn({
      party: 'store',
      partyId: 'st-1',
      assetType: 'crate',
      count: 4,
    });
    expect(req.endpoint).toContain('store-returns');
    expect(req.payload).toEqual({ storeId: 'st-1', assetType: 'crate', count: 4 });
  });

  // A store row is per asset type. Booking a returned insulated box back as a
  // crate would leave the box outstanding forever and over-credit the crates.
  it('keeps the asset type of the row it came from', () => {
    const req = buildCrateReturn({
      party: 'store',
      partyId: 'st-1',
      assetType: 'insulated_box',
      count: 1,
    });
    expect(req.payload).toMatchObject({ assetType: 'insulated_box' });
  });

  it('still routes a vendor return to the vendor endpoint', () => {
    const req = buildCrateReturn({
      party: 'vendor',
      partyId: 'v-1',
      assetType: 'crate',
      count: 2,
    });
    expect(req.endpoint).toContain('vendor-returns');
    expect(req.payload).toMatchObject({ vendorId: 'v-1' });
  });

  it('rejects a return with no party', () => {
    expect(() =>
      buildCrateReturn({ party: 'store', partyId: '', assetType: 'crate', count: 1 }),
    ).toThrow(CrateReturnValidationError);
  });
});
