import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const api = "http://127.0.0.1:8080";
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: "dist", assetsInlineLimit: 0 },
  server: { port: 5173, proxy: { "/api": api, "/auth": api, "/media": api, "/eval": api } },
});
