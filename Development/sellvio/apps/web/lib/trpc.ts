import { createTRPCClient, httpBatchLink } from "@trpc/client";
import type { AppRouter } from "@api/router";

export const trpc = createTRPCClient<AppRouter>({
  links: [
    httpBatchLink({
      url: process.env.NEXT_PUBLIC_API_URL
        ? `${process.env.NEXT_PUBLIC_API_URL}/trpc`
        : "http://localhost:8787/trpc",
    }),
  ],
});
