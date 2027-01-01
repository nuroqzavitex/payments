import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // npm run dev: the page comes from Vite, and its API from make run-admin.
  server: { proxy: { "/api": "http://localhost:8086" } },
  // Our Content-Security-Policy only allows files: nothing is inlined.
  build: { assetsInlineLimit: 0 },
  test: { environment: "jsdom" },
});
