import { rateFromTotal, totalFromRate, totalIsRounded } from '../lineMoney';

describe('rateFromTotal', () => {
  it('derives the rate a buyer never has to work out', () => {
    // 10 kg for ₹600 is ₹60/kg — the case the field exists for.
    expect(rateFromTotal(10, 600)).toBe(60);
  });

  it('works when the quantity came from a conversion', () => {
    // The real buy line: 216 piece at 0.175 kg each = 37.8 kg, paid ₹2268.
    expect(rateFromTotal(37.8, 2268)).toBe(60);
  });

  it('refuses a zero or missing quantity instead of returning Infinity', () => {
    // "What is the rate for none of it?" has no answer, and an Infinity here
    // would travel into the payload as a price.
    expect(rateFromTotal(0, 600)).toBeNull();
    expect(rateFromTotal(Number.NaN, 600)).toBeNull();
    expect(rateFromTotal(-5, 600)).toBeNull();
  });

  it('rounds to paise, because that is what the column stores', () => {
    // NUMERIC(12,2): 1000 / 37.8 = 26.455... → 26.46
    expect(rateFromTotal(37.8, 1000)).toBe(26.46);
  });
});

describe('totalFromRate', () => {
  it('is the inverse for figures that divide evenly', () => {
    expect(totalFromRate(37.8, 60)).toBe(2268);
    expect(totalFromRate(10, 60)).toBe(600);
  });
});

describe('totalIsRounded', () => {
  /**
   * The one that matters. A rate rounded to paise cannot always reproduce the
   * total that was agreed, and booking ₹1000.19 when the buyer handed over
   * ₹1000 is how a khata balance stops matching the cash tin.
   */
  it('flags a total the stored rate cannot reproduce', () => {
    const rate = rateFromTotal(37.8, 1000);
    expect(rate).toBe(26.46);
    expect(totalFromRate(37.8, rate as number)).toBe(1000.19);
    expect(totalIsRounded(37.8, rate as number, 1000)).toBe(true);
  });

  it('stays quiet when the figures reconcile exactly', () => {
    const rate = rateFromTotal(37.8, 2268) as number;
    expect(totalIsRounded(37.8, rate, 2268)).toBe(false);
  });

  it('stays quiet on a quantity that cannot be priced', () => {
    expect(totalIsRounded(0, 60, 600)).toBe(false);
  });
});
