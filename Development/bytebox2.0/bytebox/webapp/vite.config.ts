import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Local development talks to the LIVE API through a dev proxy rather than
// straight from the browser. That is deliberate:
//
//   browser → localhost:5175/v1/... → vite → https://api.byteboxapp.com/v1/...
//
// Every request is same-origin from the browser's point of view, so no CORS
// preflight happens and production's ALLOWED_ORIGINS never has to learn about
// localhost. In a real deployment VITE_API_BASE is set to the API origin and
// this proxy is simply unused.
//
// The /r2 proxy does the same job for presigned upload PUTs. Those go directly
// to Cloudflare R2, which has no CORS policy configured yet (the Android app is
// not subject to CORS, so it never needed one). `changeOrigin` rewrites the Host
// header to the real R2 host, which is what the SigV4 signature covers, so the
// presigned URL stays valid through the proxy.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiTarget = env.VITE_DEV_API_TARGET || "https://api.byteboxapp.com";
  const r2Target = env.VITE_DEV_R2_TARGET || "";

  return {
    // Served from byteboxapp.com/userprofile/ in production, so every asset URL
    // is prefixed. Caddy's handle_path strips the prefix again before the file
    // lookup, exactly as it does for the admin panel.
    base: "/userprofile/",
    plugins: [react(), tailwindcss()],
    server: {
      port: 5175,
      host: true,
      proxy: {
        "/v1": {
          target: apiTarget,
          changeOrigin: true,
          secure: true,
        },
        ...(r2Target
          ? {
              "/r2": {
                target: r2Target,
                changeOrigin: true,
                secure: true,
                rewrite: (p: string) => p.replace(/^\/r2/, ""),
              },
            }
          : {}),
      },
    },
    worker: {
      format: "es",
    },
  };
});
