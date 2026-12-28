import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

export default defineConfig({
  root: "app",
  plugins: [preact()],
  build: { outDir: "../dist", emptyOutDir: true, target: "es2022", assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  test: { root: ".", include: ["test/*.test.ts"] },
} as never);
