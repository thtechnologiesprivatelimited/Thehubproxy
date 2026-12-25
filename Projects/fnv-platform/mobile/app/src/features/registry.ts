import type { PermLevel, User } from '../core/auth/types';
import type { TranslationKey } from '../core/i18n/translations';

/**
 * Feature-registry pattern: adding a feature later = one folder under
 * src/features/<key>/ + one entry in FEATURES below.
 *
 * FEATURES order IS the home-screen tile order, and it follows the working
 * day: buy at the mandi, stock in, grade, pack, segregate per store, load the
 * trip, then handle what comes back. A tile out of that order costs the user
 * a hunt every single morning.
 */
export interface FeatureDef {
  key: string;
  /** Permission module code this feature is gated on (PUR, STK, ...). */
  module: string;
  requiredLevel: 'read' | 'write_own' | 'write';
  titleKey: TranslationKey;
  route: string;
  /**
   * Set when write_own must NOT be enough. The default is deliberate — a
   * packer with write_own on PCK should see packing and get their own rows —
   * but some screens show the whole day across everybody, and the API refuses
   * write_own for exactly that reason. Showing the tile anyway would hand
   * somebody a 403 where a screen should be.
   */
  excludeWriteOwn?: boolean;
}

export const FEATURES: FeatureDef[] = [
  { key: 'purchases', module: 'PUR', requiredLevel: 'write', titleKey: 'purchases', route: '/feature/purchases' },
  // The Gate Pass replaces Stock In: receiving is one act by whoever is at
  // goods-in, against the purchases already recorded. Stock In itself stays
  // registered but off the launcher — it is still the only way to record a
  // receipt with NO purchase behind it, and tests depend on the endpoint.
  { key: 'gatePass', module: 'STK', requiredLevel: 'write', titleKey: 'gatePass', route: '/feature/gatePass' },
  { key: 'stockCount', module: 'STK', requiredLevel: 'write', titleKey: 'stockCount', route: '/feature/stockCount' },
  // Grading stays registered (screen + route + tests) but is OFF the launcher:
  // produce is graded in the flow it is already handled — during Stock In /
  // Gate Pass and again while packing — so a separate Grading tile only
  // duplicated that and pulled packers away from the packing queue. Removing
  // the tile does not touch packing: a gate-passed item still lands in packing.
  { key: 'packing', module: 'PCK', requiredLevel: 'write_own', titleKey: 'packing', route: '/feature/packing' },
  // Segregation is no longer its own tile — it is the "Stores" tab inside
  // Dispatch, where a store is readied (packed quantities confirmed) and then
  // dispatched. The screen + route stay registered (see screens.ts) so the
  // Dispatch tab can render it. One less tile, one continuous flow.
  { key: 'dispatch', module: 'DSP', requiredLevel: 'write_own', titleKey: 'dispatch', route: '/feature/dispatch' },
  { key: 'crateReturns', module: 'CRT', requiredLevel: 'write', titleKey: 'crateReturns', route: '/feature/crateReturns' },
  // Goods coming back in. Last, because it is the end of the day — and
  // excludeWriteOwn because the queue spans every trip: a driver's write_own
  // would show the tile and then be refused by the API.
  {
    key: 'returns',
    module: 'RTV',
    requiredLevel: 'write',
    titleKey: 'returnsCheck',
    route: '/feature/returns',
    excludeWriteOwn: true,
  },
];

/**
 * write_own counts as having access: a user with write_own on a module sees
 * that module's feature even when the registry entry asks for 'write' (they
 * get a scoped view of their own records).
 */
function satisfies(
  level: PermLevel,
  required: FeatureDef['requiredLevel'],
  excludeWriteOwn = false,
): boolean {
  if (level === 'none') return false;
  if (required === 'read') return true;
  if (excludeWriteOwn) return level === 'write' || level === 'full';
  // 'write_own' and 'write' requirements: any writing level grants access.
  return level === 'write_own' || level === 'write' || level === 'full';
}

/** Scoped title for users limited to their own records. */
function resolveTitleKey(feature: FeatureDef, level: PermLevel): TranslationKey {
  if (level === 'write_own') {
    if (feature.module === 'PCK') return 'myWorkOrders';
    if (feature.module === 'DSP') return 'myTrip';
  }
  return feature.titleKey;
}

/** Features this user can open, with titles resolved for their access level. */
export function featuresFor(user: User): FeatureDef[] {
  return FEATURES.filter((feature) => {
    const level = user.permissions[feature.module] ?? 'none';
    return satisfies(level, feature.requiredLevel, feature.excludeWriteOwn);
  }).map((feature) => ({
    ...feature,
    titleKey: resolveTitleKey(feature, user.permissions[feature.module] ?? 'none'),
  }));
}

/** Title key for a single feature (used by the placeholder screens). */
export function titleKeyFor(user: User | null, featureKey: string): TranslationKey | null {
  const feature = FEATURES.find((f) => f.key === featureKey);
  if (!feature) return null;
  if (!user) return feature.titleKey;
  return resolveTitleKey(feature, user.permissions[feature.module] ?? 'none');
}
