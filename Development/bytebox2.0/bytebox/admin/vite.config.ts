import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  // Served under byteboxapp.com/admin/ in production, so asset URLs are prefixed.
  base: "/admin/",
  plugins: [react(), tailwindcss()],
  server: {
    port: 5174,
    host: true,
  },
});
