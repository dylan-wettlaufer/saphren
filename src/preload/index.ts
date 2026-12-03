import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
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
  type SaphrenApi,
  type SaveActiveFileOptions,
  type SaveActiveFileResult,
  type Unsubscribe,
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
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.GET_APP_INFO) as Promise<AppInfo>,

  workspace: {
    openFolder: () =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_OPEN_FOLDER) as Promise<WorkspaceSnapshot | null>,
    listFiles: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_LIST_FILES) as Promise<string[]>,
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
    create: (options?: CreateFileOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.FILE_CREATE, options) as Promise<CreateFileResult>,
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

  mcp: {
    start: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_START) as Promise<McpStatus>,
    stop: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_STOP) as Promise<McpStatus>,
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_GET_STATUS) as Promise<McpStatus>,
  },

  shell: {
    openExternal: (url: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, url) as Promise<boolean>,
  },

  onTreeUpdated: (listener) => subscribe(IPC_CHANNELS.EVENT_TREE_UPDATED, listener),
  onFileReloaded: (listener) => subscribe(IPC_CHANNELS.EVENT_FILE_RELOADED, listener),
  onExternalConflict: (listener) => subscribe(IPC_CHANNELS.EVENT_EXTERNAL_CONFLICT, listener),
  onProposalsUpdated: (listener) =>
    subscribe(IPC_CHANNELS.EVENT_PROPOSALS_UPDATED, (proposals) => listener([...proposals])),
  onMcpStatusChanged: (listener) => subscribe(IPC_CHANNELS.EVENT_MCP_STATUS_CHANGED, listener),
};

contextBridge.exposeInMainWorld("saphren", api);
