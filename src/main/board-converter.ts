import { randomUUID } from "node:crypto";
import {
  BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  type WebContents,
} from "electron";
import {
  BoardConversionError,
  type BoardConversionResult,
  type BoardConverter,
} from "@mcp/index";
import {
  IPC_CHANNELS,
  type BoardConversionInput,
  type BoardConversionRequest,
  type BoardConversionResponse,
} from "@shared/ipc";

const DEFAULT_CONVERSION_TIMEOUT_MS = 15_000;
const DEFAULT_IDLE_HIDDEN_WINDOW_MS = 60_000;

/** Configuration for `ElectronBoardConverter`. */
export interface ElectronBoardConverterOptions {
  /** Absolute path to the compiled Electron preload script. */
  readonly preloadPath: string;
  /** Loads the renderer entry with `?mode=board-converter` into a hidden fallback window. */
  readonly loadConverterWindow: (win: BrowserWindow) => Promise<void>;
  /** Maximum duration in milliseconds to wait for a single conversion response (default: 15000). */
  readonly timeoutMs?: number;
  /** Idle duration in milliseconds before destroying a hidden fallback window (default: 60000). */
  readonly idleHiddenWindowMs?: number;
}

interface PendingConversion {
  readonly webContentsId: number;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (result: BoardConversionResult) => void;
  readonly reject: (err: Error) => void;
}

interface ReadyWaiter {
  readonly webContentsId: number;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (webContents: WebContents) => void;
  readonly reject: (err: Error) => void;
}

function isValidConversionResponse(value: unknown): value is BoardConversionResponse {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.requestId !== "string" || typeof obj.ok !== "boolean") {
    return false;
  }
  if (obj.ok) {
    return (
      typeof obj.content === "string" &&
      typeof obj.elementCount === "number" &&
      typeof obj.fileCount === "number"
    );
  }
  return typeof obj.code === "string" && typeof obj.error === "string";
}

/**
 * Electron main-process `BoardConverter` that delegates Mermaid/Excalidraw conversion
 * over typed IPC to a sandboxed Chromium renderer window.
 *
 * Prefers an already-open visible renderer window (zero extra window overhead and
 * warm local fonts), and falls back to a lazy hidden sandboxed `BrowserWindow`
 * when no visible window exists (e.g., macOS with all windows closed).
 */
export class ElectronBoardConverter implements BoardConverter {
  private readonly preloadPath: string;
  private readonly loadConverterWindow: (win: BrowserWindow) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly idleHiddenWindowMs: number;

  private readonly readyWebContents = new Map<number, WebContents>();
  private readonly trackedWebContentsIds = new Set<number>();
  private readonly pending = new Map<string, PendingConversion>();
  private readonly readyWaiters: ReadyWaiter[] = [];

  private hiddenWindow: BrowserWindow | null = null;
  private hiddenWindowPromise: Promise<WebContents> | null = null;
  private hiddenIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private readonly handleConverterReady = (event: IpcMainEvent): void => {
    if (this.disposed) {
      return;
    }
    const sender = event.sender;
    if (sender.isDestroyed()) {
      return;
    }
    this.registerReadyWebContents(sender);
  };

  private readonly handleConvertResponse = (
    _event: IpcMainEvent,
    rawResponse: unknown,
  ): void => {
    if (!isValidConversionResponse(rawResponse)) {
      return;
    }
    const entry = this.pending.get(rawResponse.requestId);
    if (!entry) {
      return;
    }
    this.pending.delete(rawResponse.requestId);
    clearTimeout(entry.timer);
    this.scheduleHiddenWindowIdleCleanup();

    if (rawResponse.ok) {
      entry.resolve({
        content: rawResponse.content,
        elementCount: rawResponse.elementCount,
        fileCount: rawResponse.fileCount,
      });
      return;
    }

    entry.reject(new BoardConversionError(rawResponse.code, rawResponse.error));
  };

  constructor(options: ElectronBoardConverterOptions) {
    this.preloadPath = options.preloadPath;
    this.loadConverterWindow = options.loadConverterWindow;
    this.timeoutMs = Math.max(1000, options.timeoutMs ?? DEFAULT_CONVERSION_TIMEOUT_MS);
    this.idleHiddenWindowMs = Math.max(
      0,
      options.idleHiddenWindowMs ?? DEFAULT_IDLE_HIDDEN_WINDOW_MS,
    );

    ipcMain.on(IPC_CHANNELS.BOARD_CONVERTER_READY, this.handleConverterReady);
    ipcMain.on(IPC_CHANNELS.BOARD_CONVERT_RESPONSE, this.handleConvertResponse);
  }

  /** Returns `true` if `win` is the internal hidden fallback converter window. */
  isConverterWindow(win: BrowserWindow): boolean {
    return this.hiddenWindow !== null && win === this.hiddenWindow;
  }

  async convertToBoardJson(input: BoardConversionInput): Promise<BoardConversionResult> {
    if (this.disposed) {
      throw new BoardConversionError(
        "ConversionFailed",
        "Board converter is unavailable because the application is shutting down.",
      );
    }

    this.clearHiddenWindowIdleCleanup();
    const target = await this.acquireTargetWebContents();
    if (this.disposed || target.isDestroyed()) {
      throw new BoardConversionError(
        "ConversionFailed",
        "Renderer window became unavailable before board conversion started.",
      );
    }

    const requestId = randomUUID();
    const payload: BoardConversionRequest = {
      ...input,
      requestId,
    };

    return new Promise<BoardConversionResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(requestId)) {
          return;
        }
        this.scheduleHiddenWindowIdleCleanup();
        reject(
          new BoardConversionError(
            "ConversionFailed",
            `Board conversion timed out after ${Math.round(this.timeoutMs / 1000)}s.`,
          ),
        );
      }, this.timeoutMs);

      this.pending.set(requestId, {
        webContentsId: target.id,
        timer,
        resolve,
        reject,
      });

      try {
        target.send(IPC_CHANNELS.BOARD_CONVERT_REQUEST, payload);
      } catch (err) {
        this.pending.delete(requestId);
        clearTimeout(timer);
        this.scheduleHiddenWindowIdleCleanup();
        const detail = err instanceof Error ? err.message : String(err);
        reject(
          new BoardConversionError(
            "ConversionFailed",
            `Failed to dispatch board conversion request: ${detail}`,
          ),
        );
      }
    });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.clearHiddenWindowIdleCleanup();

    ipcMain.removeListener(IPC_CHANNELS.BOARD_CONVERTER_READY, this.handleConverterReady);
    ipcMain.removeListener(IPC_CHANNELS.BOARD_CONVERT_RESPONSE, this.handleConvertResponse);

    const shutdownError = new BoardConversionError(
      "ConversionFailed",
      "Board conversion cancelled because Saphren is shutting down.",
    );

    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(shutdownError);
    }
    this.pending.clear();

    while (this.readyWaiters.length > 0) {
      const waiter = this.readyWaiters.pop()!;
      clearTimeout(waiter.timer);
      waiter.reject(shutdownError);
    }

    this.readyWebContents.clear();
    this.trackedWebContentsIds.clear();
    this.destroyHiddenWindow();
  }

  private registerReadyWebContents(wc: WebContents): void {
    const id = wc.id;
    this.readyWebContents.set(id, wc);

    if (!this.trackedWebContentsIds.has(id)) {
      this.trackedWebContentsIds.add(id);

      const handleUnavailable = (reason: string): void => {
        this.readyWebContents.delete(id);
        this.trackedWebContentsIds.delete(id);
        this.failPendingForWebContents(id, reason);
      };

      wc.once("destroyed", () => {
        handleUnavailable("Renderer window closed during board conversion.");
      });
      wc.on("render-process-gone", () => {
        handleUnavailable("Renderer process exited during board conversion.");
      });
      wc.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
        if (!isInPlace && isMainFrame) {
          this.readyWebContents.delete(id);
          this.failPendingForWebContents(id, "Renderer navigated away during board conversion.");
        }
      });
    }

    for (let i = this.readyWaiters.length - 1; i >= 0; i -= 1) {
      const waiter = this.readyWaiters[i]!;
      if (waiter.webContentsId === id) {
        this.readyWaiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(wc);
      }
    }
  }

  private failPendingForWebContents(webContentsId: number, message: string): void {
    const error = new BoardConversionError("ConversionFailed", message);

    for (const [requestId, entry] of this.pending.entries()) {
      if (entry.webContentsId === webContentsId) {
        this.pending.delete(requestId);
        clearTimeout(entry.timer);
        entry.reject(error);
      }
    }

    for (let i = this.readyWaiters.length - 1; i >= 0; i -= 1) {
      const waiter = this.readyWaiters[i]!;
      if (waiter.webContentsId === webContentsId) {
        this.readyWaiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
    }

    this.scheduleHiddenWindowIdleCleanup();
  }

  private async acquireTargetWebContents(): Promise<WebContents> {
    // Prefer an already-ready visible app window so conversion needs no extra window.
    const allWindows = BrowserWindow.getAllWindows();
    for (const win of allWindows) {
      if (win.isDestroyed() || this.isConverterWindow(win)) {
        continue;
      }
      const ready = this.readyWebContents.get(win.webContents.id);
      if (ready && !ready.isDestroyed()) {
        return ready;
      }
    }

    // If a visible app window is currently starting up, wait for its converter listener.
    const loadingVisible = allWindows.find(
      (win) => !win.isDestroyed() && !this.isConverterWindow(win) && !win.webContents.isDestroyed(),
    );
    if (loadingVisible) {
      try {
        return await this.waitForWebContentsReady(loadingVisible.webContents);
      } catch {
        // Fall through to hidden converter window if the visible window closed before loading.
      }
    }

    return this.ensureHiddenConverterWebContents();
  }

  private waitForWebContentsReady(wc: WebContents): Promise<WebContents> {
    const existing = this.readyWebContents.get(wc.id);
    if (existing && !existing.isDestroyed()) {
      return Promise.resolve(existing);
    }
    if (wc.isDestroyed()) {
      return Promise.reject(
        new BoardConversionError("ConversionFailed", "Renderer window is closed."),
      );
    }

    return new Promise<WebContents>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.readyWaiters.findIndex((w) => w.timer === timer);
        if (idx !== -1) {
          this.readyWaiters.splice(idx, 1);
        }
        reject(
          new BoardConversionError(
            "ConversionFailed",
            "Timed out waiting for renderer board converter to initialize.",
          ),
        );
      }, this.timeoutMs);

      this.readyWaiters.push({
        webContentsId: wc.id,
        timer,
        resolve,
        reject,
      });
    });
  }

  private async ensureHiddenConverterWebContents(): Promise<WebContents> {
    if (this.disposed) {
      throw new BoardConversionError(
        "ConversionFailed",
        "Board converter is unavailable because the application is shutting down.",
      );
    }

    if (this.hiddenWindow && !this.hiddenWindow.isDestroyed()) {
      const ready = this.readyWebContents.get(this.hiddenWindow.webContents.id);
      if (ready && !ready.isDestroyed()) {
        return ready;
      }
    }

    if (this.hiddenWindowPromise) {
      return this.hiddenWindowPromise;
    }

    const launch = (async (): Promise<WebContents> => {
      const win = new BrowserWindow({
        width: 800,
        height: 600,
        show: false,
        webPreferences: {
          preload: this.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      this.hiddenWindow = win;

      win.once("closed", () => {
        if (this.hiddenWindow === win) {
          this.hiddenWindow = null;
        }
      });

      const readyPromise = this.waitForWebContentsReady(win.webContents);
      try {
        await this.loadConverterWindow(win);
        return await readyPromise;
      } catch (err) {
        if (!win.isDestroyed()) {
          win.destroy();
        }
        if (this.hiddenWindow === win) {
          this.hiddenWindow = null;
        }
        throw err instanceof BoardConversionError
          ? err
          : new BoardConversionError(
              "ConversionFailed",
              `Could not start hidden board converter window: ${
                err instanceof Error ? err.message : String(err)
              }`,
              { cause: err },
            );
      }
    })().finally(() => {
      if (this.hiddenWindowPromise === launch) {
        this.hiddenWindowPromise = null;
      }
    });

    this.hiddenWindowPromise = launch;
    return launch;
  }

  private clearHiddenWindowIdleCleanup(): void {
    if (this.hiddenIdleTimer !== null) {
      clearTimeout(this.hiddenIdleTimer);
      this.hiddenIdleTimer = null;
    }
  }

  private scheduleHiddenWindowIdleCleanup(): void {
    this.clearHiddenWindowIdleCleanup();
    if (
      this.disposed ||
      !this.hiddenWindow ||
      this.hiddenWindow.isDestroyed() ||
      this.pending.size > 0
    ) {
      return;
    }
    this.hiddenIdleTimer = setTimeout(() => {
      this.hiddenIdleTimer = null;
      if (this.pending.size === 0) {
        this.destroyHiddenWindow();
      }
    }, this.idleHiddenWindowMs);
  }

  private destroyHiddenWindow(): void {
    const win = this.hiddenWindow;
    this.hiddenWindow = null;
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
  }
}
