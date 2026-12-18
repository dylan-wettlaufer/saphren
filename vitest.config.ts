import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@core": resolve("src/core"),
      "@mcp": resolve("src/mcp"),
      "@shared": resolve("src/shared"),
    },
  },
  test: {
    environment: "node",
    include: [
      "src/core/**/*.test.ts",
      "src/mcp/**/*.test.ts",
      "src/cli/**/*.test.ts",
      "src/main/**/*.test.ts",
      "src/shared/**/*.test.ts",
      "src/renderer/src/editor/**/*.test.ts",
    ],
  },
});
