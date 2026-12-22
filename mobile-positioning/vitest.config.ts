import path from "node:path";
import { defineConfig } from "vitest/config";

const repoRoot = path.resolve(import.meta.dirname, "..");

export default defineConfig({
  resolve: {
    alias: {
      "@contracts": path.resolve(repoRoot, "contracts/ts/index.ts"),
      "@schemas": path.resolve(repoRoot, "contracts/v1"),
      "@fixtures": path.resolve(repoRoot, "fixtures"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts"],
  },
});
