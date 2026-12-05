import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";
export default defineConfig({
  plugins: [tailwindcss(), react()],
  publicDir: false,
  resolve: { alias: { "@": resolve(import.meta.dirname, "../src") } },
  build: { target:"esnext", outDir: "dist", assetsInlineLimit: 0 }
});
