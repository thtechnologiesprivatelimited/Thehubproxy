import { stepperValue } from '../Stepper';

/**
 * This exists because the whole suite was green while the packing screen showed
 * a blank where the pack count belonged.
 *
 * work_order_lines.pack_count is nullable and the API sends `*int`, but
 * contracts.ts declared `packCount: number`, so a `null` reached <Text> — which
 * React renders as nothing. The gap read as "no count yet" rather than as a
 * fault, and the first tap silently produced 1 (`null + 1 === 1` in JS), so the
 * evidence erased itself. Verified on the emulator against a real work order
 * line whose pack_count is NULL.
 */
describe('stepperValue', () => {
  // The casts are the point: these are the values TypeScript now forbids but
  // the wire can still deliver.
  const nul = null as unknown as number;
  const und = undefined as unknown as number;

  it('shows the floor rather than nothing when the value is null', () => {
    expect(stepperValue(nul, 0)).toBe(0);
  });

  it('shows the floor rather than nothing when the value is undefined', () => {
    expect(stepperValue(und, 0)).toBe(0);
  });

  it('does not treat NaN as a number to display', () => {
    expect(stepperValue(NaN, 0)).toBe(0);
  });

  it('honours a non-zero floor', () => {
    expect(stepperValue(nul, 1)).toBe(1);
  });

  it('leaves real numbers alone, including zero and negatives', () => {
    expect(stepperValue(0, 0)).toBe(0);
    expect(stepperValue(7, 0)).toBe(7);
    expect(stepperValue(-3, -10)).toBe(-3);
  });

  it('steps up from a missing value to the floor plus one, never to NaN', () => {
    // Mirrors increment(): onChange(safe + 1)
    expect(stepperValue(nul, 0) + 1).toBe(1);
    expect(Number.isNaN(stepperValue(nul, 0) + 1)).toBe(false);
  });

  it('steps down from a missing value to the floor, never below it', () => {
    // Mirrors decrement(): onChange(Math.max(min, safe - 1))
    expect(Math.max(0, stepperValue(nul, 0) - 1)).toBe(0);
  });
});
