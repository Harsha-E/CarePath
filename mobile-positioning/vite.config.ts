import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import basicSsl from "@vitejs/plugin-basic-ssl";

const repoRoot = path.resolve(import.meta.dirname, "..");

export default defineConfig({
  plugins: [react(), basicSsl()],
  resolve: {
    alias: {
      "@contracts": path.resolve(repoRoot, "contracts/ts/index.ts"),
      "@schemas": path.resolve(repoRoot, "contracts/v1"),
      "@fixtures": path.resolve(repoRoot, "fixtures"),
    },
  },
  server: {
    host: true,
    port: 5173,
    fs: {
      allow: [repoRoot],
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
