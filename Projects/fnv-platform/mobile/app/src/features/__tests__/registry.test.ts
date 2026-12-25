import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { User } from '../../core/auth/types';
import { featuresFor } from '../registry';

const packerUser: User = {
  id: 'u-packer-1',
  name: 'Pooja Packer',
  phone: '2222',
  role: 'packer',
  permissions: {
    PCK: 'write_own',
    BAR: 'write_own',
    ITM: 'read',
    STK: 'read',
    SEG: 'read',
  },
};

const driverUser: User = {
  id: 'u-driver-1',
  name: 'Deepak Driver',
  phone: '3333',
  role: 'driver',
  permissions: {
    DSP: 'write_own',
    RTV: 'write_own',
    CRT: 'write',
    CHN: 'read',
    SEG: 'read',
  },
};

const supervisorUser: User = {
  id: 'u-supervisor-1',
  name: 'Suresh Supervisor',
  phone: '1111',
  role: 'supervisor',
  permissions: {
    PUR: 'write',
    STK: 'write',
    GRD: 'write',
    CRT: 'write',
    PCK: 'full',
    SEG: 'full',
    ITM: 'read',
    CHN: 'read',
    VND: 'read',
    IND: 'read',
  },
};

describe('featuresFor', () => {
  it('returns only packer features with the scoped My Work Orders title', () => {
    const features = featuresFor(packerUser);
    const keys = features.map((f) => f.key);
    const titleKeys = features.map((f) => f.titleKey);

    // Segregation is no longer its own tile (it lives inside Dispatch), so a
    // packer's launcher is just packing.
    expect(keys).toEqual(['packing']);
    expect(titleKeys).toContain('myWorkOrders');
    expect(titleKeys).not.toContain('packing');
    expect(keys).not.toContain('dispatch');
    expect(keys).not.toContain('purchases');
  });

  it('returns only driver features with the scoped My Trip title', () => {
    const features = featuresFor(driverUser);
    const keys = features.map((f) => f.key);
    const titleKeys = features.map((f) => f.titleKey);

    expect(keys.sort()).toEqual(['crateReturns', 'dispatch']);
    expect(titleKeys).toContain('myTrip');
    expect(titleKeys).not.toContain('dispatch');
    expect(keys).not.toContain('purchases');
    expect(keys).not.toContain('packing');
    expect(keys).not.toContain('gatePass');
  });

  it('shows the unscoped packing title for a supervisor with full PCK access', () => {
    const features = featuresFor(supervisorUser);
    const packing = features.find((f) => f.key === 'packing');

    expect(packing?.titleKey).toBe('packing');
    // gatePass, not stockIn: receiving is now one act against the purchases
    // already recorded, and Stock In has come off the launcher. The endpoint
    // stays — it is still the only way to record a receipt with no purchase
    // behind it.
    expect(features.map((f) => f.key).sort()).toEqual(
      ['crateReturns', 'gatePass', 'packing', 'purchases', 'stockCount'].sort(),
    );
  });
});

// The gatekeeper checks returned goods back in. That queue spans every trip, so
// the API needs RTV:Write — and a Driver holds RTV:write_own, which the registry
// normally treats as enough. Left alone it would show the tile and then hand
// them a 403, which is worse than no tile at all.
describe('returns tile', () => {
  const gatekeeperUser: User = {
    id: 'u-gate-1',
    name: 'Gate Keeper',
    phone: '6666',
    role: 'gatekeeper',
    permissions: { ITM: 'read', VND: 'read', PUR: 'read', STK: 'write', RTV: 'write' },
  };

  it('is offered to the gatekeeper, who does the job', () => {
    const keys = featuresFor(gatekeeperUser).map((f) => f.key);
    expect(keys).toContain('returns');
  });

  it('is NOT offered to a driver, whose write_own the API refuses', () => {
    const keys = featuresFor(driverUser).map((f) => f.key);
    expect(keys).not.toContain('returns');
  });

  it('is offered to a supervisor once they hold RTV write', () => {
    const keys = featuresFor({
      ...supervisorUser,
      permissions: { ...supervisorUser.permissions, RTV: 'write' },
    }).map((f) => f.key);
    expect(keys).toContain('returns');
  });
});

// Every tile must have a screen behind it.
//
// The returns tile shipped in the registry while screens.ts had no entry for
// it, because the patch that was meant to add one matched the substring
// "ReturnsScreen" inside "CrateReturnsScreen" and skipped itself. The tile
// rendered; tapping it went nowhere. The two lists are edited in different
// files and drift silently, so the pairing is asserted here rather than
// remembered.
describe('registry and screens agree', () => {
  it('every feature key has a screen registered', () => {
    // Read as text rather than imported: pulling in screens.ts would load every
    // React Native screen component into a node test environment, which is a lot
    // of mocking for a question about two lists of strings.
    const root = join(__dirname, '..');
    const registrySrc = readFileSync(join(root, 'registry.ts'), 'utf8');
    const screensSrc = readFileSync(join(root, 'screens.ts'), 'utf8');
    const keys = [...registrySrc.matchAll(/key:\s*'([^']+)'/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(5); // the regex still finds them
    const missing = keys.filter((k) => !new RegExp(`\\b${k}:\\s*\\w+Screen`).test(screensSrc));
    expect(missing).toEqual([]);
  });
});
