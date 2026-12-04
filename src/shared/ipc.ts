/** Typed IPC channel names shared across main, preload, and renderer. */
export const IPC_CHANNELS = {
  GET_APP_INFO: "saphren:get-app-info",

  WORKSPACE_BOOTSTRAP: "workspace:bootstrap",
  WORKSPACE_LIST: "workspace:list",
  WORKSPACE_CREATE: "workspace:create",
  WORKSPACE_SWITCH: "workspace:switch",
  WORKSPACE_REMOVE: "workspace:remove",
  WORKSPACE_PICK_FOLDER: "workspace:pick-folder",
  WORKSPACE_OPEN_FOLDER: "workspace:open-folder",
  WORKSPACE_OPEN_FOLDER_PATH: "workspace:open-folder-path",
  WORKSPACE_REVEAL: "workspace:reveal",
  WORKSPACE_LIST_FILES: "workspace:list-files",

  FILE_OPEN: "file:open",
  FILE_CLOSE: "file:close",
  FILE_UPDATE_BUFFER: "file:update-buffer",
  FILE_SAVE: "file:save",
  FILE_RELOAD_FROM_DISK: "file:reload-from-disk",
  FILE_RENAME: "file:rename",
  FILE_RENAME_PATH: "file:rename-path",
  FILE_CREATE: "file:create",
  FILE_MOVE: "file:move",

  FOLDER_CREATE: "folder:create",
  FOLDER_RENAME: "folder:rename",
  FOLDER_MOVE: "folder:move",

  ENTRY_INSPECT_DELETE: "entry:inspect-delete",
  ENTRY_DELETE: "entry:delete",
  ENTRY_SHOW_CONTEXT_MENU: "entry:show-context-menu",

  PROPOSALS_LIST: "proposals:list",
  PROPOSALS_ACCEPT: "proposals:accept",
  PROPOSALS_REJECT: "proposals:reject",
  PROPOSALS_ACCEPT_ALL: "proposals:accept-all",

  MCP_START: "mcp:start",
  MCP_STOP: "mcp:stop",
  MCP_GET_STATUS: "mcp:get-status",
  MCP_REGENERATE_TOKEN: "mcp:regenerate-token",
  MCP_GET_AGENTS: "mcp:get-agents",
  MCP_INSTALL_AGENT: "mcp:install-agent",

  SHELL_OPEN_EXTERNAL: "shell:open-external",

  EVENT_TREE_UPDATED: "workspace:tree-updated",
  EVENT_WORKSPACES_UPDATED: "workspace:list-updated",
  EVENT_FILE_RELOADED: "file:reloaded",
  EVENT_EXTERNAL_CONFLICT: "file:external-conflict",
  EVENT_PROPOSALS_UPDATED: "proposals:updated",
  EVENT_MCP_STATUS_CHANGED: "mcp:status-changed",
} as const;

/** Runtime metadata returned by the main process. */
export interface AppInfo {
  readonly coreVersion: string;
  readonly mcpDefaultAddr: string;
}

/** Distinguishes Saphren-managed workspaces from opened external folders. */
export type WorkspaceKind = "managed" | "folder";

/** Registered workspace entry with live on-disk existence status. */
export interface WorkspaceListItem {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly kind: WorkspaceKind;
  readonly createdAt: string;
  readonly lastOpenedAt: string;
  readonly exists: boolean;
}

/** Snapshot of registered workspaces and default storage location. */
export interface WorkspaceRegistrySnapshot {
  readonly workspaces: readonly WorkspaceListItem[];
  readonly activeWorkspaceId: string | null;
  readonly defaultWorkspacesDir: string;
}

/** Snapshot returned when a workspace folder is opened. */
export interface WorkspaceSnapshot {
  readonly id?: string | null;
  readonly name?: string;
  readonly kind?: WorkspaceKind;
  readonly root: string;
  readonly files: readonly string[];
  readonly folders: readonly string[];
}

/** Startup bootstrap payload returned by `workspace.bootstrap`. */
export interface BootstrapWorkspaceResult {
  readonly workspace: WorkspaceSnapshot | null;
  readonly openFile: OpenFileBuffer | null;
  readonly registry: WorkspaceRegistrySnapshot;
  readonly notice: string | null;
}

/** Input payload for creating a new Saphren-managed workspace. */
export interface CreateWorkspaceInput {
  readonly name: string;
  readonly parentDir?: string;
}

/** Outcome returned when removing a workspace from the registry. */
export interface RemoveWorkspaceResult {
  readonly removedId: string;
  readonly wasActive: boolean;
  readonly activeWorkspace: WorkspaceSnapshot | null;
  readonly registry: WorkspaceRegistrySnapshot;
}

/** Read-only snapshot of the currently open Markdown file buffer. */
export interface OpenFileBuffer {
  readonly path: string;
  readonly content: string;
  readonly contentHash: string;
  readonly diskHash: string;
  readonly isDirty: boolean;
  readonly hasExternalConflict: boolean;
}

/** Options controlling `file.open`. */
export interface OpenFileOptions {
  discardDirty?: boolean;
}

/** Options controlling `file.close`. */
export interface CloseActiveFileOptions {
  discardDirty?: boolean;
}

/** Options controlling `file.save`. */
export interface SaveActiveFileOptions {
  force?: boolean;
}

/** Discriminated outcome returned by `file.save`. */
export type SaveActiveFileResult =
  | { readonly status: "saved"; readonly buffer: OpenFileBuffer }
  | {
      readonly status: "conflict";
      readonly buffer: OpenFileBuffer;
      readonly diskHash: string | null;
    };

/** Outcome returned by `file.rename`. */
export interface RenameFileResult {
  readonly oldPath: string;
  readonly buffer: OpenFileBuffer;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly migratedProposal: PendingChange | null;
}

/** Outcome returned by `file.renameAtPath` (renaming any file in the sidebar). */
export interface RenameFileAtPathResult {
  readonly oldPath: string;
  readonly newPath: string;
  readonly activeFile: OpenFileBuffer | null;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly migratedProposal: PendingChange | null;
  readonly changed: boolean;
}

/** Options controlling `file.create`. */
export interface CreateFileOptions {
  /** Optional relative parent folder inside the workspace (defaults to root). */
  parentDir?: string;
  /** When `true`, discards unsaved edits in the currently open file before creating & opening. */
  discardDirty?: boolean;
}

/** Outcome returned by `file.create`. */
export interface CreateFileResult {
  readonly path: string;
  readonly buffer: OpenFileBuffer;
  readonly files: readonly string[];
  readonly folders: readonly string[];
}

/** Outcome returned by `folder.create`. */
export interface CreateFolderResult {
  readonly path: string;
  readonly files: readonly string[];
  readonly folders: readonly string[];
}

/** Outcome returned by `folder.rename`. */
export interface RenameFolderResult {
  readonly oldPath: string;
  readonly newPath: string;
  readonly activeFile: OpenFileBuffer | null;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly migratedProposals: readonly PendingChange[];
}

/** Outcome returned by `file.move`. */
export interface MoveFileResult {
  readonly oldPath: string;
  readonly newPath: string;
  readonly activeFile: OpenFileBuffer | null;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly migratedProposal: PendingChange | null;
  readonly changed: boolean;
}

/** Outcome returned by `folder.move`. */
export interface MoveFolderResult {
  readonly oldPath: string;
  readonly newPath: string;
  readonly activeFile: OpenFileBuffer | null;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly migratedProposals: readonly PendingChange[];
  readonly changed: boolean;
}

/** Kind of workspace tree entry targeted for deletion. */
export type DeleteEntryKind = "file" | "folder";

/** Action selected from the native OS context menu on a sidebar tree entry. */
export type TreeContextMenuAction = "new-file" | "new-folder" | "rename" | "delete";

/** Pre-flight impact report returned to the renderer before trashing an entry. */
export interface DeleteImpactView {
  readonly path: string;
  readonly kind: DeleteEntryKind;
  readonly affectsActiveFile: boolean;
  readonly activeFilePath: string | null;
  readonly hasUnsavedChanges: boolean;
  readonly affectedProposals: readonly PendingChange[];
}

/** Options controlling `entry.delete`. */
export interface DeleteEntryOptions {
  /** When `true`, proceeds even when the target has unsaved edits or pending proposals. */
  allowDirtyOrProposals?: boolean;
}

/** Discriminated outcome returned by `entry.delete`. */
export type DeleteEntryResult =
  | {
      readonly status: "confirm_required";
      readonly impact: DeleteImpactView;
    }
  | {
      readonly status: "deleted";
      readonly deletedPath: string;
      readonly kind: DeleteEntryKind;
      readonly closedActiveFile: boolean;
      readonly droppedProposalIds: readonly string[];
      readonly files: readonly string[];
      readonly folders: readonly string[];
    };

/** Classification of a single line in a computed line diff. */
export type DiffLineType = "context" | "added" | "removed";

/** A single line in a unified-style line diff. */
export interface DiffLine {
  readonly type: DiffLineType;
  readonly value: string;
}

/** A staged edit proposal awaiting explicit user approval. */
export interface PendingChange {
  readonly id: string;
  readonly path: string;
  readonly baseHash: string;
  readonly proposedContent: string;
  readonly reason: string;
  readonly diffLines: readonly DiffLine[];
  readonly createdAt: string;
}

/** Options controlling `proposals.accept`. */
export interface AcceptProposalOptions {
  force?: boolean;
}

/** Outcome when a proposal is cleanly applied (or force-applied) to disk. */
export interface AcceptedProposalResult {
  readonly status: "accepted";
  readonly id: string;
  readonly path: string;
  readonly openFile: OpenFileBuffer | null;
}

/** Outcome when accepting a proposal is blocked because the file changed since proposal time. */
export interface ConflictedProposalResult {
  readonly status: "conflict";
  readonly proposal: PendingChange;
  readonly currentHash: string | null;
}

/** Discriminated outcome returned by `proposals.accept`. */
export type AcceptProposalResult = AcceptedProposalResult | ConflictedProposalResult;

/** Outcome returned by `proposals.acceptAll`. */
export interface AcceptAllProposalsResult {
  readonly accepted: readonly AcceptedProposalResult[];
  readonly conflicted: readonly ConflictedProposalResult[];
}

/** Structured startup error surfaced when the local MCP server fails to bind. */
export interface McpStatusError {
  readonly code: "PortInUse" | "StartFailed";
  readonly port: number | null;
  readonly message: string;
}

/** Snapshot of the local MCP HTTP server runtime status. */
export interface McpStatus {
  readonly running: boolean;
  readonly enabled: boolean;
  readonly url: string | null;
  readonly port: number | null;
  readonly configuredPort: number;
  readonly token: string | null;
  readonly connectedClients: number;
  readonly error: McpStatusError | null;
}

/** Supported installable MCP client agent IDs. */
export type McpInstallableAgentId =
  | "claude-code"
  | "cursor"
  | "codex"
  | "vscode"
  | "antigravity";

/** All agent rail entries, including the generic Streamable HTTP option. */
export type McpAgentId = McpInstallableAgentId | "other";

/** Manual installation snippet metadata for a supported agent. */
export interface McpAgentManualConfig {
  readonly format: "json" | "toml";
  readonly configPathDisplay: string;
  readonly configSnippet: string;
  readonly cliCommand: string | null;
}

/** Detection and config-sync state for one supported MCP client agent. */
export interface McpAgentStatus {
  readonly id: McpInstallableAgentId;
  readonly name: string;
  readonly installed: boolean;
  readonly configured: boolean;
  readonly upToDate: boolean;
  readonly stale: boolean;
  readonly format: "json" | "toml";
  readonly configPathDisplay: string;
  readonly configError: string | null;
  readonly manual: McpAgentManualConfig;
}

/** Snapshot returned by `mcp.getAgents()`. */
export interface McpAgentsSnapshot {
  readonly url: string | null;
  readonly token: string | null;
  readonly genericJsonConfig: string | null;
  readonly agents: readonly McpAgentStatus[];
}

/** Result returned by `mcp.installAgent()`. */
export interface McpInstallAgentResult {
  readonly agentId: McpInstallableAgentId;
  readonly action: "added" | "updated" | "unchanged";
  readonly configPathDisplay: string;
  readonly agents: McpAgentsSnapshot;
}

/** Payload pushed on `workspace:tree-updated`. */
export interface TreeUpdatedEvent {
  readonly files: readonly string[];
  readonly folders: readonly string[];
}

/** Typed map of push event channels (Main → Renderer) to their payload types. */
export interface IpcEventPayloadMap {
  readonly [IPC_CHANNELS.EVENT_TREE_UPDATED]: TreeUpdatedEvent;
  readonly [IPC_CHANNELS.EVENT_WORKSPACES_UPDATED]: WorkspaceRegistrySnapshot;
  readonly [IPC_CHANNELS.EVENT_FILE_RELOADED]: OpenFileBuffer;
  readonly [IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT]: OpenFileBuffer;
  readonly [IPC_CHANNELS.EVENT_PROPOSALS_UPDATED]: readonly PendingChange[];
  readonly [IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED]: McpStatus;
}

/** Union of all push event channel names sent from main to renderer. */
export type IpcEventChannel = keyof IpcEventPayloadMap;

/** Cleanup callback returned by event subscription helpers. */
export type Unsubscribe = () => void;

/** Typed API exposed to the renderer on `window.saphren`. */
export interface SaphrenApi {
  getAppInfo: () => Promise<AppInfo>;
  workspace: {
    bootstrap: () => Promise<BootstrapWorkspaceResult>;
    list: () => Promise<WorkspaceRegistrySnapshot>;
    create: (input: CreateWorkspaceInput) => Promise<WorkspaceSnapshot>;
    switch: (id: string) => Promise<WorkspaceSnapshot>;
    remove: (id: string) => Promise<RemoveWorkspaceResult>;
    pickFolder: () => Promise<string | null>;
    openFolder: () => Promise<WorkspaceSnapshot | null>;
    openFolderPath: (folderPath: string) => Promise<WorkspaceSnapshot>;
    reveal: (id: string) => Promise<boolean>;
    listFiles: () => Promise<string[]>;
  };
  file: {
    open: (path: string, options?: OpenFileOptions) => Promise<OpenFileBuffer>;
    close: (options?: CloseActiveFileOptions) => Promise<void>;
    updateBuffer: (content: string) => Promise<OpenFileBuffer>;
    save: (options?: SaveActiveFileOptions) => Promise<SaveActiveFileResult>;
    reloadFromDisk: () => Promise<OpenFileBuffer>;
    rename: (newFileName: string) => Promise<RenameFileResult>;
    renameAtPath: (oldPath: string, newFileName: string) => Promise<RenameFileAtPathResult>;
    create: (options?: CreateFileOptions) => Promise<CreateFileResult>;
    move: (oldPath: string, destParentDir: string) => Promise<MoveFileResult>;
  };
  folder: {
    create: (parentDir?: string) => Promise<CreateFolderResult>;
    rename: (oldPath: string, newFolderName: string) => Promise<RenameFolderResult>;
    move: (oldPath: string, destParentDir: string) => Promise<MoveFolderResult>;
  };
  entry: {
    inspectDelete: (path: string, kind: DeleteEntryKind) => Promise<DeleteImpactView>;
    delete: (
      path: string,
      kind: DeleteEntryKind,
      options?: DeleteEntryOptions,
    ) => Promise<DeleteEntryResult>;
    showContextMenu: (
      path: string,
      kind: DeleteEntryKind,
    ) => Promise<TreeContextMenuAction | null>;
  };
  proposals: {
    list: () => Promise<PendingChange[]>;
    accept: (id: string, options?: AcceptProposalOptions) => Promise<AcceptProposalResult>;
    reject: (id: string) => Promise<void>;
    acceptAll: () => Promise<AcceptAllProposalsResult>;
  };
  mcp: {
    start: () => Promise<McpStatus>;
    stop: () => Promise<McpStatus>;
    getStatus: () => Promise<McpStatus>;
    regenerateToken: () => Promise<McpStatus>;
    getAgents: () => Promise<McpAgentsSnapshot>;
    installAgent: (agentId: McpInstallableAgentId) => Promise<McpInstallAgentResult>;
  };
  shell: {
    openExternal: (url: string) => Promise<boolean>;
  };
  onTreeUpdated: (listener: (event: TreeUpdatedEvent) => void) => Unsubscribe;
  onWorkspacesUpdated: (listener: (snapshot: WorkspaceRegistrySnapshot) => void) => Unsubscribe;
  onFileReloaded: (listener: (buffer: OpenFileBuffer) => void) => Unsubscribe;
  onExternalConflict: (listener: (buffer: OpenFileBuffer) => void) => Unsubscribe;
  onProposalsUpdated: (listener: (proposals: PendingChange[]) => void) => Unsubscribe;
  onMcpStatusChanged: (listener: (status: McpStatus) => void) => Unsubscribe;
}
