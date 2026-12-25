import {
  buildGatePassFields,
  EMPTY_DRAFT,
  GatePassValidationError,
  goodQty,
  willRaiseTicket,
  type GatePassDraft,
} from '../gatePassSubmit';

const draft = (over: Partial<GatePassDraft> = {}): GatePassDraft => ({ ...EMPTY_DRAFT, ...over });

describe('gate pass form', () => {
  it('sends what arrived', () => {
    expect(buildGatePassFields(draft({ receivedQty: '90' }))).toEqual({ receivedQty: '90' });
  });

  it('carries crates, the problem and the note when given', () => {
    const fields = buildGatePassFields(
      draft({
        receivedQty: '90',
        damagedQty: '10',
        crateCount: '5',
        issueKind: 'damaged',
        remarks: 'bottom layer crushed',
      }),
    );
    expect(fields).toEqual({
      receivedQty: '90',
      damagedQty: '10',
      crateCount: '5',
      issueKind: 'damaged',
      remarks: 'bottom layer crushed',
    });
  });

  it('leaves out what was not filled in, rather than sending empty strings', () => {
    const fields = buildGatePassFields(draft({ receivedQty: '20', remarks: '   ' }));
    expect(Object.keys(fields)).toEqual(['receivedQty']);
  });

  it('refuses an empty count', () => {
    expect(() => buildGatePassFields(draft())).toThrow(GatePassValidationError);
  });

  it('refuses a negative count', () => {
    expect(() => buildGatePassFields(draft({ receivedQty: '-5' }))).toThrow(GatePassValidationError);
  });

  // The damaged amount is PART of what arrived. Backwards, it would put more
  // into stock than turned up.
  it('refuses more damaged than arrived, and says why', () => {
    expect(() => buildGatePassFields(draft({ receivedQty: '10', damagedQty: '20' }))).toThrow(
      /part of what came/,
    );
  });

  it('allows every single unit being damaged', () => {
    expect(() => buildGatePassFields(draft({ receivedQty: '10', damagedQty: '10' }))).not.toThrow();
  });

  // Decimal STRINGS on the wire: "+" concatenates and "0" === 0 is false, which
  // is why every quantity goes through qtyOf.
  it('reads decimal strings as numbers', () => {
    expect(goodQty(draft({ receivedQty: '10.5', damagedQty: '0.5' }))).toBe(10);
    expect(() => buildGatePassFields(draft({ receivedQty: '0' }))).not.toThrow();
  });

  it('never reports a negative good quantity', () => {
    expect(goodQty(draft({ receivedQty: '', damagedQty: '5' }))).toBe(0);
  });
});

describe('warning the gatekeeper a ticket is coming', () => {
  it('says nothing when the count matches and nothing is wrong', () => {
    expect(willRaiseTicket(draft({ receivedQty: '100' }), '100')).toBe(false);
  });

  it('warns on a shortage and on an overage', () => {
    expect(willRaiseTicket(draft({ receivedQty: '90' }), '100')).toBe(true);
    expect(willRaiseTicket(draft({ receivedQty: '110' }), '100')).toBe(true);
  });

  it('warns when anything is damaged, even at the right count', () => {
    expect(willRaiseTicket(draft({ receivedQty: '100', damagedQty: '5' }), '100')).toBe(true);
  });

  // Wrong item and poor quality are things only somebody standing at the pallet
  // can know, so an explicit choice always raises one.
  it('warns when a problem is chosen at the full count', () => {
    expect(willRaiseTicket(draft({ receivedQty: '100', issueKind: 'quality' }), '100')).toBe(true);
  });

  it('stays quiet while the count has not been typed yet', () => {
    expect(willRaiseTicket(draft(), '100')).toBe(false);
  });
});

/**
 * The "All arrived as ordered" button builds this draft. It exists so a
 * gatekeeper with a clean lorry does not retype a number the system already
 * knows — but it must produce a receipt indistinguishable from one typed by
 * hand, and above all it must NOT raise a goods-in ticket, or the exception
 * queue fills with deliveries that were perfectly fine and stops being read.
 */
describe('confirming a delivery as ordered', () => {
  // Mirrors confirmAsExpected: the expected figure, no damage, and whatever
  // the gatekeeper set on the crate stepper (untouched by default).
  const asExpected = (expected: string, crates?: string): GatePassDraft =>
    draft({
      receivedQty: expected,
      damagedQty: '0',
      ...(crates === undefined ? {} : { crateCount: crates }),
    });

  it('records exactly what was expected, and raises no ticket', () => {
    expect(willRaiseTicket(asExpected('90'), '90')).toBe(false);
    expect(goodQty(asExpected('90'))).toBe(90);
  });

  it('sends the same fields a hand-typed clean receipt would', () => {
    expect(buildGatePassFields(asExpected('90'))).toEqual(
      buildGatePassFields(draft({ receivedQty: '90', damagedQty: '0' })),
    );
  });

  it('keeps the crate count the gatekeeper entered', () => {
    // Crates are a real debt to the vendor; the button must not zero them.
    expect(buildGatePassFields(asExpected('90', '6')).crateCount).toBe('6');
  });

  it('still raises a ticket if the expected figure itself is short', () => {
    // The button fills from expectedQty, so a mismatch can only come from the
    // order — and that is exactly a case someone should look at.
    expect(willRaiseTicket(asExpected('90'), '100')).toBe(true);
  });

  it('handles a decimal expected quantity without drift', () => {
    expect(willRaiseTicket(asExpected('37.8'), '37.8')).toBe(false);
    expect(goodQty(asExpected('37.8'))).toBe(37.8);
  });
});
