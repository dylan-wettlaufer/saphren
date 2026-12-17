/// <reference types="vite/client" />

import type { SaphrenApi } from "@shared/ipc";

declare global {
  interface Window {
    readonly saphren: SaphrenApi;
    EXCALIDRAW_ASSET_PATH?: string | string[];
    EXCALIDRAW_EXPORT_SOURCE?: string;
  }
}
