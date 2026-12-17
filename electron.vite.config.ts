import { cpSync, createReadStream, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import type { Plugin } from "vite";

const require = createRequire(import.meta.url);
const EXCALIDRAW_ASSET_URL_PREFIX = "/excalidraw-assets/fonts/";

function getExcalidrawFontsDir(): string {
  const entryPath = require.resolve("@excalidraw/excalidraw");
  return join(dirname(entryPath), "fonts");
}

function getFontMimeType(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".woff2":
      return "font/woff2";
    case ".woff":
      return "font/woff";
    case ".ttf":
      return "font/ttf";
    default:
      return "application/octet-stream";
  }
}

/**
 * Serves and bundles `@excalidraw/excalidraw` font files locally under
 * `excalidraw-assets/fonts/` so Electron never fetches Virgil/Excalifont over the network.
 */
function excalidrawLocalAssetsPlugin(): Plugin {
  const fontsDir = getExcalidrawFontsDir();
  const fontsDirPrefix = fontsDir.endsWith(sep) ? fontsDir : `${fontsDir}${sep}`;

  return {
    name: "saphren-excalidraw-local-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url?.split("?")[0];
        if (!rawUrl || !rawUrl.startsWith(EXCALIDRAW_ASSET_URL_PREFIX)) {
          next();
          return;
        }

        let relPath: string;
        try {
          relPath = decodeURIComponent(rawUrl.slice(EXCALIDRAW_ASSET_URL_PREFIX.length));
        } catch {
          res.statusCode = 400;
          res.end();
          return;
        }

        const candidate = resolve(fontsDir, relPath);
        if (!candidate.startsWith(fontsDirPrefix) || !existsSync(candidate)) {
          next();
          return;
        }

        const stat = statSync(candidate);
        if (!stat.isFile()) {
          next();
          return;
        }

        res.setHeader("Content-Type", getFontMimeType(candidate));
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        createReadStream(candidate).pipe(res);
      });
    },
    writeBundle(options) {
      if (!existsSync(fontsDir)) {
        return;
      }
      const outDir = options.dir ?? resolve("out/renderer");
      const targetDir = join(outDir, "excalidraw-assets", "fonts");
      cpSync(fontsDir, targetDir, { recursive: true, force: true });
    },
  };
}

export default defineConfig({
  main: {
    resolve: {
      alias: {
        "@core": resolve("src/core"),
        "@mcp": resolve("src/mcp"),
        "@shared": resolve("src/shared"),
      },
    },
  },
  preload: {
    resolve: {
      alias: {
        "@shared": resolve("src/shared"),
      },
    },
  },
  renderer: {
    resolve: {
      alias: {
        "@renderer": resolve("src/renderer/src"),
        "@shared": resolve("src/shared"),
      },
    },
    plugins: [react(), tailwindcss(), excalidrawLocalAssetsPlugin()],
  },
});
