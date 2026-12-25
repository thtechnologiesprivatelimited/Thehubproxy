import { useMemo } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiClient } from './client';

/** ApiClient wired to the current session's bearer token. */
export function useApiClient(): ApiClient {
  const { accessToken } = useAuth();
  return useMemo(() => new ApiClient({ getToken: () => accessToken }), [accessToken]);
}
