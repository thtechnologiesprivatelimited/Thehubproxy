import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./index.css";
import App from "./App";
import { SessionProvider } from "./lib/session";
import { SessionExpired } from "./lib/api";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // File listings change when the user acts, and every mutation invalidates
      // explicitly, so a short stale window is enough and saves a refetch storm
      // on every tab focus.
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (count, error) => !(error instanceof SessionExpired) && count < 2,
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        {/* Matches vite's `base`, so client-side routes resolve under the path
            the app is mounted at rather than the domain root. */}
        <BrowserRouter basename={import.meta.env.BASE_URL}>
          <App />
        </BrowserRouter>
      </SessionProvider>
    </QueryClientProvider>
  </StrictMode>,
);
