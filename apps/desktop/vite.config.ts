import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Vite builds the React renderer. Main/preload stay on tsc.
 * Why Vite: JSX + CSS modules/variables + React Fast Refresh cannot be served
 * usefully from tsc-only emit for a clickable prototype.
 */
export default defineConfig({
  root: path.join(here, "renderer"),
  plugins: [react()],
  base: "./",
  build: {
    outDir: path.join(here, "dist/renderer-ui"),
    emptyOutDir: true,
    sourcemap: true,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  preview: {
    port: 5173,
    strictPort: true,
  },
  resolve: {
    alias: {
      "@exodus/contracts": path.join(here, "../../packages/contracts/src/index.ts"),
    },
  },
});
