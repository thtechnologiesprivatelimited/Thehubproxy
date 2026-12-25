import { applyBranding } from '../ui/branding';
import { AuthExpired } from './types';
import type { AuthRepository, AuthSession, User } from './types';

/**
 * Talks to the real backend. Expects the login endpoint to return
 * `{ accessToken, refreshToken, user }` and error bodies shaped `{ error: string }`.
 */
export class HttpAuthRepository implements AuthRepository {
  constructor(
    private readonly baseUrl: string = process.env.EXPO_PUBLIC_API_BASE ?? '',
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async login(phone: string, password: string): Promise<AuthSession> {
    const res = await this.fetchFn(`${this.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, password }),
    });
    const text = await res.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    if (!res.ok) {
      const message =
        body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
          ? (body as { error: string }).error
          : `Login failed (HTTP ${res.status})`;
      throw new Error(message);
    }
    const session = body as Partial<AuthSession> | undefined;
    if (!session || !session.accessToken || !session.refreshToken || !session.user) {
      throw new Error('Malformed login response');
    }
    return session as AuthSession;
  }

  async me(
    accessToken: string,
  ): Promise<Pick<User, 'id' | 'name' | 'phone' | 'permissions' | 'crateTareKg'>> {
    const res = await this.fetchFn(`${this.baseUrl}/api/v1/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.status === 401 || res.status === 403) throw new AuthExpired();
    if (!res.ok) throw new Error(`Profile load failed (HTTP ${res.status})`);
    const body = (await res.json()) as {
      user?: Partial<User>;
      crateTareKg?: string;
      branding?: unknown;
    };
    // FR-TEN-02: /me carries the tenant's branding; apply it before any screen
    // paints so the app wears the tenant's colour, not the built-in default.
    applyBranding(body.branding);
    const user = body?.user;
    if (!user || !user.id || !user.permissions) throw new Error('Malformed profile response');
    return {
      id: user.id,
      name: user.name ?? '',
      phone: user.phone ?? '',
      permissions: user.permissions,
      ...(body.crateTareKg !== undefined ? { crateTareKg: body.crateTareKg } : {}),
    };
  }

  async logout(): Promise<void> {
    // Token invalidation endpoint comes in a later milestone; local sign-out only.
  }
}
