import { applyBranding, getBrandColor, getBusinessName } from '../branding';
import { colors } from '../tokens';

/**
 * FR-TEN-02: the app wears the tenant's colour. The preview tenant's
 * primary_color happens to equal the built-in default, so a live check cannot
 * tell "themed" from "not themed" — these assert the mechanism directly.
 */
describe('tenant branding', () => {
  afterEach(() => applyBranding(null));

  it('applies a tenant brand colour and name', () => {
    applyBranding({ business_name: 'Acme Fresh', primary_color: '#123456' });
    expect(getBrandColor()).toBe('#123456');
    expect(getBusinessName()).toBe('Acme Fresh');
  });

  it('accepts the 3-digit hex form', () => {
    applyBranding({ primary_color: '#abc' });
    expect(getBrandColor()).toBe('#abc');
  });

  it('falls back to the default palette for an unbranded tenant', () => {
    applyBranding({});
    expect(getBrandColor()).toBe(colors.brand);
    expect(getBusinessName()).toBeNull();
  });

  it('ignores a malformed colour rather than painting the app invalid', () => {
    for (const bad of ['red', '0F6E56', '#12345', 'javascript:x', '', 42, null]) {
      applyBranding({ primary_color: bad });
      expect(getBrandColor()).toBe(colors.brand);
    }
  });

  it('survives a missing or non-object branding payload', () => {
    applyBranding(undefined);
    expect(getBrandColor()).toBe(colors.brand);
    applyBranding(null);
    expect(getBrandColor()).toBe(colors.brand);
  });

  it('trims a padded colour so stray whitespace still themes', () => {
    applyBranding({ primary_color: '  #0A4F3E  ' });
    expect(getBrandColor()).toBe('#0A4F3E');
  });
});
