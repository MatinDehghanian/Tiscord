import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Dev: run `tiscord-server` on :8080 and `npm run dev` here; /api and /ws are proxied.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8080",
      "/ws": { target: "ws://127.0.0.1:8080", ws: true },
    },
  },
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});
