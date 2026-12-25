import { uuid } from '../api/uuid';
import type { AuthRepository, AuthSession, PermLevel, User } from './types';

function perms(entries: Array<[string, PermLevel]>): Record<string, PermLevel> {
  return Object.fromEntries(entries);
}

const ADMIN_MODULES = [
  'ITM', 'CHN', 'VND', 'IND', 'PUR', 'STK', 'GRD', 'CRT', 'PCK', 'BAR',
  'SEG', 'DSP', 'RTV', 'INV', 'ANL', 'USR', 'TEN', 'CRM',
] as const;

const CANNED_USERS: Record<string, User> = {
  '1111': {
    id: 'u-supervisor-1',
    name: 'Suresh Supervisor',
    phone: '1111',
    role: 'supervisor',
    permissions: perms([
      ['PUR', 'write'],
      ['STK', 'write'],
      ['GRD', 'write'],
      ['CRT', 'write'],
      ['PCK', 'full'],
      ['SEG', 'full'],
      ['ITM', 'read'],
      ['CHN', 'read'],
      ['VND', 'read'],
      ['IND', 'read'],
    ]),
  },
  '2222': {
    id: 'u-packer-1',
    name: 'Pooja Packer',
    phone: '2222',
    role: 'packer',
    permissions: perms([
      ['PCK', 'write_own'],
      ['BAR', 'write_own'],
      ['ITM', 'read'],
      ['STK', 'read'],
      ['SEG', 'read'],
    ]),
  },
  '3333': {
    id: 'u-driver-1',
    name: 'Deepak Driver',
    phone: '3333',
    role: 'driver',
    permissions: perms([
      ['DSP', 'write_own'],
      ['RTV', 'write_own'],
      ['CRT', 'write'],
      ['CHN', 'read'],
      ['SEG', 'read'],
    ]),
  },
  '9999': {
    id: 'u-admin-1',
    name: 'Anita Admin',
    phone: '9999',
    role: 'admin',
    permissions: perms(ADMIN_MODULES.map((m): [string, PermLevel] => [m, 'full'])),
  },
};

export class MockAuthRepository implements AuthRepository {
  /** Tokens handed out this session, so me() can resolve one back to its user. */
  private readonly issued = new Map<string, User>();

  async login(phone: string, password: string): Promise<AuthSession> {
    if (!password) {
      throw new Error('Password is required');
    }
    const user = CANNED_USERS[phone];
    if (!user) {
      throw new Error(`Unknown phone number: ${phone}`);
    }
    const accessToken = `mock-access-${uuid()}`;
    this.issued.set(accessToken, user);
    return {
      accessToken,
      refreshToken: `mock-refresh-${uuid()}`,
      user,
    };
  }

  async me(
    accessToken: string,
  ): Promise<Pick<User, 'id' | 'name' | 'phone' | 'permissions' | 'crateTareKg'>> {
    const user = this.issued.get(accessToken);
    // A token from a previous run is unknown to this instance but is NOT
    // proof of expiry — throwing AuthExpired here would sign the user out on
    // every cold start in mock mode. A soft failure leaves the session alone.
    if (!user) throw new Error('mock: token not issued this run');
    const { id, name, phone, permissions } = user;
    return { id, name, phone, permissions };
  }

  async logout(): Promise<void> {
    // Nothing to do for the mock.
  }
}
