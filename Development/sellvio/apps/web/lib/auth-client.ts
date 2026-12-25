import { createAuthClient } from "better-auth/react";

// Custom fetch with 45s timeout for Render.com cold starts
const fetchWithTimeout: typeof fetch = async (input, init) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(input, { ...init, signal: controller.signal });
    clearTimeout(timeout);
    return res;
  } catch (err) {
    clearTimeout(timeout);
    throw err;
  }
};

export const authClient = createAuthClient({
  baseURL: typeof window !== "undefined" ? window.location.origin : "http://localhost:3000",
  fetchOptions: {
    customFetchImpl: fetchWithTimeout,
  },
});

export const { signIn, signUp, signOut, useSession } = authClient;
