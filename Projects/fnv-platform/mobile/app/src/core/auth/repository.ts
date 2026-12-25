import { HttpAuthRepository } from './HttpAuthRepository';
import { MockAuthRepository } from './MockAuthRepository';
import type { AuthRepository } from './types';

/**
 * Mock auth is the default; set EXPO_PUBLIC_MOCK_AUTH=0 to hit the real API.
 */
export function createAuthRepository(): AuthRepository {
  if (process.env.EXPO_PUBLIC_MOCK_AUTH !== '0') {
    return new MockAuthRepository();
  }
  return new HttpAuthRepository();
}
