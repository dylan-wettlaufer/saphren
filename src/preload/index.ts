import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  IPC_CHANNELS,
  type AcceptAllProposalsResult,
  type AcceptProposalOptions,
  type AcceptProposalResult,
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
  type MoveFileResult,
  type MoveFolderResult,
  type OpenFileBuffer,
  type OpenFileOptions,
  type PendingChange,
  type ProposalHistoryEntry,
  type ProposalHistorySummary,
  type RemoveWorkspaceResult,
  type RenameFileAtPathResult,
  type RenameFileResult,
  type RenameFolderResult,
  type RevertProposalHistoryOptions,
  type RevertProposalHistoryResult,
  type SaphrenApi,
  type SaveActiveFileOptions,
  type SaveActiveFileResult,
  type TreeContextMenuAction,
  type Unsubscribe,
  type WorkspaceRegistrySnapshot,
  type WorkspaceSearchOptions,
  type WorkspaceSearchResult,
  type WorkspaceSnapshot,
} from "@shared/ipc";

function subscribe<K extends IpcEventChannel>(
  channel: K,
  listener: (payload: IpcEventPayloadMap[K]) => void,
): Unsubscribe {
  const handler = (_event: IpcRendererEvent, payload: IpcEventPayloadMap[K]): void => {
    listener(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const api: SaphrenApi = {
  workspace: {
    bootstrap: () =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_BOOTSTRAP) as Promise<BootstrapWorkspaceResult>,
    list: () =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_LIST) as Promise<WorkspaceRegistrySnapshot>,
    create: (input: CreateWorkspaceInput) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_CREATE, input) as Promise<WorkspaceSnapshot>,
    switch: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_SWITCH, id) as Promise<WorkspaceSnapshot>,
    remove: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_REMOVE, id) as Promise<RemoveWorkspaceResult>,
    pickFolder: () =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_PICK_FOLDER) as Promise<string | null>,
    openFolderPath: (folderPath: string) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.WORKSPACE_OPEN_FOLDER_PATH,
        folderPath,
      ) as Promise<WorkspaceSnapshot>,
    reveal: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_REVEAL, id) as Promise<boolean>,
    search: (query: string, options?: WorkspaceSearchOptions) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.WORKSPACE_SEARCH,
        query,
        options,
      ) as Promise<WorkspaceSearchResult>,
  },

  file: {
    open: (path: string, options?: OpenFileOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.FILE_OPEN, path, options) as Promise<OpenFileBuffer>,
    close: (options?: CloseActiveFileOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.FILE_CLOSE, options) as Promise<void>,
    updateBuffer: (content: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.FILE_UPDATE_BUFFER, content) as Promise<OpenFileBuffer>,
    save: (options?: SaveActiveFileOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.FILE_SAVE, options) as Promise<SaveActiveFileResult>,
    reloadFromDisk: () =>
      ipcRenderer.invoke(IPC_CHANNELS.FILE_RELOAD_FROM_DISK) as Promise<OpenFileBuffer>,
    rename: (newFileName: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.FILE_RENAME, newFileName) as Promise<RenameFileResult>,
    renameAtPath: (oldPath: string, newFileName: string) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.FILE_RENAME_PATH,
        oldPath,
        newFileName,
      ) as Promise<RenameFileAtPathResult>,
    create: (options?: CreateFileOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.FILE_CREATE, options) as Promise<CreateFileResult>,
    move: (oldPath: string, destParentDir: string) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.FILE_MOVE,
        oldPath,
        destParentDir,
      ) as Promise<MoveFileResult>,
  },

  folder: {
    create: (parentDir?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.FOLDER_CREATE, parentDir) as Promise<CreateFolderResult>,
    rename: (oldPath: string, newFolderName: string) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.FOLDER_RENAME,
        oldPath,
        newFolderName,
      ) as Promise<RenameFolderResult>,
    move: (oldPath: string, destParentDir: string) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.FOLDER_MOVE,
        oldPath,
        destParentDir,
      ) as Promise<MoveFolderResult>,
  },

  entry: {
    inspectDelete: (path: string, kind: DeleteEntryKind) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.ENTRY_INSPECT_DELETE,
        path,
        kind,
      ) as Promise<DeleteImpactView>,
    delete: (path: string, kind: DeleteEntryKind, options?: DeleteEntryOptions) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.ENTRY_DELETE,
        path,
        kind,
        options,
      ) as Promise<DeleteEntryResult>,
    showContextMenu: (path: string, kind: DeleteEntryKind) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.ENTRY_SHOW_CONTEXT_MENU,
        path,
        kind,
      ) as Promise<TreeContextMenuAction | null>,
  },

  proposals: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.PROPOSALS_LIST) as Promise<PendingChange[]>,
    accept: (id: string, options?: AcceptProposalOptions) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.PROPOSALS_ACCEPT,
        id,
        options,
      ) as Promise<AcceptProposalResult>,
    reject: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.PROPOSALS_REJECT, id) as Promise<void>,
    acceptAll: () =>
      ipcRenderer.invoke(IPC_CHANNELS.PROPOSALS_ACCEPT_ALL) as Promise<AcceptAllProposalsResult>,
  },

  history: {
    list: (options?: ListProposalHistoryOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.HISTORY_LIST, options) as Promise<ProposalHistorySummary[]>,
    get: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.HISTORY_GET, id) as Promise<ProposalHistoryEntry | null>,
    revert: (id: string, options?: RevertProposalHistoryOptions) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.HISTORY_REVERT,
        id,
        options,
      ) as Promise<RevertProposalHistoryResult>,
    clear: () => ipcRenderer.invoke(IPC_CHANNELS.HISTORY_CLEAR) as Promise<void>,
  },

  mcp: {
    start: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_START) as Promise<McpStatus>,
    stop: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_STOP) as Promise<McpStatus>,
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_GET_STATUS) as Promise<McpStatus>,
    regenerateToken: () =>
      ipcRenderer.invoke(IPC_CHANNELS.MCP_REGENERATE_TOKEN) as Promise<McpStatus>,
    getAgents: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_GET_AGENTS) as Promise<McpAgentsSnapshot>,
    installAgent: (agentId: McpInstallableAgentId) =>
      ipcRenderer.invoke(IPC_CHANNELS.MCP_INSTALL_AGENT, agentId) as Promise<McpInstallAgentResult>,
  },

  shell: {
    openExternal: (url: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, url) as Promise<boolean>,
  },

  onTreeUpdated: (listener) => subscribe(IPC_CHANNELS.EVENT_TREE_UPDATED, listener),
  onWorkspacesUpdated: (listener) => subscribe(IPC_CHANNELS.EVENT_WORKSPACES_UPDATED, listener),
  onFileAutoSaved: (listener) => subscribe(IPC_CHANNELS.EVENT_FILE_AUTO_SAVED, listener),
  onFileAutoSaveError: (listener) => subscribe(IPC_CHANNELS.EVENT_FILE_AUTO_SAVE_ERROR, listener),
  onFileReloaded: (listener) => subscribe(IPC_CHANNELS.EVENT_FILE_RELOADED, listener),
  onExternalConflict: (listener) => subscribe(IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT, listener),
  onProposalsUpdated: (listener) =>
    subscribe(IPC_CHANNELS.EVENT_PROPOSALS_UPDATED, (proposals) => listener([...proposals])),
  onProposalHistoryUpdated: (listener) =>
    subscribe(IPC_CHANNELS.EVENT_PROPOSAL_HISTORY_UPDATED, (entries) => listener([...entries])),
  onMcpStatusChanged: (listener) => subscribe(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, listener),
};

contextBridge.exposeInMainWorld("saphren", api);
