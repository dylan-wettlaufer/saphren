import { chmodSync, existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, resolve } from "node:path";
import { defineConfig } from "vite";

const nodeExternals = new Set([
  ...builtinModules,
  ...builtinModules.map((mod) => `node:${mod}`),
]);

export default defineConfig({
  build: {
    target: "node20",
    outDir: resolve("out/cli"),
    emptyOutDir: true,
    minify: false,
    lib: {
      entry: resolve("src/cli/index.ts"),
      formats: ["es"],
      fileName: () => "saphren.mjs",
    },
    rollupOptions: {
      external: (id) => nodeExternals.has(id),
      output: {
        banner: "#!/usr/bin/env node",
      },
    },
  },
  plugins: [
    {
      name: "saphren-cli-executable",
      writeBundle(options) {
        const outDir = options.dir ?? resolve("out/cli");
        const binPath = join(outDir, "saphren.mjs");
        if (existsSync(binPath)) {
          chmodSync(binPath, 0o755);
        }
      },
    },
  ],
});
