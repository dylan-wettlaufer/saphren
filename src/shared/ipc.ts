import type {
  AgentEditAppliedEvent,
  BoardConversionErrorCode,
  BoardConversionInput,
  BoardConversionRequest,
  BoardConversionResponse,
  BoardMermaidConfig,
  CloseActiveFileOptions,
  ConflictedRevertHistoryResult,
  DeleteEntryKind,
  DiffLine,
  ListProposalHistoryOptions,
  McpAgentStatus,
  McpAgentsSnapshot,
  McpInstallableAgentId,
  OpenFileBuffer,
  OpenFileOptions,
  ProposalActor,
  ProposalHistoryEntry,
  ProposalHistoryKind,
  ProposalHistorySummary,
  ProposalSource,
  RestoreTrashEntryOptions,
  RestoreTrashEntryResult,
  RevertProposalHistoryOptions,
  RevertProposalHistoryResult,
  SaveActiveFileOptions,
  SaveActiveFileResult,
  TrashEntry,
  WorkspaceFileKind,
  WorkspaceFileNode,
  WorkspaceKind,
  WorkspaceListItem,
  WorkspaceRegistrySnapshot,
  WorkspaceSearchMatch,
  WorkspaceSearchMatchRange,
  WorkspaceSearchOptions,
  WorkspaceSearchResult,
} from "./workspace-types";

export { getWorkspaceFileKind, stripWorkspaceFileExtension } from "./workspace-types";

export type {
  AgentEditAppliedEvent,
  BoardConversionErrorCode,
  BoardConversionInput,
  BoardConversionRequest,
  BoardConversionResponse,
  BoardMermaidConfig,
  CloseActiveFileOptions,
  ConflictedRevertHistoryResult,
  DeleteEntryKind,
  DiffLine,
  ListProposalHistoryOptions,
  McpAgentStatus,
  McpAgentsSnapshot,
  McpInstallableAgentId,
  OpenFileBuffer,
  OpenFileOptions,
  ProposalActor,
  ProposalHistoryEntry,
  ProposalHistoryKind,
  ProposalHistorySummary,
  ProposalSource,
  RestoreTrashEntryOptions,
  RestoreTrashEntryResult,
  RevertProposalHistoryOptions,
  RevertProposalHistoryResult,
  SaveActiveFileOptions,
  SaveActiveFileResult,
  TrashEntry,
  WorkspaceFileKind,
  WorkspaceFileNode,
  WorkspaceSearchMatch,
  WorkspaceSearchMatchRange,
  WorkspaceSearchOptions,
  WorkspaceSearchResult,
  WorkspaceListItem,
  WorkspaceRegistrySnapshot,
};

/** Typed IPC channel names shared across main, preload, and renderer. */
export const IPC_CHANNELS = {
  WORKSPACE_BOOTSTRAP: "workspace:bootstrap",
  WORKSPACE_LIST: "workspace:list",
  WORKSPACE_CREATE: "workspace:create",
  WORKSPACE_SWITCH: "workspace:switch",
  WORKSPACE_REMOVE: "workspace:remove",
  WORKSPACE_PICK_FOLDER: "workspace:pick-folder",
  WORKSPACE_OPEN_FOLDER_PATH: "workspace:open-folder-path",
  WORKSPACE_REVEAL: "workspace:reveal",
  WORKSPACE_SEARCH: "workspace:search",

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

  TRASH_LIST: "trash:list",
  TRASH_RESTORE: "trash:restore",
  TRASH_DELETE_PERMANENTLY: "trash:delete-permanently",
  TRASH_EMPTY: "trash:empty",

  HISTORY_LIST: "proposal-history:list",
  HISTORY_GET: "proposal-history:get",
  HISTORY_REVERT: "proposal-history:revert",
  HISTORY_CLEAR: "proposal-history:clear",

  MCP_START: "mcp:start",
  MCP_STOP: "mcp:stop",
  MCP_RETRY: "mcp:retry",
  MCP_GET_STATUS: "mcp:get-status",
  MCP_REGENERATE_TOKEN: "mcp:regenerate-token",
  MCP_GET_AGENTS: "mcp:get-agents",
  MCP_INSTALL_AGENT: "mcp:install-agent",

  SHELL_OPEN_EXTERNAL: "shell:open-external",
  THEME_SET_SOURCE: "theme:set-source",

  BOARD_CONVERTER_READY: "board:converter-ready",
  BOARD_CONVERT_REQUEST: "board:convert-request",
  BOARD_CONVERT_RESPONSE: "board:convert-response",

  EVENT_TREE_UPDATED: "workspace:tree-updated",
  EVENT_WORKSPACES_UPDATED: "workspace:list-updated",
  EVENT_FILE_AUTO_SAVED: "file:auto-saved",
  EVENT_FILE_AUTO_SAVE_ERROR: "file:auto-save-error",
  EVENT_FILE_RELOADED: "file:reloaded",
  EVENT_EXTERNAL_CONFLICT: "file:external-conflict",
  EVENT_AGENT_EDIT_APPLIED: "agent:edit-applied",
  EVENT_PROPOSAL_HISTORY_UPDATED: "proposal-history:updated",
  EVENT_TRASH_UPDATED: "trash:updated",
  EVENT_MCP_STATUS_CHANGED: "mcp:status-changed",
} as const;

/** Snapshot returned when a workspace folder is opened. */
export interface WorkspaceSnapshot {
  readonly id?: string | null;
  readonly name?: string;
  readonly kind?: WorkspaceKind;
  readonly root: string;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly fileNodes: readonly WorkspaceFileNode[];
  /** Restored open file buffer when switching/opening a workspace with a remembered file. */
  readonly openFile?: OpenFileBuffer | null;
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
  readonly notice: string | null;
}

/** Outcome returned by `file.rename`. */
export interface RenameFileResult {
  readonly oldPath: string;
  readonly buffer: OpenFileBuffer;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly fileNodes: readonly WorkspaceFileNode[];
}

/** Outcome returned by `file.renameAtPath` (renaming any file in the sidebar). */
export interface RenameFileAtPathResult {
  readonly oldPath: string;
  readonly newPath: string;
  readonly activeFile: OpenFileBuffer | null;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly fileNodes: readonly WorkspaceFileNode[];
  readonly changed: boolean;
}

/** Options controlling `file.create`. */
export interface CreateFileOptions {
  /** Document kind to create (`"markdown"` by default, or `"board"` for an empty `.excalidraw` file). */
  kind?: WorkspaceFileKind;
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
  readonly fileNodes: readonly WorkspaceFileNode[];
}

/** Outcome returned by `folder.create`. */
export interface CreateFolderResult {
  readonly path: string;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly fileNodes: readonly WorkspaceFileNode[];
}

/** Outcome returned by `folder.rename`. */
export interface RenameFolderResult {
  readonly oldPath: string;
  readonly newPath: string;
  readonly activeFile: OpenFileBuffer | null;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly fileNodes: readonly WorkspaceFileNode[];
}

/** Outcome returned by `file.move`. */
export interface MoveFileResult {
  readonly oldPath: string;
  readonly newPath: string;
  readonly activeFile: OpenFileBuffer | null;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly fileNodes: readonly WorkspaceFileNode[];
  readonly changed: boolean;
}

/** Outcome returned by `folder.move`. */
export interface MoveFolderResult {
  readonly oldPath: string;
  readonly newPath: string;
  readonly activeFile: OpenFileBuffer | null;
  readonly files: readonly string[];
  readonly folders: readonly string[];
  readonly fileNodes: readonly WorkspaceFileNode[];
  readonly changed: boolean;
}

/** Action selected from the native OS context menu on a sidebar tree entry. */
export type TreeContextMenuAction = "new-file" | "new-board" | "new-folder" | "rename" | "delete";

/** Pre-flight impact report returned to the renderer before trashing an entry. */
export interface DeleteImpactView {
  readonly path: string;
  readonly kind: DeleteEntryKind;
  readonly affectsActiveFile: boolean;
  readonly activeFilePath: string | null;
  readonly hasUnsavedChanges: boolean;
}

/** Options controlling `entry.delete`. */
export interface DeleteEntryOptions {
  /** When `true`, proceeds even when the target has unsaved edits. */
  allowDirty?: boolean;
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
      readonly files: readonly string[];
      readonly folders: readonly string[];
      readonly fileNodes: readonly WorkspaceFileNode[];
    };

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

/** All agent rail entries, including the generic Streamable HTTP option. */
export type McpAgentId = McpInstallableAgentId | "other";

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
  readonly fileNodes: readonly WorkspaceFileNode[];
}

/** Payload pushed on `file:auto-save-error` when a background auto-save fails to write to disk. */
export interface FileAutoSaveErrorEvent {
  readonly path: string;
  readonly message: string;
}

/** Typed map of push event channels (Main → Renderer) to their payload types. */
export interface IpcEventPayloadMap {
  readonly [IPC_CHANNELS.EVENT_TREE_UPDATED]: TreeUpdatedEvent;
  readonly [IPC_CHANNELS.EVENT_WORKSPACES_UPDATED]: WorkspaceRegistrySnapshot;
  readonly [IPC_CHANNELS.EVENT_FILE_AUTO_SAVED]: OpenFileBuffer;
  readonly [IPC_CHANNELS.EVENT_FILE_AUTO_SAVE_ERROR]: FileAutoSaveErrorEvent;
  readonly [IPC_CHANNELS.EVENT_FILE_RELOADED]: OpenFileBuffer;
  readonly [IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT]: OpenFileBuffer;
  readonly [IPC_CHANNELS.EVENT_AGENT_EDIT_APPLIED]: AgentEditAppliedEvent;
  readonly [IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED]: readonly ProposalHistorySummary[];
  readonly [IPC_CHANNELS.EVENT_TRASH_UPDATED]: readonly TrashEntry[];
  readonly [IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED]: McpStatus;
  readonly [IPC_CHANNELS.BOARD_CONVERT_REQUEST]: BoardConversionRequest;
}

/** Union of all push event channel names sent from main to renderer. */
export type IpcEventChannel = keyof IpcEventPayloadMap;

/** Cleanup callback returned by event subscription helpers. */
export type Unsubscribe = () => void;

/** User-selectable application appearance mode. */
export type ThemeSource = "light" | "dark" | "system";

/** Typed API exposed to the renderer on `window.saphren`. */
export interface SaphrenApi {
  workspace: {
    bootstrap: () => Promise<BootstrapWorkspaceResult>;
    list: () => Promise<WorkspaceRegistrySnapshot>;
    create: (input: CreateWorkspaceInput) => Promise<WorkspaceSnapshot>;
    switch: (id: string) => Promise<WorkspaceSnapshot>;
    remove: (id: string) => Promise<RemoveWorkspaceResult>;
    pickFolder: () => Promise<string | null>;
    openFolderPath: (folderPath: string) => Promise<WorkspaceSnapshot>;
    reveal: (id: string) => Promise<boolean>;
    search: (query: string, options?: WorkspaceSearchOptions) => Promise<WorkspaceSearchResult>;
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
  trash: {
    list: () => Promise<TrashEntry[]>;
    restore: (id: string, options?: RestoreTrashEntryOptions) => Promise<RestoreTrashEntryResult>;
    deletePermanently: (id: string) => Promise<TrashEntry[]>;
    empty: () => Promise<void>;
  };
  history: {
    list: (options?: ListProposalHistoryOptions) => Promise<ProposalHistorySummary[]>;
    get: (id: string) => Promise<ProposalHistoryEntry | null>;
    revert: (
      id: string,
      options?: RevertProposalHistoryOptions,
    ) => Promise<RevertProposalHistoryResult>;
    clear: () => Promise<void>;
  };
  mcp: {
    start: () => Promise<McpStatus>;
    stop: () => Promise<McpStatus>;
    retry: () => Promise<McpStatus>;
    getStatus: () => Promise<McpStatus>;
    regenerateToken: () => Promise<McpStatus>;
    getAgents: () => Promise<McpAgentsSnapshot>;
    installAgent: (agentId: McpInstallableAgentId) => Promise<McpInstallAgentResult>;
  };
  shell: {
    openExternal: (url: string) => Promise<boolean>;
  };
  theme: {
    setSource: (source: ThemeSource) => Promise<void>;
  };
  board: {
    signalConverterReady: () => void;
    onConvertRequest: (listener: (request: BoardConversionRequest) => void) => Unsubscribe;
    sendConvertResponse: (response: BoardConversionResponse) => void;
  };
  onTreeUpdated: (listener: (event: TreeUpdatedEvent) => void) => Unsubscribe;
  onWorkspacesUpdated: (listener: (snapshot: WorkspaceRegistrySnapshot) => void) => Unsubscribe;
  onFileAutoSaved: (listener: (buffer: OpenFileBuffer) => void) => Unsubscribe;
  onFileAutoSaveError: (listener: (error: FileAutoSaveErrorEvent) => void) => Unsubscribe;
  onFileReloaded: (listener: (buffer: OpenFileBuffer) => void) => Unsubscribe;
  onExternalConflict: (listener: (buffer: OpenFileBuffer) => void) => Unsubscribe;
  onAgentEditApplied: (listener: (event: AgentEditAppliedEvent) => void) => Unsubscribe;
  onProposalHistoryUpdated: (listener: (entries: ProposalHistorySummary[]) => void) => Unsubscribe;
  onTrashUpdated: (listener: (entries: TrashEntry[]) => void) => Unsubscribe;
  onMcpStatusChanged: (listener: (status: McpStatus) => void) => Unsubscribe;
}
