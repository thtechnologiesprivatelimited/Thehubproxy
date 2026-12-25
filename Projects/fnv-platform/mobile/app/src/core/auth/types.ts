export type PermLevel = 'none' | 'read' | 'write_own' | 'write' | 'full';

// Gatekeeper joined the core roles when goods-in became a gate check, and this
// union was never told — so an account the server really issues could not be
// typed on the phone. Nothing branches on the string (permissions drive every
// screen), which is why it went unnoticed: it is the label under a person's name.
export type Role = 'supervisor' | 'packer' | 'driver' | 'admin' | 'gatekeeper';

export interface User {
  id: string;
  name: string;
  phone: string;
  role: Role;
  permissions: Record<string, PermLevel>;
  /**
   * Tare weight of one crate in kg, as a decimal string, from /me. The
   * stock-in screen previews the same subtraction the server performs
   * (gross − crates × tare); it cannot read asset_type_config directly
   * because that needs TEN:read, which a Supervisor does not have.
   */
  crateTareKg?: string;
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  user: User;
}

export interface AuthRepository {
  login(phone: string, password: string): Promise<AuthSession>;
  logout(): Promise<void>;
  /**
   * Re-reads the caller's live permissions. The server evaluates permissions
   * from the role table on every request, so a role edited in the admin panel
   * binds immediately server-side — but the phone's tile list comes from the
   * session it cached at login. Without this the two disagree until the user
   * signs out: a removed screen keeps its tile and 403s on every tap.
   *
   * Throws AuthExpired when the session is no longer valid (403/401).
   */
  me(accessToken: string): Promise<Pick<User, 'id' | 'name' | 'phone' | 'permissions' | 'crateTareKg'>>;
}

/** The session is gone server-side (deactivated user, or perm_v bumped). */
export class AuthExpired extends Error {
  constructor() {
    super('session expired');
    this.name = 'AuthExpired';
  }
}
