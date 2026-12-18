import {
  computeMovedFolderRelativePath,
  computeMovedRelativePath,
  computeRenamedFolderRelativePath,
  computeRenamedRelativePath,
  isSameWorkspacePath,
  ProposalHistoryStore,
  toProposalHistorySummary,
  TrashStore,
  WorkspaceError,
  WorkspaceRegistry,
  WorkspaceState,
  WorkspaceWatcher,
  type AppliedAgentCreateFileResult,
  type AppliedAgentCreateFolderResult,
  type AppliedAgentDeleteResult,
  type AppliedAgentEditResult,
  type AppliedAgentMoveResult,
  type DeleteImpact,
  type ProposalHistoryRecord,
  type StagedTrashEntry,
  type WorkspaceKind,
  type WorkspaceWatcherOptions,
} from "@core/index";
import {
  DEFAULT_BIND_HOST,
  DEFAULT_BIND_PORT,
  detectMcpAgents,
  generateMcpToken,
  installMcpAgentConfig,
  isInstallableMcpAgentId,
  MCP_PATH,
  McpConfigStore,
  McpPortInUseError,
  SaphrenMcpServer,
  type BoardConverter,
  type McpAgentEnvironmentOptions,
  type McpMutationExecutor,
  type SaphrenMcpServerOptions,
} from "@mcp/index";
import {
  IPC_CHANNELS,
  type BootstrapWorkspaceResult,
  type CloseActiveFileOptions,
  type CreateFileOptions,
  type CreateFileResult,
  type CreateFolderResult,
  type CreateWorkspaceInput,
  type DeleteEntryKind,
  type DeleteEntryOptions,
  type DeleteEntryResult,
  type DeleteImpactView,
  type IpcEventChannel,
  type IpcEventPayloadMap,
  type ListProposalHistoryOptions,
  type McpAgentsSnapshot,
  type McpInstallAgentResult,
  type McpInstallableAgentId,
  type McpStatus,
  type McpStatusError,
  type MoveFileResult,
  type MoveFolderResult,
  type OpenFileBuffer,
  type OpenFileOptions,
  type ProposalHistoryEntry,
  type ProposalHistorySummary,
  type RemoveWorkspaceResult,
  type RenameFileAtPathResult,
  type RenameFileResult,
  type RenameFolderResult,
  type RestoreTrashEntryOptions,
  type RestoreTrashEntryResult,
  type RevertProposalHistoryOptions,
  type RevertProposalHistoryResult,
  type SaveActiveFileOptions,
  type SaveActiveFileResult,
  type TrashEntry,
  type WorkspaceRegistrySnapshot,
  type WorkspaceSearchOptions,
  type WorkspaceSearchResult,
  type WorkspaceSnapshot,
} from "@shared/ipc";
import type { ProposalOrigin } from "@shared/workspace-types";

const DEFAULT_AUTO_SAVE_DELAY_MS = 2000;

/** Outcome returned by `AppController.flushAutoSave`. */
export type AutoSaveFlushResult =
  | { readonly status: "noop" }
  | { readonly status: "saved"; readonly buffer: OpenFileBuffer }
  | { readonly status: "conflict"; readonly buffer: OpenFileBuffer }
  | { readonly status: "error"; readonly path: string; readonly message: string };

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
  | "suppressDelete"
  | "clearSuppressedDelete"
>;

/** Minimal local HTTP/MCP server interface owned by `AppController` (defaults to `SaphrenMcpServer`). */
export type ControllerMcpServer = Pick<
  SaphrenMcpServer,
  "getStatus" | "start" | "stop" | "setMcpEnabled"
>;

/** Configuration and injectable dependencies for `AppController`. */
export interface AppControllerOptions {
  /** Opens a native directory picker and returns the selected path, or `null` if cancelled. */
  pickFolder?: () => Promise<string | null>;
  /** Reveals a directory path in the OS file manager (Finder / Explorer). */
  revealPath?: (targetPath: string) => void | Promise<void>;
  /** Moves a sandboxed file or directory to the OS trash (`shell.trashItem`). */
  trashItem?: (targetPath: string) => Promise<void>;
  /** Optional headless workspace registry for managed workspaces and history persistence. */
  registry?: WorkspaceRegistry;
  /** Optional persistent MCP configuration store (`userData/mcp.json`). */
  mcpConfigStore?: McpConfigStore;
  /** Optional persistent per-workspace accepted proposal history store (`userData/proposal-history/`). */
  proposalHistoryStore?: ProposalHistoryStore;
  /** Optional persistent per-workspace trash store (`userData/trash/`). */
  trashStore?: TrashStore;
  /** Optional converter transforming Mermaid syntax or Excalidraw elements into `.excalidraw` JSON. */
  boardConverter?: BoardConverter;
  /** Pushes typed events to any attached renderer windows. */
  emit?: IpcEventEmitter;
  /** Optional `WorkspaceWatcher` configuration (e.g., shorter debounce in tests). */
  watcherOptions?: WorkspaceWatcherOptions;
  /** Optional MCP server overrides (e.g., `{ port: 0 }` in tests). */
  mcpOptions?: Pick<
    SaphrenMcpServerOptions,
    "port" | "token" | "bindRetryAttempts" | "bindRetryDelayMs"
  >;
  /** Optional factory override for constructing a workspace watcher. */
  createWatcher?: (
    state: WorkspaceState,
    options?: WorkspaceWatcherOptions,
  ) => ControllerWatcher;
  /** Optional factory override for constructing an MCP server instance. */
  createMcpServer?: (options: SaphrenMcpServerOptions) => ControllerMcpServer;
  /** Optional environment overrides for MCP agent config detection/install (used in tests). */
  agentEnvironment?: McpAgentEnvironmentOptions;
  /** Optional callback for non-fatal background watcher errors. */
  onWatcherError?: (error: Error) => void;
  /** Optional callback for non-fatal proposal history persistence errors. */
  onHistoryError?: (error: Error) => void;
  /** Optional callback for non-fatal trash store persistence errors. */
  onTrashError?: (error: Error) => void;
  /** Debounce delay in milliseconds before auto-saving dirty edits (defaults to 2000ms). */
  autoSaveDelayMs?: number;
}

interface ActiveWorkspaceMeta {
  readonly id: string;
  readonly name: string;
  readonly kind: WorkspaceKind;
}

/**
 * Main-process application controller owning workspace state, the file watcher,
 * and the persisted local MCP server lifecycle.
 *
 * Kept free of Electron imports so it can be unit- and integration-tested directly.
 */
export class AppController {
  private readonly pickFolderFn?: () => Promise<string | null>;
  private readonly revealPathFn?: (targetPath: string) => void | Promise<void>;
  private readonly trashItemFn?: (targetPath: string) => Promise<void>;
  private readonly registry?: WorkspaceRegistry;
  private readonly mcpConfigStore?: McpConfigStore;
  private readonly proposalHistoryStore?: ProposalHistoryStore;
  private readonly trashStore?: TrashStore;
  private readonly boardConverter?: BoardConverter;
  private readonly emitFn?: IpcEventEmitter;
  private readonly watcherOptions?: WorkspaceWatcherOptions;
  private readonly mcpOptions?: Pick<
    SaphrenMcpServerOptions,
    "port" | "token" | "bindRetryAttempts" | "bindRetryDelayMs"
  >;
  private readonly createWatcherFn: (
    state: WorkspaceState,
    options?: WorkspaceWatcherOptions,
  ) => ControllerWatcher;
  private readonly createMcpServerFn: (options: SaphrenMcpServerOptions) => ControllerMcpServer;
  private readonly agentEnvironment?: McpAgentEnvironmentOptions;
  private readonly onWatcherError?: (error: Error) => void;
  private readonly onHistoryError?: (error: Error) => void;
  private readonly onTrashError?: (error: Error) => void;
  private readonly autoSaveDelayMs: number;

  private workspaceState: WorkspaceState | null = null;
  private activeWorkspaceMeta: ActiveWorkspaceMeta | null = null;
  private watcher: ControllerWatcher | null = null;
  private autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private mcpServer: ControllerMcpServer | null = null;
  private pendingMcpServer: ControllerMcpServer | null = null;
  private mcpError: McpStatusError | null = null;
  private inMemoryMcpEnabled = false;
  private desiredMcpEnabled = false;
  private mcpShuttingDown = false;
  private inMemoryMcpToken: string | null = null;

  private workspaceGeneration = 0;
  private hasBootstrapped = false;
  private bootstrapPromise: Promise<BootstrapWorkspaceResult> | null = null;
  private mcpStartPromise: Promise<McpStatus> | null = null;
  private mcpStopPromise: Promise<McpStatus> | null = null;
  private mcpRegeneratePromise: Promise<McpStatus> | null = null;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(options: AppControllerOptions = {}) {
    this.pickFolderFn = options.pickFolder;
    this.revealPathFn = options.revealPath;
    this.trashItemFn = options.trashItem;
    this.registry = options.registry;
    this.mcpConfigStore = options.mcpConfigStore;
    this.proposalHistoryStore = options.proposalHistoryStore;
    this.trashStore = options.trashStore;
    this.boardConverter = options.boardConverter;
    this.emitFn = options.emit;
    this.watcherOptions = options.watcherOptions;
    this.mcpOptions = options.mcpOptions;
    this.createWatcherFn =
      options.createWatcher ?? ((state, opts) => new WorkspaceWatcher(state, opts));
    this.createMcpServerFn = options.createMcpServer ?? ((opts) => new SaphrenMcpServer(opts));
    this.agentEnvironment = options.agentEnvironment;
    this.onWatcherError = options.onWatcherError;
    this.onHistoryError = options.onHistoryError;
    this.onTrashError = options.onTrashError;
    this.autoSaveDelayMs = Math.max(0, options.autoSaveDelayMs ?? DEFAULT_AUTO_SAVE_DELAY_MS);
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
   * Bootstraps the initial workspace on app startup (or restores current live state
   * if the renderer reloaded while main kept running). Deduplicates concurrent calls.
   */
  async bootstrapWorkspace(): Promise<BootstrapWorkspaceResult> {
    this.assertNotDisposed();

    if (!this.registry) {
      return {
        workspace: this.currentSnapshot(),
        openFile: this.workspaceState?.activeFile ?? null,
        registry: this.getRegistrySnapshot(),
        notice: null,
      };
    }

    if (this.bootstrapPromise) {
      return this.bootstrapPromise;
    }

    if (this.hasBootstrapped) {
      return {
        workspace: this.currentSnapshot(),
        openFile: this.workspaceState?.activeFile ?? null,
        registry: this.getRegistrySnapshot(),
        notice: null,
      };
    }

    const task = this.bootstrapWorkspaceInternal().finally(() => {
      if (this.bootstrapPromise === task) {
        this.bootstrapPromise = null;
      }
    });
    this.bootstrapPromise = task;
    return task;
  }

  /** Lists all registered workspaces with live on-disk existence status re-verified. */
  listWorkspaces(): WorkspaceRegistrySnapshot {
    return this.getRegistrySnapshot();
  }

  /** Searches `.md` files in the active workspace (including live unsaved buffer edits). */
  searchWorkspace(query: string, options?: WorkspaceSearchOptions): WorkspaceSearchResult {
    this.assertNotDisposed();
    if (!this.workspaceState || typeof query !== "string" || query.length === 0) {
      return { matches: [], truncated: false, totalFilesMatched: 0 };
    }
    return this.workspaceState.searchWorkspace(query, options);
  }

  /** Prompts the user to pick a directory via the injected OS dialog without opening it. */
  async pickFolder(): Promise<string | null> {
    this.assertNotDisposed();
    if (!this.pickFolderFn) {
      throw new Error("Folder picker is not configured");
    }
    return this.pickFolderFn();
  }

  /**
   * Prompts the user to select a folder via the injected dialog callback and opens it.
   * Returns `null` without disturbing the current workspace if the dialog is cancelled.
   */
  async openFolder(): Promise<WorkspaceSnapshot | null> {
    const selectedPath = await this.pickFolder();
    if (!selectedPath) {
      return null;
    }

    return this.openFolderPath(selectedPath);
  }

  /**
   * Opens an existing local folder path, deduplicating against already-registered
   * workspaces when a registry is configured. No-ops cleanly if already active.
   */
  async openFolderPath(folderPath: string): Promise<WorkspaceSnapshot> {
    this.assertNotDisposed();

    if (this.workspaceState && isSameWorkspacePath(this.workspaceState.root, folderPath)) {
      return this.currentSnapshot()!;
    }

    if (!this.registry) {
      return this.openWorkspace(folderPath);
    }

    const { entry } = this.registry.registerFolder(folderPath);
    const snapshot = await this.mountWorkspace(
      entry.path,
      {
        id: entry.id,
        name: entry.name,
        kind: entry.kind,
      },
      entry.lastOpenFile ?? null,
    );
    this.pushWorkspacesUpdated();
    return snapshot;
  }

  /**
   * Creates a new empty Saphren-managed workspace directory, registers it,
   * and switches the active workspace to it.
   */
  async createWorkspace(input: CreateWorkspaceInput): Promise<WorkspaceSnapshot> {
    this.assertNotDisposed();
    const registry = this.requireRegistry();

    const { entry } = registry.createManagedWorkspace(input.name, input.parentDir);
    const snapshot = await this.mountWorkspace(entry.path, {
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
    });
    this.pushWorkspacesUpdated();
    return snapshot;
  }

  /**
   * Switches the active workspace to registered entry `id`.
   * Returns the current snapshot immediately without teardown if `id` is already active.
   */
  async switchWorkspace(id: string): Promise<WorkspaceSnapshot> {
    this.assertNotDisposed();
    const registry = this.requireRegistry();

    if (this.activeWorkspaceMeta?.id === id && this.workspaceState !== null) {
      return this.currentSnapshot()!;
    }

    let entry;
    try {
      entry = registry.activateWorkspace(id).entry;
    } catch (err) {
      // Refresh registry state so missing folders immediately reflect as unavailable in the UI.
      this.pushWorkspacesUpdated();
      throw err;
    }

    const snapshot = await this.mountWorkspace(
      entry.path,
      {
        id: entry.id,
        name: entry.name,
        kind: entry.kind,
      },
      entry.lastOpenFile ?? null,
    );
    this.pushWorkspacesUpdated();
    return snapshot;
  }

  /**
   * Removes workspace `id` from the registry without deleting files on disk.
   * When removing the active workspace, stops the watcher, clears active MCP state,
   * and falls back to the next valid workspace (or empty state if none remain).
   */
  async removeWorkspace(id: string): Promise<RemoveWorkspaceResult> {
    this.assertNotDisposed();
    const registry = this.requireRegistry();

    const currentActiveId = this.activeWorkspaceMeta?.id ?? null;
    const removal = registry.removeWorkspace(id, currentActiveId);

    if (!removal.removed) {
      return {
        removedId: id,
        wasActive: false,
        activeWorkspace: this.currentSnapshot(),
        registry: removal.snapshot,
        notice: null,
      };
    }

    this.deleteWorkspaceHistoryBestEffort(removal.removed.path);
    this.deleteWorkspaceTrashBestEffort(removal.removed.path);

    let notice: string | null = null;
    if (removal.wasActive) {
      await this.teardownActiveWorkspace();

      if (removal.nextValid) {
        try {
          await this.mountWorkspace(
            removal.nextValid.path,
            {
              id: removal.nextValid.id,
              name: removal.nextValid.name,
              kind: removal.nextValid.kind,
            },
            removal.nextValid.lastOpenFile ?? null,
          );
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          notice = `Could not open workspace "${removal.nextValid.name}": ${detail}`;
          this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, { files: [], folders: [], fileNodes: [] });
          this.emit(IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED, []);
          this.emit(IPC_CHANNELS.EVENT_TRASH_UPDATED, []);
        }
      } else {
        this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, { files: [], folders: [], fileNodes: [] });
        this.emit(IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED, []);
        this.emit(IPC_CHANNELS.EVENT_TRASH_UPDATED, []);
      }
    }

    const snapshot = this.getRegistrySnapshot();
    this.emit(IPC_CHANNELS.EVENT_WORKSPACES_UPDATED, snapshot);

    return {
      removedId: id,
      wasActive: removal.wasActive,
      activeWorkspace: this.currentSnapshot(),
      registry: snapshot,
      notice,
    };
  }

  /** Reveals a registered workspace folder in the OS file manager by its trusted registry ID. */
  async revealWorkspace(id: string): Promise<boolean> {
    this.assertNotDisposed();
    const registry = this.requireRegistry();
    const entry = registry.getWorkspace(id);
    if (!entry || !entry.exists) {
      this.pushWorkspacesUpdated();
      return false;
    }
    if (!this.revealPathFn) {
      return false;
    }
    await this.revealPathFn(entry.path);
    return true;
  }

  /**
   * Switches the active workspace to `folderPath`, stopping any previous watcher,
   * starting a new watcher, and pushing fresh tree and empty proposal snapshots.
   */
  async openWorkspace(folderPath: string): Promise<WorkspaceSnapshot> {
    this.assertNotDisposed();
    return this.mountWorkspace(folderPath);
  }

  private async bootstrapWorkspaceInternal(): Promise<BootstrapWorkspaceResult> {
    const registry = this.requireRegistry();
    const plan = registry.bootstrap();

    let workspace: WorkspaceSnapshot | null = null;
    let openFile: OpenFileBuffer | null = null;
    let notice = plan.notice;

    if (plan.target) {
      try {
        workspace = await this.mountWorkspace(
          plan.target.path,
          {
            id: plan.target.id,
            name: plan.target.name,
            kind: plan.target.kind,
          },
          plan.openInitialFile,
        );
        openFile = workspace.openFile ?? null;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        notice = notice ?? `Could not open workspace "${plan.target.name}": ${detail}`;
      }
    }

    this.hasBootstrapped = true;

    const snapshot = this.getRegistrySnapshot();
    this.emit(IPC_CHANNELS.EVENT_WORKSPACES_UPDATED, snapshot);

    return {
      workspace,
      openFile,
      registry: snapshot,
      notice,
    };
  }

  private async mountWorkspace(
    folderPath: string,
    meta?: ActiveWorkspaceMeta,
    restoreFilePath?: string | null,
  ): Promise<WorkspaceSnapshot> {
    // Validate the target root before tearing down any currently open workspace.
    const nextState = WorkspaceState.open(folderPath);
    const generation = ++this.workspaceGeneration;

    // Clear active state before awaiting watcher teardown so in-flight MCP calls
    // receive NoWorkspaceOpen rather than reading or proposing against stale state.
    this.clearAutoSaveTimer();
    this.workspaceState = null;
    this.activeWorkspaceMeta = null;
    await this.stopWatcher();

    if (this.disposed) {
      throw new Error("AppController has been disposed");
    }
    if (generation !== this.workspaceGeneration) {
      return (
        this.currentSnapshot() ?? {
          ...(meta ? { id: meta.id, name: meta.name, kind: meta.kind } : {}),
          root: nextState.root,
          files: [],
          folders: [],
          fileNodes: [],
        }
      );
    }

    const nextWatcher = this.createWatcherFn(nextState, this.watcherOptions);
    nextWatcher.on("workspace:tree-updated", (event) => {
      if (this.watcher !== nextWatcher || this.disposed) {
        return;
      }
      if (!this.workspaceState?.activeFile) {
        this.clearAutoSaveTimer();
        try {
          this.persistActiveFile(null);
        } catch {
          // Best-effort sync when an externally deleted active file closes.
        }
      }
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, event);
    });
    nextWatcher.on("file:reloaded", (buffer) => {
      if (this.watcher !== nextWatcher || this.disposed) {
        return;
      }
      this.clearAutoSaveTimer();
      this.emit(IPC_CHANNELS.EVENT_FILE_RELOADED, buffer);
    });
    nextWatcher.on("file:external-conflict", (buffer) => {
      if (this.watcher !== nextWatcher || this.disposed) {
        return;
      }
      this.clearAutoSaveTimer();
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
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, { files: [], folders: [], fileNodes: [] });
      this.emit(IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED, []);
      this.emit(IPC_CHANNELS.EVENT_TRASH_UPDATED, []);
      throw err;
    }

    if (this.disposed || generation !== this.workspaceGeneration || this.watcher !== nextWatcher) {
      nextWatcher.removeAllListeners();
      await nextWatcher.stop();
      if (this.disposed) {
        throw new Error("AppController has been disposed");
      }
      return (
        this.currentSnapshot() ?? {
          ...(meta ? { id: meta.id, name: meta.name, kind: meta.kind } : {}),
          root: nextState.root,
          files: [],
          folders: [],
          fileNodes: [],
        }
      );
    }

    this.workspaceState = nextState;
    this.activeWorkspaceMeta = meta ?? null;

    const restoredFile = this.tryRestoreLastOpenFile(restoreFilePath ?? null);

    const tree = nextState.listTree();
    this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
    this.emit(
      IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED,
      this.listProposalHistoryBestEffort(nextState.root),
    );
    this.emit(IPC_CHANNELS.EVENT_TRASH_UPDATED, this.listTrashBestEffort(nextState.root));

    return {
      ...(meta ? { id: meta.id, name: meta.name, kind: meta.kind } : {}),
      root: nextState.root,
      files: tree.files,
      folders: tree.folders,
      fileNodes: tree.fileNodes,
      ...(restoredFile ? { openFile: restoredFile } : {}),
    };
  }

  private tryRestoreLastOpenFile(relPath: string | null): OpenFileBuffer | null {
    if (!relPath || !this.workspaceState) {
      return null;
    }
    try {
      const opened = this.workspaceState.openFile(relPath);
      this.persistActiveFile(opened.path);
      return opened;
    } catch {
      // Silently clear stale or invalid remembered paths and open the workspace empty.
      try {
        this.persistActiveFile(null);
      } catch {
        // Best-effort registry cleanup on missing-file fallback.
      }
      return null;
    }
  }

  private persistActiveFile(relPath: string | null): void {
    if (!this.registry || !this.activeWorkspaceMeta) {
      return;
    }
    this.registry.setLastOpenFile(this.activeWorkspaceMeta.id, relPath);
  }

  private async teardownActiveWorkspace(): Promise<void> {
    this.clearAutoSaveTimer();
    this.workspaceGeneration += 1;
    this.workspaceState = null;
    this.activeWorkspaceMeta = null;
    await this.stopWatcher();
  }

  private currentSnapshot(): WorkspaceSnapshot | null {
    if (!this.workspaceState) {
      return null;
    }
    const meta = this.activeWorkspaceMeta;
    const tree = this.workspaceState.listTree();
    const activeFile = this.workspaceState.activeFile;
    return {
      ...(meta ? { id: meta.id, name: meta.name, kind: meta.kind } : {}),
      root: this.workspaceState.root,
      files: tree.files,
      folders: tree.folders,
      fileNodes: tree.fileNodes,
      ...(activeFile ? { openFile: activeFile } : {}),
    };
  }

  private getRegistrySnapshot(): WorkspaceRegistrySnapshot {
    if (!this.registry) {
      return {
        workspaces: [],
        activeWorkspaceId: null,
        defaultWorkspacesDir: "",
      };
    }
    return this.registry.listWorkspaces(this.activeWorkspaceMeta?.id ?? null);
  }

  private pushWorkspacesUpdated(): void {
    if (this.disposed || !this.registry) {
      return;
    }
    this.emit(IPC_CHANNELS.EVENT_WORKSPACES_UPDATED, this.getRegistrySnapshot());
  }

  private requireRegistry(): WorkspaceRegistry {
    if (!this.registry) {
      throw new Error("WorkspaceRegistry is not configured");
    }
    return this.registry;
  }

  /** Opens a Markdown file into the active in-memory buffer. */
  openFile(relPath: string, options?: OpenFileOptions): OpenFileBuffer {
    const state = this.requireWorkspace();
    const previousPath = state.activeFile?.path ?? null;
    const opened = state.openFile(relPath, options);
    if (opened.path !== previousPath || !opened.isDirty) {
      this.clearAutoSaveTimer();
    }
    this.persistActiveFile(opened.path);
    return opened;
  }

  /** Closes the currently active file buffer, if any. */
  closeFile(options?: CloseActiveFileOptions): void {
    if (!this.workspaceState) {
      return;
    }
    this.workspaceState.closeActiveFile(options);
    this.clearAutoSaveTimer();
    this.persistActiveFile(null);
  }

  /** Updates the live unsaved text of the currently open file buffer. */
  updateBuffer(content: string): OpenFileBuffer {
    const state = this.requireWorkspace();
    const active = state.activeFile;
    if (!active) {
      throw WorkspaceError.noOpenFile();
    }
    const updated = state.updateBuffer(active.path, content);
    if (updated.isDirty && !updated.hasExternalConflict) {
      this.scheduleAutoSave();
    } else {
      this.clearAutoSaveTimer();
    }
    return updated;
  }

  /** Saves the active file buffer to disk with external-conflict detection. */
  saveFile(options?: SaveActiveFileOptions): SaveActiveFileResult {
    this.clearAutoSaveTimer();
    return this.requireWorkspace().saveActiveFile(options);
  }

  /**
   * Immediately flushes any pending auto-save for the active dirty buffer without
   * force-overwriting external disk conflicts. Emits `file:auto-saved`,
   * `file:external-conflict`, or `file:auto-save-error` when a save is attempted.
   */
  flushAutoSave(): AutoSaveFlushResult {
    this.clearAutoSaveTimer();
    if (this.disposed || !this.workspaceState) {
      return { status: "noop" };
    }
    const active = this.workspaceState.activeFile;
    if (!active || !active.isDirty) {
      return { status: "noop" };
    }
    if (active.hasExternalConflict) {
      return { status: "conflict", buffer: active };
    }

    try {
      const result = this.workspaceState.saveActiveFile();
      if (result.status === "saved") {
        this.emit(IPC_CHANNELS.EVENT_FILE_AUTO_SAVED, result.buffer);
        return { status: "saved", buffer: result.buffer };
      }
      this.emit(IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT, result.buffer);
      return { status: "conflict", buffer: result.buffer };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emit(IPC_CHANNELS.EVENT_FILE_AUTO_SAVE_ERROR, {
        path: active.path,
        message,
      });
      return { status: "error", path: active.path, message };
    }
  }

  /** Discards unsaved edits and reloads the active file from disk. */
  reloadFileFromDisk(): OpenFileBuffer {
    const reloaded = this.requireWorkspace().reloadActiveFile();
    this.clearAutoSaveTimer();
    return reloaded;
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
      this.persistActiveFile(result.buffer.path);
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
    }

    return {
      oldPath: result.oldPath,
      buffer: result.buffer,
      files: tree.files,
      folders: tree.folders,
      fileNodes: tree.fileNodes,
    };
  }

  /**
   * Renames any existing `.md` file in place within its directory (active or inactive),
   * suppressing self-initiated watcher events and preserving any dirty active buffer.
   */
  renameFileAtPath(oldPath: string, newFileName: string): RenameFileAtPathResult {
    const state = this.requireWorkspace();
    const normalizedOld = oldPath.replace(/\\/g, "/");
    const expectedNewPath = computeRenamedRelativePath(oldPath, newFileName);
    const willChange = expectedNewPath !== normalizedOld;

    if (willChange) {
      this.watcher?.suppressRename(normalizedOld, expectedNewPath);
    }

    let result;
    try {
      result = state.renameFile(oldPath, newFileName);
    } catch (err) {
      if (willChange) {
        this.watcher?.clearSuppressedRename(normalizedOld, expectedNewPath);
      }
      throw err;
    }

    if (!result.changed && willChange) {
      this.watcher?.clearSuppressedRename(normalizedOld, expectedNewPath);
    }

    const tree = state.listTree();
    if (result.changed) {
      if (result.activeFile) {
        this.persistActiveFile(result.activeFile.path);
      }
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
    }

    return {
      oldPath: result.oldPath,
      newPath: result.newPath,
      activeFile: result.activeFile,
      files: tree.files,
      folders: tree.folders,
      fileNodes: tree.fileNodes,
      changed: result.changed,
    };
  }

  /** Reveals a sandboxed `.md` file or directory in the OS file manager. */
  async revealEntry(relPath: string, kind: DeleteEntryKind): Promise<boolean> {
    this.assertNotDisposed();
    if (!this.workspaceState || !this.revealPathFn) {
      return false;
    }
    const target = this.workspaceState.workspace.resolveEntryTarget(relPath, kind);
    await this.revealPathFn(target.targetPath);
    return true;
  }

  /**
   * Immediately creates a new untitled note (`Untitled.md`) or board (`Untitled.excalidraw`)
   * inside `options.parentDir` (defaults to workspace root), opens it, and pushes an
   * updated tree snapshot to the renderer.
   */
  createFile(options?: CreateFileOptions): CreateFileResult {
    const state = this.requireWorkspace();
    const created = state.createUntitledFile(options?.parentDir, {
      kind: options?.kind,
      discardDirty: options?.discardDirty,
    });
    this.clearAutoSaveTimer();
    this.persistActiveFile(created.path);
    const tree = state.listTree();
    this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
    return {
      path: created.path,
      buffer: created.buffer,
      files: tree.files,
      folders: tree.folders,
      fileNodes: tree.fileNodes,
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
      fileNodes: tree.fileNodes,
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
      if (result.activeFile) {
        this.persistActiveFile(result.activeFile.path);
      }
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
    }

    return {
      oldPath: result.oldPath,
      newPath: result.newPath,
      activeFile: result.activeFile,
      files: tree.files,
      folders: tree.folders,
      fileNodes: tree.fileNodes,
    };
  }

  /**
   * Moves an existing `.md` file into `destParentDir` (`""` for workspace root),
   * suppressing self-initiated file watcher events and pushing tree updates.
   */
  moveFile(oldPath: string, destParentDir = ""): MoveFileResult {
    const state = this.requireWorkspace();
    const normalizedOld = oldPath.replace(/\\/g, "/");
    const expectedNewPath = computeMovedRelativePath(oldPath, destParentDir);
    const willChange = expectedNewPath !== normalizedOld;

    if (willChange) {
      this.watcher?.suppressRename(normalizedOld, expectedNewPath);
    }

    let result;
    try {
      result = state.moveFile(oldPath, destParentDir);
    } catch (err) {
      if (willChange) {
        this.watcher?.clearSuppressedRename(normalizedOld, expectedNewPath);
      }
      throw err;
    }

    if (!result.changed && willChange) {
      this.watcher?.clearSuppressedRename(normalizedOld, expectedNewPath);
    }

    const tree = state.listTree();
    if (result.changed) {
      if (result.activeFile) {
        this.persistActiveFile(result.activeFile.path);
      }
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
    }

    return {
      oldPath: result.oldPath,
      newPath: result.newPath,
      activeFile: result.activeFile,
      files: tree.files,
      folders: tree.folders,
      fileNodes: tree.fileNodes,
      changed: result.changed,
    };
  }

  /**
   * Moves an existing folder into `destParentDir` (`""` for workspace root),
   * suppressing self-initiated file watcher events and pushing tree updates.
   */
  moveFolder(oldPath: string, destParentDir = ""): MoveFolderResult {
    const state = this.requireWorkspace();
    const normalizedOld = oldPath.replace(/\\/g, "/");
    const expectedNewPath = computeMovedFolderRelativePath(oldPath, destParentDir);
    const willChange = expectedNewPath !== normalizedOld;

    if (willChange) {
      this.watcher?.suppressFolderRename(normalizedOld, expectedNewPath);
    }

    let result;
    try {
      result = state.moveFolder(oldPath, destParentDir);
    } catch (err) {
      if (willChange) {
        this.watcher?.clearSuppressedFolderRename(normalizedOld, expectedNewPath);
      }
      throw err;
    }

    if (!result.changed && willChange) {
      this.watcher?.clearSuppressedFolderRename(normalizedOld, expectedNewPath);
    }

    const tree = state.listTree();
    if (result.changed) {
      if (result.activeFile) {
        this.persistActiveFile(result.activeFile.path);
      }
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
    }

    return {
      oldPath: result.oldPath,
      newPath: result.newPath,
      activeFile: result.activeFile,
      files: tree.files,
      folders: tree.folders,
      fileNodes: tree.fileNodes,
      changed: result.changed,
    };
  }

  /** Inspects whether trashing a file or folder affects unsaved edits. */
  inspectDelete(relPath: string, kind: DeleteEntryKind): DeleteImpactView {
    const state = this.requireWorkspace();
    return toDeleteImpactView(state.inspectDelete(relPath, kind));
  }

  /**
   * Moves a sandboxed file or folder to the OS trash via the injected `trashItem` handler.
   *
   * When unsaved edits are affected and `options.allowDirty` is not `true`, returns
   * `{ status: "confirm_required", impact }` without touching disk.
   */
  async deleteEntry(
    relPath: string,
    kind: DeleteEntryKind,
    options?: DeleteEntryOptions,
  ): Promise<DeleteEntryResult> {
    this.assertNotDisposed();
    const state = this.requireWorkspace();
    const impact = state.inspectDelete(relPath, kind);

    if (impact.hasUnsavedChanges && !options?.allowDirty) {
      return {
        status: "confirm_required",
        impact: toDeleteImpactView(impact),
      };
    }

    const { stale } = await this.trashImpactEntry(state, impact);

    // If workspace switched or controller was disposed mid-trash, avoid mutating stale state.
    if (stale) {
      return {
        status: "deleted",
        deletedPath: impact.path,
        kind,
        closedActiveFile: false,
        files: [],
        folders: [],
        fileNodes: [],
      };
    }

    const applied = state.applyDeleted(impact.path, kind, impact.canonicalPath);
    if (applied.closedActiveFile) {
      this.clearAutoSaveTimer();
      this.persistActiveFile(null);
    }
    const tree = state.listTree();
    this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);

    return {
      status: "deleted",
      deletedPath: applied.deletedPath,
      kind: applied.kind,
      closedActiveFile: applied.closedActiveFile,
      files: tree.files,
      folders: tree.folders,
      fileNodes: tree.fileNodes,
    };
  }

  /** Lists recently deleted items in Saphren's trash for the active workspace, newest first. */
  listTrash(): TrashEntry[] {
    if (!this.workspaceState || !this.trashStore) {
      return [];
    }
    return this.trashStore.list(this.workspaceState.root);
  }

  /** Restores a trashed file or folder back into the active workspace and notifies the renderer. */
  restoreTrashEntry(
    id: string,
    options?: RestoreTrashEntryOptions,
  ): RestoreTrashEntryResult {
    this.assertNotDisposed();
    const state = this.requireWorkspace();
    if (!this.trashStore) {
      throw new Error("Trash store is not configured");
    }

    const outcome = this.trashStore.restore(state.workspace, id, options);
    if (outcome.status === "conflict") {
      return outcome;
    }

    const tree = state.listTree();
    this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, tree);
    this.emit(IPC_CHANNELS.EVENT_TRASH_UPDATED, outcome.items);

    return {
      status: "restored",
      id: outcome.id,
      originalPath: outcome.originalPath,
      restoredPath: outcome.restoredPath,
      kind: outcome.kind,
      files: tree.files,
      folders: tree.folders,
      fileNodes: tree.fileNodes,
      items: outcome.items,
    };
  }

  /** Permanently deletes a single item from the active workspace's trash and notifies the renderer. */
  deleteTrashEntryPermanently(id: string): TrashEntry[] {
    this.assertNotDisposed();
    if (!this.workspaceState || !this.trashStore) {
      return [];
    }
    const items = this.trashStore.deletePermanently(this.workspaceState.root, id);
    this.emit(IPC_CHANNELS.EVENT_TRASH_UPDATED, items);
    return items;
  }

  /** Permanently deletes all trashed items for the active workspace and notifies the renderer. */
  emptyTrash(): void {
    this.assertNotDisposed();
    if (!this.workspaceState || !this.trashStore) {
      return;
    }
    this.trashStore.empty(this.workspaceState.root);
    this.emit(IPC_CHANNELS.EVENT_TRASH_UPDATED, []);
  }

  private createMcpMutationExecutor(): McpMutationExecutor {
    return {
      applyEdit: (params) => this.applyAgentEdit(params),
      applyCreateFile: (params) => this.applyAgentCreateFile(params),
      applyCreateFolder: (params) => this.applyAgentCreateFolder(params),
      applyMove: (params) => this.applyAgentMove(params),
      applyDelete: (params) => this.applyAgentDelete(params),
    };
  }

  private applyAgentEdit(params: {
    readonly path: string;
    readonly newContent: string;
    readonly reason: string;
    readonly expectedBaseHash?: string;
    readonly origin: ProposalOrigin;
  }): AppliedAgentEditResult {
    this.assertNotDisposed();
    const state = this.requireWorkspace();
    const applied = state.applyAgentEdit(params.path, params.newContent, params.reason, {
      expectedBaseHash: params.expectedBaseHash,
      origin: params.origin,
    });
    if (applied.openFile && !applied.openFile.isDirty) {
      this.clearAutoSaveTimer();
    }
    if (!this.disposed && this.workspaceState === state) {
      this.recordProposalHistoryBestEffort(state.root, [applied.historyRecord]);
      this.emit(IPC_CHANNELS.EVENT_AGENT_EDIT_APPLIED, {
        entryId: applied.historyRecord.id,
        path: applied.path,
        operation: "edit",
        entryKind: "file",
        actor: applied.historyRecord.actor,
        canRevert: true,
        openFile: applied.openFile,
      });
    }
    return applied;
  }

  private applyAgentCreateFile(params: {
    readonly path: string;
    readonly content: string;
    readonly reason: string;
    readonly origin: ProposalOrigin;
  }): AppliedAgentCreateFileResult {
    this.assertNotDisposed();
    const state = this.requireWorkspace();
    const applied = state.applyAgentCreateFile(params.path, params.content, params.reason, {
      origin: params.origin,
    });
    if (!this.disposed && this.workspaceState === state) {
      this.recordProposalHistoryBestEffort(state.root, [applied.historyRecord]);
      this.emit(IPC_CHANNELS.EVENT_AGENT_EDIT_APPLIED, {
        entryId: applied.historyRecord.id,
        path: applied.path,
        operation: "create_file",
        entryKind: "file",
        actor: applied.historyRecord.actor,
        canRevert: true,
      });
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, state.listTree());
    }
    return applied;
  }

  private applyAgentCreateFolder(params: {
    readonly path: string;
    readonly reason: string;
    readonly origin: ProposalOrigin;
  }): AppliedAgentCreateFolderResult {
    this.assertNotDisposed();
    const state = this.requireWorkspace();
    const applied = state.applyAgentCreateFolder(params.path, params.reason, {
      origin: params.origin,
    });
    if (!this.disposed && this.workspaceState === state) {
      this.recordProposalHistoryBestEffort(state.root, [applied.historyRecord]);
      this.emit(IPC_CHANNELS.EVENT_AGENT_EDIT_APPLIED, {
        entryId: applied.historyRecord.id,
        path: applied.path,
        operation: "create_folder",
        entryKind: "folder",
        actor: applied.historyRecord.actor,
        canRevert: true,
      });
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, state.listTree());
    }
    return applied;
  }

  private applyAgentMove(params: {
    readonly from: string;
    readonly to: string;
    readonly reason: string;
    readonly expectedBaseHash?: string;
    readonly origin: ProposalOrigin;
  }): AppliedAgentMoveResult {
    this.assertNotDisposed();
    const state = this.requireWorkspace();
    const sourceEntry = state.workspace.inspectExistingEntry(params.from);

    if (sourceEntry.kind === "file" && params.expectedBaseHash !== undefined) {
      const current = state.readFile(sourceEntry.normalizedPath);
      if (current.contentHash !== params.expectedBaseHash) {
        throw WorkspaceError.staleBaseHash(
          current.path,
          params.expectedBaseHash,
          current.contentHash,
        );
      }
    }

    if (
      state.activeFile?.isDirty &&
      state.isActiveFileAffectedByPath(sourceEntry.normalizedPath, sourceEntry.kind)
    ) {
      const flushResult = this.flushAutoSave();
      if (flushResult.status === "conflict") {
        throw WorkspaceError.invalidMove(
          sourceEntry.normalizedPath,
          "active file has an unresolved external conflict",
        );
      }
      if (flushResult.status === "error") {
        throw WorkspaceError.invalidMove(
          sourceEntry.normalizedPath,
          `could not save active file before moving: ${flushResult.message}`,
        );
      }
    }

    const normalizedTo = params.to.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
    const willChange = normalizedTo.length > 0 && normalizedTo !== sourceEntry.normalizedPath;
    if (willChange) {
      if (sourceEntry.kind === "folder") {
        this.watcher?.suppressFolderRename(sourceEntry.normalizedPath, normalizedTo);
      } else {
        this.watcher?.suppressRename(sourceEntry.normalizedPath, normalizedTo);
      }
    }

    let applied: AppliedAgentMoveResult;
    try {
      applied = state.applyAgentMove(params.from, params.to, params.reason, {
        expectedBaseHash: params.expectedBaseHash,
        origin: params.origin,
      });
    } catch (err) {
      if (willChange) {
        if (sourceEntry.kind === "folder") {
          this.watcher?.clearSuppressedFolderRename(sourceEntry.normalizedPath, normalizedTo);
        } else {
          this.watcher?.clearSuppressedRename(sourceEntry.normalizedPath, normalizedTo);
        }
      }
      throw err;
    }

    if (applied.openFile) {
      this.persistActiveFile(applied.openFile.path);
    }
    if (!this.disposed && this.workspaceState === state) {
      this.recordProposalHistoryBestEffort(state.root, [applied.historyRecord]);
      this.emit(IPC_CHANNELS.EVENT_AGENT_EDIT_APPLIED, {
        entryId: applied.historyRecord.id,
        path: applied.to,
        previousPath: applied.from,
        operation: "move",
        entryKind: applied.entryKind,
        actor: applied.historyRecord.actor,
        canRevert: true,
        openFile: applied.openFile,
      });
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, state.listTree());
    }
    return applied;
  }

  private async applyAgentDelete(params: {
    readonly path: string;
    readonly reason: string;
    readonly expectedBaseHash?: string;
    readonly origin: ProposalOrigin;
  }): Promise<AppliedAgentDeleteResult> {
    this.assertNotDisposed();
    const state = this.requireWorkspace();
    const prepared = state.prepareAgentDelete(params.path, {
      expectedBaseHash: params.expectedBaseHash,
    });
    if (!this.trashItemFn) {
      throw WorkspaceError.invalidMove(params.path, "OS trash handler is not configured");
    }

    const { stale } = await this.trashImpactEntry(state, prepared.impact);
    if (stale) {
      throw WorkspaceError.invalidWorkspaceRoot(
        state.root,
        "workspace changed while moving entry to trash",
      );
    }

    const applied = state.completeAgentDelete(prepared, params.reason, {
      origin: params.origin,
    });
    if (applied.closedActiveFile) {
      this.clearAutoSaveTimer();
      this.persistActiveFile(null);
    }
    if (!this.disposed && this.workspaceState === state) {
      this.recordProposalHistoryBestEffort(state.root, [applied.historyRecord]);
      this.emit(IPC_CHANNELS.EVENT_AGENT_EDIT_APPLIED, {
        entryId: applied.historyRecord.id,
        path: applied.path,
        operation: "delete",
        entryKind: applied.entryKind,
        actor: applied.historyRecord.actor,
        canRevert: applied.historyRecord.beforeContent !== null,
        closedActiveFile: applied.closedActiveFile,
      });
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, state.listTree());
    }
    return applied;
  }

  /** Lists accepted proposal history summaries for the active workspace, newest first. */
  listProposalHistory(options?: ListProposalHistoryOptions): ProposalHistorySummary[] {
    if (!this.workspaceState || !this.proposalHistoryStore) {
      return [];
    }
    return this.proposalHistoryStore.list(this.workspaceState.root, options);
  }

  /** Loads a full accepted proposal history entry (with computed diff lines) by ID. */
  getProposalHistoryEntry(id: string): ProposalHistoryEntry | null {
    if (!this.workspaceState || !this.proposalHistoryStore) {
      return null;
    }
    return this.proposalHistoryStore.get(this.workspaceState.root, id);
  }

  /** Clears all accepted proposal history for the active workspace and notifies the renderer. */
  clearProposalHistory(): void {
    this.assertNotDisposed();
    if (!this.workspaceState || !this.proposalHistoryStore) {
      return;
    }
    this.proposalHistoryStore.clear(this.workspaceState.root);
    this.emit(IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED, []);
  }

  /**
   * Reverts an accepted proposal history entry by ID, updating disk, active buffer,
   * tree, proposals, and persisted history metadata.
   */
  async revertProposalHistory(
    id: string,
    options?: RevertProposalHistoryOptions,
  ): Promise<RevertProposalHistoryResult> {
    this.assertNotDisposed();
    const state = this.requireWorkspace();
    if (!this.proposalHistoryStore) {
      throw new Error("Proposal history store is not configured");
    }

    const record = this.proposalHistoryStore.getRecord(state.root, id);
    if (!record) {
      throw WorkspaceError.notFound(id);
    }

    const needsTrash =
      record.kind === "create_folder" ||
      ((record.kind === "create_file" || record.kind === "edit") && record.beforeContent === null);

    if (needsTrash) {
      const prepared = state.prepareTrashRevert(record, options);
      if (prepared.status === "conflict") {
        return prepared.conflict;
      }

      if (!this.trashItemFn) {
        throw new Error("OS trash handler is not configured");
      }

      const { impact } = prepared;
      const { stale } = await this.trashImpactEntry(state, impact);
      if (stale) {
        return {
          status: "reverted",
          id: record.id,
          kind: record.kind,
          path: impact.path,
          entryKind: impact.kind,
          openFile: null,
          closedActiveFile: false,
          revertedAt: new Date().toISOString(),
        };
      }

      const applied = state.applyDeleted(impact.path, impact.kind, impact.canonicalPath);
      if (applied.closedActiveFile) {
        this.clearAutoSaveTimer();
        this.persistActiveFile(null);
      }

      const revertedAt = new Date().toISOString();
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, state.listTree());
      this.markProposalHistoryRevertedBestEffort(state.root, record.id, revertedAt);

      return {
        status: "reverted",
        id: record.id,
        kind: record.kind,
        path: applied.deletedPath,
        entryKind: applied.kind,
        openFile: null,
        closedActiveFile: applied.closedActiveFile,
        revertedAt,
      };
    }

    if (record.kind === "move") {
      let resolvedKind = record.entryKind;
      if (!resolvedKind) {
        try {
          resolvedKind = state.workspace.inspectExistingEntry(record.path).kind;
        } catch {
          // Let `revertHistoryRecord` return the structured conflict below.
        }
      }

      if (state.activeFile?.isDirty && resolvedKind) {
        const flushResult = this.flushAutoSave();
        if (
          flushResult.status === "conflict" &&
          state.isActiveFileAffectedByPath(record.path, resolvedKind)
        ) {
          return {
            status: "conflict",
            entry: toProposalHistorySummary(record),
            currentHash: flushResult.buffer.contentHash,
            conflictReason: "external_conflict",
            canForceRevert: false,
          };
        }
        if (
          flushResult.status === "error" &&
          state.isActiveFileAffectedByPath(record.path, resolvedKind)
        ) {
          throw new Error(
            `Could not save "${flushResult.path}" before reverting move: ${flushResult.message}`,
          );
        }
      }

      const targetPath = record.previousPath ?? "";
      const willChange =
        record.revertedAt === undefined &&
        targetPath.length > 0 &&
        targetPath !== record.path &&
        resolvedKind !== undefined;
      if (willChange && resolvedKind) {
        if (resolvedKind === "folder") {
          this.watcher?.suppressFolderRename(record.path, targetPath);
        } else {
          this.watcher?.suppressRename(record.path, targetPath);
        }
      }

      let outcome: RevertProposalHistoryResult;
      try {
        outcome = state.revertHistoryRecord(record, options);
      } catch (err) {
        if (willChange && resolvedKind) {
          if (resolvedKind === "folder") {
            this.watcher?.clearSuppressedFolderRename(record.path, targetPath);
          } else {
            this.watcher?.clearSuppressedRename(record.path, targetPath);
          }
        }
        throw err;
      }

      if (outcome.status !== "reverted") {
        if (willChange && resolvedKind) {
          if (resolvedKind === "folder") {
            this.watcher?.clearSuppressedFolderRename(record.path, targetPath);
          } else {
            this.watcher?.clearSuppressedRename(record.path, targetPath);
          }
        }
        return outcome;
      }

      if (outcome.openFile) {
        this.persistActiveFile(outcome.openFile.path);
      }
      this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, state.listTree());
      this.markProposalHistoryRevertedBestEffort(state.root, record.id, outcome.revertedAt);
      return outcome;
    }

    const result = state.revertHistoryRecord(record, options);
    if (result.status === "reverted") {
      if (result.openFile && !result.openFile.isDirty) {
        this.clearAutoSaveTimer();
      }
      if (record.kind === "delete" || options?.force) {
        this.emit(IPC_CHANNELS.EVENT_TREE_UPDATED, state.listTree());
      }
      this.markProposalHistoryRevertedBestEffort(state.root, record.id, result.revertedAt);
    }
    return result;
  }

  private async trashImpactEntry(
    state: WorkspaceState,
    impact: DeleteImpact,
  ): Promise<{ readonly stale: boolean }> {
    if (!this.trashItemFn) {
      throw new Error("OS trash handler is not configured");
    }

    const generation = this.workspaceGeneration;
    const watcher = this.watcher;
    const staged = this.stageTrashBestEffort(state.root, impact);

    if (impact.affectsActiveFile) {
      // Cancel any pending auto-save before trashing so it cannot recreate the file on disk.
      this.clearAutoSaveTimer();
    }
    watcher?.suppressDelete(impact.path, impact.kind);
    try {
      await this.trashItemFn(impact.targetPath);
    } catch (err) {
      this.discardStagedTrashBestEffort(staged);
      watcher?.clearSuppressedDelete(impact.path, impact.kind);
      if (
        impact.affectsActiveFile &&
        !this.disposed &&
        this.workspaceGeneration === generation &&
        this.workspaceState === state &&
        state.activeFile?.isDirty &&
        !state.activeFile.hasExternalConflict
      ) {
        this.scheduleAutoSave();
      }
      throw err;
    }

    const stale =
      this.disposed || this.workspaceGeneration !== generation || this.workspaceState !== state;
    this.commitStagedTrashBestEffort(staged, !stale);

    return { stale };
  }

  private stageTrashBestEffort(
    workspaceRoot: string,
    impact: DeleteImpact,
  ): StagedTrashEntry | null {
    if (!this.trashStore) {
      return null;
    }
    try {
      return this.trashStore.stageEntry(workspaceRoot, {
        originalPath: impact.path,
        kind: impact.kind,
        canonicalPath: impact.canonicalPath,
      });
    } catch (err) {
      this.onTrashError?.(err instanceof Error ? err : new Error(String(err)));
      return null;
    }
  }

  private discardStagedTrashBestEffort(staged: StagedTrashEntry | null): void {
    if (!this.trashStore || !staged) {
      return;
    }
    try {
      this.trashStore.discardStaged(staged);
    } catch (err) {
      this.onTrashError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private commitStagedTrashBestEffort(
    staged: StagedTrashEntry | null,
    emitUpdate: boolean,
  ): void {
    if (!this.trashStore || !staged) {
      return;
    }
    try {
      const items = this.trashStore.commitStaged(staged);
      if (emitUpdate) {
        this.emit(IPC_CHANNELS.EVENT_TRASH_UPDATED, items);
      }
    } catch (err) {
      this.onTrashError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private listTrashBestEffort(workspaceRoot: string): TrashEntry[] {
    if (!this.trashStore) {
      return [];
    }
    try {
      return this.trashStore.list(workspaceRoot);
    } catch (err) {
      this.onTrashError?.(err instanceof Error ? err : new Error(String(err)));
      return [];
    }
  }

  private deleteWorkspaceTrashBestEffort(workspaceRoot: string): void {
    if (!this.trashStore) {
      return;
    }
    try {
      this.trashStore.deleteForWorkspace(workspaceRoot);
    } catch (err) {
      this.onTrashError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private markProposalHistoryRevertedBestEffort(
    workspaceRoot: string,
    id: string,
    revertedAt: string,
  ): void {
    if (!this.proposalHistoryStore) {
      return;
    }
    try {
      const summaries = this.proposalHistoryStore.markReverted(workspaceRoot, id, revertedAt);
      if (summaries) {
        this.emit(IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED, summaries);
      }
    } catch (err) {
      this.onHistoryError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private recordProposalHistoryBestEffort(
    workspaceRoot: string,
    records: readonly ProposalHistoryRecord[],
  ): void {
    if (!this.proposalHistoryStore || records.length === 0) {
      return;
    }
    try {
      const summaries = this.proposalHistoryStore.append(workspaceRoot, records);
      this.emit(IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED, summaries);
    } catch (err) {
      // Never fail an already-applied proposal accept due to auxiliary history I/O errors.
      this.onHistoryError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private listProposalHistoryBestEffort(workspaceRoot: string): ProposalHistorySummary[] {
    if (!this.proposalHistoryStore) {
      return [];
    }
    try {
      return this.proposalHistoryStore.list(workspaceRoot);
    } catch (err) {
      this.onHistoryError?.(err instanceof Error ? err : new Error(String(err)));
      return [];
    }
  }

  private deleteWorkspaceHistoryBestEffort(workspaceRoot: string): void {
    if (!this.proposalHistoryStore) {
      return;
    }
    try {
      this.proposalHistoryStore.deleteForWorkspace(workspaceRoot);
    } catch (err) {
      this.onHistoryError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /** Returns the current MCP server runtime status, configured port, and any startup error. */
  getMcpStatus(): McpStatus {
    const enabled = this.mcpConfigStore
      ? this.mcpConfigStore.getConfig().enabled
      : this.inMemoryMcpEnabled;
    const configuredPort = this.resolveConfiguredMcpPort();

    if (!this.mcpServer) {
      return {
        running: false,
        enabled,
        url: null,
        port: null,
        configuredPort,
        token: null,
        connectedClients: 0,
        error: this.mcpError,
      };
    }
    const status = this.mcpServer.getStatus();
    const mcpActive = status.running && status.mcpEnabled;
    if (!mcpActive) {
      return {
        running: false,
        enabled,
        url: null,
        port: null,
        configuredPort,
        token: null,
        connectedClients: 0,
        error: this.mcpError,
      };
    }
    return {
      running: true,
      enabled: true,
      url: status.url,
      port: status.port,
      configuredPort,
      token: status.token,
      connectedClients: status.connectedClients,
      error: null,
    };
  }

  /**
   * Starts the local HTTP server on app startup so the CLI JSON API (`/api/v1/*`)
   * is always available by default, while honoring persisted `mcp.json` `enabled`
   * state (defaults to `false`) for the optional `/mcp` endpoint.
   * Surfaces port conflicts via `McpStatus.error` without throwing.
   */
  async bootstrapMcp(): Promise<McpStatus> {
    if (this.disposed) {
      return this.getMcpStatus();
    }
    const mcpEnabled = this.mcpConfigStore
      ? this.mcpConfigStore.getConfig().enabled
      : this.inMemoryMcpEnabled;
    return this.startMcpWithOptions({ persistEnabled: false, mcpEnabled });
  }

  /**
   * Enables the optional Streamable HTTP MCP endpoint (`/mcp`), starting the local
   * HTTP server if it is not already running, persists `enabled: true`, and pushes
   * `mcp:status-changed`.
   */
  async startMcp(): Promise<McpStatus> {
    return this.startMcpWithOptions({ persistEnabled: true, mcpEnabled: true });
  }

  /**
   * Retries starting the local HTTP server after a bind failure while preserving
   * the persisted MCP `enabled` state (never silently enabling `/mcp`).
   */
  async retryMcp(): Promise<McpStatus> {
    return this.bootstrapMcp();
  }

  /**
   * Disables the optional MCP endpoint (`/mcp`) and closes active MCP sessions while
   * keeping the local CLI JSON API (`/api/v1/*`) running. Persists `enabled: false`
   * and pushes `mcp:status-changed`.
   */
  async stopMcp(): Promise<McpStatus> {
    if (this.mcpRegeneratePromise) {
      await this.mcpRegeneratePromise.catch(() => {});
    }
    if (this.mcpStopPromise) {
      return this.mcpStopPromise;
    }

    const stopTask = this.stopMcpInternal({
      emitChange: true,
      persistEnabled: true,
      shutdownServer: false,
    }).finally(() => {
      if (this.mcpStopPromise === stopTask) {
        this.mcpStopPromise = null;
      }
    });
    this.mcpStopPromise = stopTask;
    return stopTask;
  }

  /**
   * Rotates the persisted Bearer token atomically, immediately restarts the running
   * MCP server so existing sessions using the old token are invalidated, and pushes
   * `mcp:status-changed`.
   */
  async regenerateMcpToken(): Promise<McpStatus> {
    this.assertNotDisposed();

    if (this.mcpRegeneratePromise) {
      return this.mcpRegeneratePromise;
    }

    const task = this.regenerateMcpTokenInternal().finally(() => {
      if (this.mcpRegeneratePromise === task) {
        this.mcpRegeneratePromise = null;
      }
    });
    this.mcpRegeneratePromise = task;
    return task;
  }

  /** Inspects allowlisted local agent configs and returns detection/stale status. */
  getMcpAgents(): McpAgentsSnapshot {
    this.assertNotDisposed();
    return detectMcpAgents(this.resolveMcpConnectionTarget(), this.agentEnvironment);
  }

  /** Atomically installs or updates Saphren's MCP entry for an allowlisted agent ID. */
  installMcpAgent(agentId: McpInstallableAgentId): McpInstallAgentResult {
    this.assertNotDisposed();
    if (!isInstallableMcpAgentId(agentId)) {
      throw new Error(`Unsupported MCP agent: ${String(agentId)}`);
    }

    const target = this.resolveMcpConnectionTarget();
    if (!target.url || !target.token) {
      throw new Error("Start the local MCP server before adding Saphren to an agent.");
    }

    const outcome = installMcpAgentConfig(
      agentId,
      { url: target.url, token: target.token },
      this.agentEnvironment,
    );
    return {
      ...outcome,
      agents: this.getMcpAgents(),
    };
  }

  /**
   * Cleanly shuts down the active file watcher and local MCP server without altering
   * persisted `mcp.json` enabled state so MCP restarts automatically on next launch.
   * Safe to invoke multiple times (e.g., from Electron `before-quit`).
   */
  async dispose(): Promise<void> {
    if (this.disposePromise) {
      return this.disposePromise;
    }

    this.disposed = true;
    this.clearAutoSaveTimer();
    this.workspaceGeneration += 1;

    this.disposePromise = (async () => {
      this.boardConverter?.dispose?.();
      await Promise.all([
        this.stopWatcher(),
        this.stopMcpInternal({ emitChange: false, persistEnabled: false, shutdownServer: true }),
      ]);
      this.workspaceState = null;
      this.activeWorkspaceMeta = null;
    })();

    return this.disposePromise;
  }

  private async startMcpWithOptions(options: {
    persistEnabled: boolean;
    mcpEnabled: boolean;
  }): Promise<McpStatus> {
    this.assertNotDisposed();

    this.desiredMcpEnabled = options.mcpEnabled;
    if (options.persistEnabled) {
      this.mcpConfigStore?.setEnabled(options.mcpEnabled);
      this.inMemoryMcpEnabled = options.mcpEnabled;
    }

    if (this.mcpRegeneratePromise) {
      await this.mcpRegeneratePromise.catch(() => {});
      this.assertNotDisposed();
    }
    if (this.mcpStopPromise) {
      await this.mcpStopPromise;
      this.assertNotDisposed();
    }
    if (this.mcpStartPromise) {
      await this.mcpStartPromise;
      this.assertNotDisposed();
      if (this.mcpServer?.getStatus().running) {
        const wasEnabled = this.mcpServer.getStatus().mcpEnabled;
        await this.mcpServer.setMcpEnabled(this.desiredMcpEnabled);
        const status = this.getMcpStatus();
        if (wasEnabled !== this.desiredMcpEnabled && !this.disposed) {
          this.emit(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, status);
        }
        return status;
      }
      return this.getMcpStatus();
    }
    if (this.mcpServer?.getStatus().running) {
      const wasEnabled = this.mcpServer.getStatus().mcpEnabled;
      await this.mcpServer.setMcpEnabled(this.desiredMcpEnabled);
      const status = this.getMcpStatus();
      if (wasEnabled !== this.desiredMcpEnabled && !this.disposed) {
        this.emit(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, status);
      }
      return status;
    }

    const startTask = this.startMcpInternal({
      persistEnabled: false,
      mcpEnabled: this.desiredMcpEnabled,
    }).finally(() => {
      if (this.mcpStartPromise === startTask) {
        this.mcpStartPromise = null;
      }
    });
    this.mcpStartPromise = startTask;
    return startTask;
  }

  private async startMcpInternal(options: {
    persistEnabled: boolean;
    mcpEnabled: boolean;
  }): Promise<McpStatus> {
    this.mcpError = null;
    this.desiredMcpEnabled = options.mcpEnabled;
    if (options.persistEnabled) {
      this.mcpConfigStore?.setEnabled(options.mcpEnabled);
      this.inMemoryMcpEnabled = options.mcpEnabled;
    }

    const targetPort = this.resolveConfiguredMcpPort();
    const targetToken = this.resolveMcpToken();

    const server = this.createMcpServerFn({
      getWorkspaceState: () => this.getWorkspaceState(),
      mutationExecutor: this.createMcpMutationExecutor(),
      boardConverter: this.boardConverter,
      mcpEnabled: this.desiredMcpEnabled,
      onClientsChanged: () => {
        if (this.mcpServer === server && !this.disposed) {
          this.emit(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, this.getMcpStatus());
        }
      },
      port: targetPort,
      token: targetToken,
      bindRetryAttempts: this.mcpOptions?.bindRetryAttempts,
      bindRetryDelayMs: this.mcpOptions?.bindRetryDelayMs,
    });

    this.pendingMcpServer = server;
    try {
      await server.start();
    } catch (err) {
      if (this.pendingMcpServer === server) {
        this.pendingMcpServer = null;
      }
      if (this.disposed) {
        throw new Error("AppController has been disposed");
      }
      if (this.mcpShuttingDown) {
        // Startup was aborted by dispose() or token rotation.
        return this.getMcpStatus();
      }
      if (err instanceof McpPortInUseError) {
        this.mcpError = {
          code: "PortInUse",
          port: err.port,
          message: `Port ${err.port} is already in use by another process. Free port ${err.port} and click Retry to start the local API server.`,
        };
      } else {
        const detail = err instanceof Error ? err.message : String(err);
        this.mcpError = {
          code: "StartFailed",
          port: targetPort > 0 ? targetPort : null,
          message: `Could not start local API server: ${detail}`,
        };
      }
      const failedStatus = this.getMcpStatus();
      this.emit(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, failedStatus);
      return failedStatus;
    }

    if (this.pendingMcpServer === server) {
      this.pendingMcpServer = null;
    }

    if (this.disposed || this.mcpShuttingDown) {
      await server.stop().catch(() => {});
      if (this.disposed) {
        throw new Error("AppController has been disposed");
      }
      return this.getMcpStatus();
    }

    // Apply latest desired MCP toggle in case startMcp()/stopMcp() ran while binding.
    await server.setMcpEnabled(this.desiredMcpEnabled);
    this.mcpServer = server;
    this.mcpError = null;
    const status = this.getMcpStatus();

    this.emit(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, status);
    return status;
  }

  private async stopMcpInternal(options: {
    emitChange: boolean;
    persistEnabled: boolean;
    shutdownServer: boolean;
  }): Promise<McpStatus> {
    this.mcpError = null;
    if (options.persistEnabled) {
      this.desiredMcpEnabled = false;
      this.mcpConfigStore?.setEnabled(false);
      this.inMemoryMcpEnabled = false;
    }

    if (!options.shutdownServer) {
      if (this.mcpStartPromise) {
        try {
          await this.mcpStartPromise;
        } catch {
          // Ignore startup failure when disabling MCP.
        }
      }
      if (this.mcpServer?.getStatus().running) {
        await this.mcpServer.setMcpEnabled(false);
      }
      const status = this.getMcpStatus();
      if (options.emitChange && !this.disposed) {
        this.emit(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, status);
      }
      return status;
    }

    this.mcpShuttingDown = true;
    try {
      // Abort any in-flight startup bind retry loop immediately.
      if (this.pendingMcpServer) {
        await this.pendingMcpServer.stop().catch(() => {});
      }

      if (this.mcpStartPromise) {
        try {
          await this.mcpStartPromise;
        } catch {
          // Ignore startup failure when shutting down.
        }
      }

      const server = this.mcpServer;
      this.mcpServer = null;

      if (server) {
        await server.stop();
      }
    } finally {
      this.mcpShuttingDown = false;
    }

    const status = this.getMcpStatus();
    if (options.emitChange && !this.disposed) {
      this.emit(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, status);
    }

    return status;
  }

  private async regenerateMcpTokenInternal(): Promise<McpStatus> {
    if (this.mcpStopPromise) {
      await this.mcpStopPromise;
      this.assertNotDisposed();
    }
    if (this.mcpStartPromise) {
      await this.mcpStartPromise.catch(() => {});
      this.assertNotDisposed();
    }

    const prevStatus = this.mcpServer?.getStatus();
    const wasRunning = Boolean(prevStatus?.running);
    const wasMcpEnabled = Boolean(prevStatus?.mcpEnabled);

    if (this.mcpConfigStore) {
      this.mcpConfigStore.regenerateToken();
    } else {
      const previous = this.inMemoryMcpToken;
      let next = generateMcpToken();
      if (next === previous) {
        next = generateMcpToken();
      }
      this.inMemoryMcpToken = next;
    }

    if (wasRunning) {
      await this.stopMcpInternal({
        emitChange: false,
        persistEnabled: false,
        shutdownServer: true,
      });
      this.assertNotDisposed();
      return this.startMcpInternal({ persistEnabled: false, mcpEnabled: wasMcpEnabled });
    }

    const status = this.getMcpStatus();
    this.emit(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, status);
    return status;
  }

  private resolveConfiguredMcpPort(): number {
    if (this.mcpOptions?.port !== undefined) {
      return this.mcpOptions.port;
    }
    if (this.mcpConfigStore) {
      return this.mcpConfigStore.getConfig().port;
    }
    return DEFAULT_BIND_PORT;
  }

  private resolveMcpToken(): string {
    if (this.mcpOptions?.token !== undefined) {
      return this.mcpOptions.token;
    }
    if (this.mcpConfigStore) {
      return this.mcpConfigStore.getConfig().token;
    }
    if (this.inMemoryMcpToken === null) {
      this.inMemoryMcpToken = generateMcpToken();
    }
    return this.inMemoryMcpToken;
  }

  private peekMcpToken(): string | null {
    if (this.mcpOptions?.token !== undefined) {
      return this.mcpOptions.token;
    }
    if (this.mcpConfigStore) {
      return this.mcpConfigStore.getConfig().token;
    }
    return this.inMemoryMcpToken;
  }

  private resolveMcpConnectionTarget(): { readonly url: string | null; readonly token: string | null } {
    const live = this.mcpServer?.getStatus();
    if (live?.running && live.url) {
      return { url: live.url, token: live.token };
    }
    const configuredPort = this.resolveConfiguredMcpPort();
    const url =
      configuredPort > 0 ? `http://${DEFAULT_BIND_HOST}:${configuredPort}${MCP_PATH}` : null;
    const token = this.peekMcpToken();
    return { url, token };
  }

  private clearAutoSaveTimer(): void {
    if (this.autoSaveTimer !== null) {
      clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
  }

  private scheduleAutoSave(): void {
    this.clearAutoSaveTimer();
    if (this.disposed) {
      return;
    }
    const active = this.workspaceState?.activeFile;
    if (!active || !active.isDirty || active.hasExternalConflict) {
      return;
    }
    this.autoSaveTimer = setTimeout(() => {
      this.autoSaveTimer = null;
      this.flushAutoSave();
    }, this.autoSaveDelayMs);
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

function toDeleteImpactView(impact: DeleteImpact): DeleteImpactView {
  return {
    path: impact.path,
    kind: impact.kind,
    affectsActiveFile: impact.affectsActiveFile,
    activeFilePath: impact.activeFilePath,
    hasUnsavedChanges: impact.hasUnsavedChanges,
  };
}
