import {
  computeRenamedFolderRelativePath,
  computeRenamedRelativePath,
  CORE_VERSION,
  WorkspaceError,
  WorkspaceState,
  WorkspaceWatcher,
  type WorkspaceWatcherOptions,
} from "@core/index";
import {
  DEFAULT_BIND_ADDR,
  MCP_PATH,
  SaphrenMcpServer,
  type SaphrenMcpServerOptions,
} from "@mcp/index";
import {
  IPC_CHANNELS,
  type AcceptAllProposalsResult,
  type AcceptProposalOptions,
  type AcceptProposalResult,
  type AppInfo,
  type CloseActiveFileOptions,
  type CreateFileOptions,
  type CreateFileResult,
  type CreateFolderResult,
  type IpcEventChannel,
  type IpcEventPayloadMap,
  type McpStatus,
  type OpenFileBuffer,
  type OpenFileOptions,
  type PendingChange,
  type RenameFileResult,
  type RenameFolderResult,
  type SaveActiveFileOptions,
  type SaveActiveFileResult,
  type WorkspaceSnapshot,
} from "@shared/ipc";

/** Callback used by `AppController` to push typed IPC events to the renderer. */
export type IpcEventEmitter = <K extends IpcEventChannel>(
  channel: K,
  payload: IpcEventPayloadMap[K],
) => void;

/** Minimal watcher interface owned by `AppController` (defaults to `WorkspaceWatcher`). */
export type ControllerWatcher = Pick<
  WorkspaceWatcher,
  | "isRunning"
  | "start"
  | "stop"
  | "on"
  | "removeAllListeners"
  | "suppressRename"
  | "clearSuppressedRename"
  | "suppressFolderRename"
  | "clearSuppressedFolderRename"
>;

/** Minimal MCP server interface owned by `AppController` (defaults to `SaphrenMcpServer`). */
export type ControllerMcpServer = Pick<SaphrenMcpServer, "getStatus" | "start" | "stop">;

/** Configuration and injectable dependencies for `AppController`. */
export interface AppControllerOptions {
  /** Opens a native directory picker and returns the selected path, or `null` if cancelled. */
  pickFolder?: () => Promise<string | null>;
  /** Pushes typed events to any attached renderer windows. */
  emit?: IpcEventEmitter;
  /** Optional `WorkspaceWatcher` configuration (e.g., shorter debounce in tests). */
  watcherOptions?: WorkspaceWatcherOptions;
  /** Optional MCP server overrides (e.g., `{ port: 0 }` in tests). */
  mcpOptions?: Pick<SaphrenMcpServerOptions, "port" | "token">;
  /** Optional factory override for constructing a workspace watcher. */
  createWatcher?: (
    state: WorkspaceState,
    options?: WorkspaceWatcherOptions,
  ) => ControllerWatcher;
  /** Optional factory override for constructing an MCP server instance. */
  createMcpServer?: (options: SaphrenMcpServerOptions) => ControllerMcpServer;
  /** Optional callback for non-fatal background watcher errors. */
  onWatcherError?: (error: Error) => void;
}

const STOPPED_MCP_STATUS: McpStatus = {
  running: false,
  url: null,
  port: null,
  token: null,
  connectedClients: 0,
};

/**
 * Main-process application controller owning workspace state, the file watcher,
 * and the opt-in local MCP server lifecycle.
 *
 * Kept free of Electron imports so it can be unit- and integration-tested directly.
 */
export class AppController {
  private readonly pickFolderFn?: () => Promise<string | null>;
  private readonly emitFn?: IpcEventEmitter;
  private readonly watcherOptions?: WorkspaceWatcherOptions;
  private readonly mcpOptions?: Pick<SaphrenMcpServerOptions, "port" | "token">;
  private readonly createWatcherFn: (
    state: WorkspaceState,
    options?: WorkspaceWatcherOptions,
  ) => ControllerWatcher;
  private readonly createMcpServerFn: (options: SaphrenMcpServerOptions) => ControllerMcpServer;
  private readonly onWatcherError?: (error: Error) => void;

  private workspaceState: WorkspaceState | null = null;
  private watcher: ControllerWatcher | null = null;
  private mcpServer: ControllerMcpServer | null = null;

  private workspaceGeneration = 0;
  private mcpStartPromise: Promise<McpStatus> | null = null;
  private mcpStopPromise: Promise<McpStatus> | null = null;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(options: AppControllerOptions = {}) {
    this.pickFolderFn = options.pickFolder;
    this.emitFn = options.emit;
    this.watcherOptions = options.watcherOptions;
    this.mcpOptions = options.mcpOptions;
    this.createWatcherFn =
      options.createWatcher ?? ((state, opts) => new WorkspaceWatcher(state, opts));
    this.createMcpServerFn = options.createMcpServer ?? ((opts) => new SaphrenMcpServer(opts));
    this.onWatcherError = options.onWatcherError;
  }

  /** Returns basic runtime metadata for the renderer. */
  getAppInfo(): AppInfo {
    return {
      coreVersion: CORE_VERSION,
      mcpDefaultAddr: `http://${DEFAULT_BIND_ADDR}${MCP_PATH}`,
    };
  }

  /** Returns the currently active `WorkspaceState`, or `null` if no folder is open. */
  getWorkspaceState(): WorkspaceState | null {
    return this.workspaceState;
  }

  /** Returns the currently active file watcher, or `null` if no workspace is being watched. */
  getWatcher(): ControllerWatcher | null {
    return this.watcher;
  }

  /** Returns the currently active MCP server instance, or `null` when stopped. */
  getMcpServer(): ControllerMcpServer | null {
    return this.mcpServer;
  }

  /**
   * Prompts the user to select a folder via the injected dialog callback and opens it.
   * Returns `null` without disturbing the current workspace if the dialog is cancelled.
   */
  async openFolder(): Promise<WorkspaceSnapshot | null> {
    this.assertNotDisposed();
    if (!this.pickFolderFn) {
      throw new Error("Folder picker is not configured");
    }

    const selectedPath = await this.pickFolderFn();
    if (!selectedPath) {
      return null;
    }

    return this.openWorkspace(selectedPath);
  }

  /**
   * Switches the active workspace to `folderPath`, stopping any previous watcher,
   * starting a new watcher, and pushing fresh tree and empty proposal snapshots.
   */
  async openWorkspace(folderPath: string): Promise<WorkspaceSnapshot> {
    this.assertNotDisposed();

    // Validate the target root before tearing down any currently open workspace.
    const nextState = WorkspaceState.open(folderPath);
    const generation = ++this.workspaceGeneration;

    await this.stopWatcher();

    if (this.disposed) {
      throw new Error("AppController has been disposed");
    }
    if (generation !== this.workspaceGeneration) {
      const currentTree = this.workspaceState?.listTree() ?? { files: [], folders: [] };
      return {
        root: this.workspaceState?.root ?? nextState.root,
        files: currentTree.files,
        folders: currentTree.folders,
      };
    }

    this.workspaceState = nextState;

    const nextWatcher = this.createWatcherFn(nextState, this.watcherOptions);
    nextWatcher.on("workspace:tree-updated", (event) => {
      if (this.watcher !== nextWatcher || this.disposed) {
        return;
      }
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, event);
    });
    nextWatcher.on("file:reloaded", (buffer) => {
      if (this.watcher !== nextWatcher || this.disposed) {
        return;
      }
      this.emit(IPC_CHANNELS.EVENT_FILE_RELOADED, buffer);
    });
    nextWatcher.on("file:external-conflict", (buffer) => {
      if (this.watcher !== nextWatcher || this.disposed) {
        return;
      }
      this.emit(IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT, buffer);
    });
    nextWatcher.on("error", (error) => {
      if (this.watcher !== nextWatcher || this.disposed) {
        return;
      }
      this.onWatcherError?.(error);
    });

    this.watcher = nextWatcher;

    try {
      await nextWatcher.start();
    } catch (err) {
      if (this.watcher === nextWatcher) {
        this.watcher = null;
      }
      nextWatcher.removeAllListeners();
      await nextWatcher.stop().catch(() => {});
      throw err;
    }

    if (this.disposed || generation !== this.workspaceGeneration || this.watcher !== nextWatcher) {
      nextWatcher.removeAllListeners();
      await nextWatcher.stop();
      if (this.disposed) {
        throw new Error("AppController has been disposed");
      }
      const currentTree = this.workspaceState?.listTree() ?? { files: [], folders: [] };
      return {
        root: this.workspaceState?.root ?? nextState.root,
        files: currentTree.files,
        folders: currentTree.folders,
      };
    }

    const tree = nextState.listTree();
    this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
    this.emit(IPC_CHANNELS.EVENT_PROPOSALS_UPDATED, []);

    return {
      root: nextState.root,
      files: tree.files,
      folders: tree.folders,
    };
  }

  /** Lists all `.md` files in the active workspace, or `[]` when no folder is open. */
  listFiles(): string[] {
    if (!this.workspaceState) {
      return [];
    }
    return this.workspaceState.listFiles();
  }

  /** Opens a Markdown file into the active in-memory buffer. */
  openFile(relPath: string, options?: OpenFileOptions): OpenFileBuffer {
    return this.requireWorkspace().openFile(relPath, options);
  }

  /** Closes the currently active file buffer, if any. */
  closeFile(options?: CloseActiveFileOptions): void {
    if (!this.workspaceState) {
      return;
    }
    this.workspaceState.closeActiveFile(options);
  }

  /** Updates the live unsaved text of the currently open file buffer. */
  updateBuffer(content: string): OpenFileBuffer {
    const state = this.requireWorkspace();
    const active = state.activeFile;
    if (!active) {
      throw WorkspaceError.noOpenFile();
    }
    return state.updateBuffer(active.path, content);
  }

  /** Saves the active file buffer to disk with external-conflict detection. */
  saveFile(options?: SaveActiveFileOptions): SaveActiveFileResult {
    return this.requireWorkspace().saveActiveFile(options);
  }

  /** Discards unsaved edits and reloads the active file from disk. */
  reloadFileFromDisk(): OpenFileBuffer {
    return this.requireWorkspace().reloadActiveFile();
  }

  /**
   * Renames the currently active `.md` file in place within its directory,
   * suppressing self-initiated file watcher events and pushing tree and
   * migrated-proposal updates to the renderer.
   */
  renameFile(newFileName: string): RenameFileResult {
    const state = this.requireWorkspace();
    const active = state.activeFile;
    if (!active) {
      throw WorkspaceError.noOpenFile();
    }

    const oldPath = active.path;
    const expectedNewPath = computeRenamedRelativePath(oldPath, newFileName);
    const willChange = expectedNewPath !== oldPath;

    if (willChange) {
      this.watcher?.suppressRename(oldPath, expectedNewPath);
    }

    let result;
    try {
      result = state.renameActiveFile(newFileName);
    } catch (err) {
      if (willChange) {
        this.watcher?.clearSuppressedRename(oldPath, expectedNewPath);
      }
      throw err;
    }

    const tree = state.listTree();
    if (result.changed) {
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
      if (result.migratedProposal) {
        this.pushProposalsUpdated();
      }
    }

    return {
      oldPath: result.oldPath,
      buffer: result.buffer,
      files: tree.files,
      folders: tree.folders,
      migratedProposal: result.migratedProposal,
    };
  }

  /**
   * Immediately creates an empty `Untitled.md` (or `Untitled N.md`) file inside
   * `options.parentDir` (defaults to workspace root), opens it in the editor,
   * and pushes an updated tree snapshot to the renderer.
   */
  createFile(options?: CreateFileOptions): CreateFileResult {
    const state = this.requireWorkspace();
    const created = state.createUntitledFile(options?.parentDir, {
      discardDirty: options?.discardDirty,
    });
    const tree = state.listTree();
    this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
    return {
      path: created.path,
      buffer: created.buffer,
      files: tree.files,
      folders: tree.folders,
    };
  }

  /**
   * Immediately creates an empty `Untitled` (or `Untitled N`) folder inside
   * `parentDir` (defaults to workspace root) and pushes an updated tree snapshot.
   */
  createFolder(parentDir?: string): CreateFolderResult {
    const state = this.requireWorkspace();
    const created = state.createUntitledFolder(parentDir);
    const tree = state.listTree();
    this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
    return {
      path: created.path,
      files: tree.files,
      folders: tree.folders,
    };
  }

  /**
   * Renames an existing folder in place within its parent directory, suppressing
   * self-initiated file watcher events and pushing tree and migrated-proposal
   * updates to the renderer.
   */
  renameFolder(oldPath: string, newFolderName: string): RenameFolderResult {
    const state = this.requireWorkspace();
    const normalizedOld = oldPath.replace(/\\/g, "/");
    const expectedNewPath = computeRenamedFolderRelativePath(oldPath, newFolderName);
    const willChange = expectedNewPath !== normalizedOld;

    if (willChange) {
      this.watcher?.suppressFolderRename(normalizedOld, expectedNewPath);
    }

    let result;
    try {
      result = state.renameFolder(oldPath, newFolderName);
    } catch (err) {
      if (willChange) {
        this.watcher?.clearSuppressedFolderRename(normalizedOld, expectedNewPath);
      }
      throw err;
    }

    const tree = state.listTree();
    if (result.changed) {
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
      if (result.migratedProposals.length > 0) {
        this.pushProposalsUpdated();
      }
    }

    return {
      oldPath: result.oldPath,
      newPath: result.newPath,
      activeFile: result.activeFile,
      files: tree.files,
      folders: tree.folders,
      migratedProposals: result.migratedProposals,
    };
  }

  /** Lists all currently pending edit proposals in the active workspace. */
  listProposals(): PendingChange[] {
    if (!this.workspaceState) {
      return [];
    }
    return this.workspaceState.listProposals();
  }

  /** Accepts a pending proposal by ID and pushes updated proposals when resolved. */
  acceptProposal(id: string, options?: AcceptProposalOptions): AcceptProposalResult {
    const state = this.requireWorkspace();
    const result = state.acceptProposal(id, options);
    if (result.status === "accepted") {
      this.pushProposalsUpdated();
    }
    return result;
  }

  /** Rejects a pending proposal by ID and pushes the updated proposal list. */
  rejectProposal(id: string): void {
    const state = this.requireWorkspace();
    state.rejectProposal(id);
    this.pushProposalsUpdated();
  }

  /** Accepts all non-conflicting pending proposals and pushes updated proposals if any resolved. */
  acceptAllProposals(): AcceptAllProposalsResult {
    const state = this.requireWorkspace();
    const result = state.acceptAllProposals();
    if (result.accepted.length > 0) {
      this.pushProposalsUpdated();
    }
    return result;
  }

  /** Returns the current MCP server runtime status. */
  getMcpStatus(): McpStatus {
    if (!this.mcpServer) {
      return STOPPED_MCP_STATUS;
    }
    const status = this.mcpServer.getStatus();
    if (!status.running) {
      return STOPPED_MCP_STATUS;
    }
    return {
      running: true,
      url: status.url,
      port: status.port,
      token: status.token,
      connectedClients: status.connectedClients,
    };
  }

  /**
   * Starts the local Streamable HTTP MCP server on demand with a fresh Bearer token
   * (unless an explicit token was configured) and pushes `mcp:status-changed`.
   */
  async startMcp(): Promise<McpStatus> {
    this.assertNotDisposed();

    if (this.mcpStopPromise) {
      await this.mcpStopPromise;
      this.assertNotDisposed();
    }
    if (this.mcpServer?.getStatus().running) {
      return this.getMcpStatus();
    }
    if (this.mcpStartPromise) {
      return this.mcpStartPromise;
    }

    const startTask = this.startMcpInternal().finally(() => {
      if (this.mcpStartPromise === startTask) {
        this.mcpStartPromise = null;
      }
    });
    this.mcpStartPromise = startTask;
    return startTask;
  }

  /** Stops the running MCP server, closes active sessions, and pushes `mcp:status-changed`. */
  async stopMcp(): Promise<McpStatus> {
    if (this.mcpStopPromise) {
      return this.mcpStopPromise;
    }

    const stopTask = this.stopMcpInternal(true).finally(() => {
      if (this.mcpStopPromise === stopTask) {
        this.mcpStopPromise = null;
      }
    });
    this.mcpStopPromise = stopTask;
    return stopTask;
  }

  /**
   * Cleanly shuts down the active file watcher and local MCP server.
   * Safe to invoke multiple times (e.g., from Electron `before-quit`).
   */
  async dispose(): Promise<void> {
    if (this.disposePromise) {
      return this.disposePromise;
    }

    this.disposed = true;
    this.workspaceGeneration += 1;

    this.disposePromise = (async () => {
      await Promise.all([this.stopWatcher(), this.stopMcpInternal(false)]);
      this.workspaceState = null;
    })();

    return this.disposePromise;
  }

  private async startMcpInternal(): Promise<McpStatus> {
    // Instantiate a fresh server per start so each opt-in session gets a fresh Bearer token.
    const server = this.createMcpServerFn({
      getWorkspaceState: () => this.getWorkspaceState(),
      onProposalCreated: () => {
        this.pushProposalsUpdated();
      },
      onClientsChanged: () => {
        if (this.mcpServer === server && !this.disposed) {
          this.emit(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, this.getMcpStatus());
        }
      },
      port: this.mcpOptions?.port,
      token: this.mcpOptions?.token,
    });

    const rawStatus = await server.start();

    if (this.disposed) {
      await server.stop().catch(() => {});
      throw new Error("AppController has been disposed");
    }

    this.mcpServer = server;
    const status: McpStatus = {
      running: rawStatus.running,
      url: rawStatus.url,
      port: rawStatus.port,
      token: rawStatus.running ? rawStatus.token : null,
      connectedClients: rawStatus.connectedClients,
    };

    this.emit(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, status);
    return status;
  }

  private async stopMcpInternal(emitChange: boolean): Promise<McpStatus> {
    if (this.mcpStartPromise) {
      try {
        await this.mcpStartPromise;
      } catch {
        // Ignore startup failure when stopping.
      }
    }

    const server = this.mcpServer;
    this.mcpServer = null;

    if (!server) {
      return STOPPED_MCP_STATUS;
    }

    await server.stop();

    if (emitChange && !this.disposed) {
      this.emit(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, STOPPED_MCP_STATUS);
    }

    return STOPPED_MCP_STATUS;
  }

  private async stopWatcher(): Promise<void> {
    const previousWatcher = this.watcher;
    this.watcher = null;
    if (!previousWatcher) {
      return;
    }
    previousWatcher.removeAllListeners();
    await previousWatcher.stop();
  }

  private pushProposalsUpdated(): void {
    if (this.disposed) {
      return;
    }
    this.emit(IPC_CHANNELS.EVENT_PROPOSALS_UPDATED, this.listProposals());
  }

  private emit<K extends IpcEventChannel>(channel: K, payload: IpcEventPayloadMap[K]): void {
    this.emitFn?.(channel, payload);
  }

  private requireWorkspace(): WorkspaceState {
    if (!this.workspaceState) {
      throw new Error("NoWorkspaceOpen: No workspace is currently open");
    }
    return this.workspaceState;
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error("AppController has been disposed");
    }
  }
}
