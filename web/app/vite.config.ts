import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // npm run dev: the page comes from Vite, and the API from the gateway. The
  // gateway must see one origin, as in production: changeOrigin stays off.
  server: { proxy: { "/v1": "http://localhost:8080" } },
  // Our Content-Security-Policy only allows files: nothing is inlined.
  build: { assetsInlineLimit: 0 },
  test: { environment: "jsdom" },
});
