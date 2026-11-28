import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import * as sandbox from "./sandbox";
import type { DiskSyncResult, OpenFileBuffer, WorkspaceState } from "./workspace-state";

/** Default debounce interval (ms) for coalescing `workspace:tree-updated` events. */
export const DEFAULT_TREE_DEBOUNCE_MS = 100;

const IGNORED_SEGMENTS = new Set([".git", "node_modules"]);

/** Payload emitted with `workspace:tree-updated` after Markdown files are added or removed. */
export interface WorkspaceTreeUpdatedEvent {
  /** Sorted workspace-relative forward-slash paths of all `.md` files currently in the workspace. */
  readonly files: readonly string[];
}

/** Typed event map emitted by `WorkspaceWatcher`. */
export interface WorkspaceWatcherEventMap {
  "workspace:tree-updated": [event: WorkspaceTreeUpdatedEvent];
  "file:reloaded": [buffer: OpenFileBuffer];
  "file:external-conflict": [buffer: OpenFileBuffer];
  error: [error: Error];
}

/** Options configuring a `WorkspaceWatcher`. */
export interface WorkspaceWatcherOptions {
  /**
   * Debounce duration in milliseconds for coalescing `workspace:tree-updated`
   * events on file additions and deletions. Defaults to `100`.
   */
  treeDebounceMs?: number;
}

function hasIgnoredSegment(relPath: string): boolean {
  for (const segment of relPath.split(/[\\/]/)) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (IGNORED_SEGMENTS.has(segment) || segment.startsWith(".")) {
      return true;
    }
  }
  return false;
}

function toWorkspaceRelative(workspaceRoot: string, candidatePath: string): string | null {
  const rel = path.relative(workspaceRoot, path.resolve(candidatePath));
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  return rel.split(path.sep).join("/");
}

/**
 * Watches a sandboxed `WorkspaceState` root directory for external Markdown
 * file additions, deletions, and edits, routing changes into `WorkspaceState`
 * and emitting typed workspace events.
 */
export class WorkspaceWatcher extends EventEmitter<WorkspaceWatcherEventMap> {
  readonly state: WorkspaceState;
  private readonly treeDebounceMs: number;
  private watcher: FSWatcher | null = null;
  private running = false;
  private generation = 0;
  private startPromise: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;
  private pendingStartResolve: (() => void) | null = null;
  private treeDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(state: WorkspaceState, options?: WorkspaceWatcherOptions) {
    super();
    this.state = state;
    this.treeDebounceMs = Math.max(0, options?.treeDebounceMs ?? DEFAULT_TREE_DEBOUNCE_MS);
  }

  /** Whether the underlying file watcher is currently active. */
  get isRunning(): boolean {
    return this.running;
  }

  /**
   * Starts watching `state.root` and resolves once the initial directory scan
   * has completed (`ready`). Calling `start()` while already starting or
   * running is a no-op.
   */
  async start(): Promise<void> {
    if (this.stopPromise) {
      await this.stopPromise;
    }
    if (this.running) {
      return;
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    const generation = ++this.generation;
    const root = this.state.root;

    this.startPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const finishResolve = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        this.pendingStartResolve = null;
        this.startPromise = null;
        resolve();
      };
      const finishReject = (err: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        this.pendingStartResolve = null;
        this.startPromise = null;
        reject(err);
      };

      this.pendingStartResolve = finishResolve;

      const fsWatcher = chokidar.watch(root, {
        ignoreInitial: true,
        ignored: (candidatePath, stats) => this.shouldIgnorePath(candidatePath, stats),
        ignorePermissionErrors: true,
        atomic: true,
      });
      this.watcher = fsWatcher;

      fsWatcher.on("add", (filePath) => {
        if (generation !== this.generation || !this.running) {
          return;
        }
        this.handleAdd(filePath);
      });

      fsWatcher.on("unlink", (filePath) => {
        if (generation !== this.generation || !this.running) {
          return;
        }
        this.handleUnlink(filePath);
      });

      fsWatcher.on("change", (filePath) => {
        if (generation !== this.generation || !this.running) {
          return;
        }
        this.handleChange(filePath);
      });

      fsWatcher.on("ready", () => {
        if (generation !== this.generation) {
          finishResolve();
          return;
        }
        this.running = true;
        finishResolve();
      });

      fsWatcher.on("error", (err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        if (!settled && generation === this.generation) {
          this.running = false;
          if (this.watcher === fsWatcher) {
            this.watcher = null;
          }
          void fsWatcher.close().finally(() => {
            finishReject(error);
          });
          return;
        }
        if (generation === this.generation && this.running) {
          this.emitWatcherError(error);
        }
      });
    });

    return this.startPromise;
  }

  /**
   * Stops watching, clears any pending debounce timers, and awaits
   * `watcher.close()` so no file handles remain open. Safe to call repeatedly.
   */
  async stop(): Promise<void> {
    if (this.stopPromise) {
      return this.stopPromise;
    }

    this.generation += 1;
    this.clearTreeDebounceTimer();
    this.running = false;

    const resolveStart = this.pendingStartResolve;
    this.pendingStartResolve = null;
    this.startPromise = null;

    const fsWatcher = this.watcher;
    this.watcher = null;

    const doStop = async (): Promise<void> => {
      try {
        if (fsWatcher) {
          await fsWatcher.close();
        }
      } finally {
        resolveStart?.();
        this.stopPromise = null;
      }
    };

    this.stopPromise = doStop();
    return this.stopPromise;
  }

  private shouldIgnorePath(candidatePath: string, stats?: fs.Stats): boolean {
    const resolved = path.resolve(candidatePath);
    if (resolved === this.state.root) {
      return false;
    }

    const rel = toWorkspaceRelative(this.state.root, resolved);
    if (rel === null) {
      return true;
    }

    if (hasIgnoredSegment(rel)) {
      return true;
    }

    // Prevent chokidar from following symlinks that escape the workspace root
    // or point to non-Markdown files.
    if (stats?.isSymbolicLink()) {
      try {
        const canonical = fs.realpathSync(resolved);
        if (!sandbox.isInsideRoot(this.state.root, canonical)) {
          return true;
        }
        const targetStat = fs.statSync(canonical);
        if (targetStat.isFile() && !sandbox.isMarkdownPath(canonical)) {
          return true;
        }
      } catch {
        return true;
      }
    }

    if (stats?.isFile()) {
      return !sandbox.isMarkdownPath(resolved);
    }

    return false;
  }

  private toWatchedMarkdownPath(filePath: string): string | null {
    const rel = toWorkspaceRelative(this.state.root, filePath);
    if (rel === null || hasIgnoredSegment(rel) || !sandbox.isMarkdownPath(rel)) {
      return null;
    }
    return rel;
  }

  private isActiveFilePath(relPath: string, fullPath: string): boolean {
    const active = this.state.activeFile;
    if (!active) {
      return false;
    }
    if (relPath === active.path) {
      return true;
    }
    try {
      const activeCanonical = sandbox.resolveExisting(this.state.root, active.path);
      const eventCanonical = fs.realpathSync(fullPath);
      return activeCanonical === eventCanonical;
    } catch {
      return false;
    }
  }

  private handleAdd(filePath: string): void {
    const rel = this.toWatchedMarkdownPath(filePath);
    if (rel === null) {
      return;
    }
    this.scheduleTreeUpdate();
  }

  private handleUnlink(filePath: string): void {
    const rel = this.toWatchedMarkdownPath(filePath);
    if (rel === null) {
      return;
    }
    this.scheduleTreeUpdate();
    if (this.isActiveFilePath(rel, filePath)) {
      this.syncActiveFile();
    }
  }

  private handleChange(filePath: string): void {
    const rel = this.toWatchedMarkdownPath(filePath);
    if (rel === null) {
      return;
    }
    if (this.isActiveFilePath(rel, filePath)) {
      this.syncActiveFile();
    }
  }

  private syncActiveFile(): void {
    let result: DiskSyncResult;
    try {
      result = this.state.syncActiveFileWithDisk();
    } catch (err) {
      this.emitWatcherError(err);
      return;
    }

    switch (result.status) {
      case "no_open_file":
      case "unchanged":
      case "deleted":
        break;
      case "reloaded":
        this.emit("file:reloaded", result.buffer);
        break;
      case "conflict":
        this.emit("file:external-conflict", result.buffer);
        break;
    }
  }

  private scheduleTreeUpdate(): void {
    this.clearTreeDebounceTimer();
    const generation = this.generation;
    this.treeDebounceTimer = setTimeout(() => {
      this.treeDebounceTimer = null;
      if (generation !== this.generation || !this.running) {
        return;
      }
      let files: string[];
      try {
        files = this.state.listFiles();
      } catch (err) {
        this.emitWatcherError(err);
        return;
      }
      this.emit("workspace:tree-updated", { files });
    }, this.treeDebounceMs);
  }

  private clearTreeDebounceTimer(): void {
    if (this.treeDebounceTimer !== null) {
      clearTimeout(this.treeDebounceTimer);
      this.treeDebounceTimer = null;
    }
  }

  private emitWatcherError(err: unknown): void {
    const error = err instanceof Error ? err : new Error(String(err));
    if (this.listenerCount("error") > 0) {
      this.emit("error", error);
    }
  }
}
