import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } from "electron";
import { ProposalHistoryStore, TrashStore, WorkspaceRegistry } from "@core/index";
import { McpConfigStore } from "@mcp/index";
import {
  IPC_CHANNELS,
  type CloseActiveFileOptions,
  type CreateFileOptions,
  type CreateWorkspaceInput,
  type DeleteEntryKind,
  type DeleteEntryOptions,
  type IpcEventChannel,
  type IpcEventPayloadMap,
  type ListProposalHistoryOptions,
  type McpInstallableAgentId,
  type OpenFileOptions,
  type RestoreTrashEntryOptions,
  type RevertProposalHistoryOptions,
  type SaveActiveFileOptions,
  type TreeContextMenuAction,
  type WorkspaceSearchOptions,
} from "@shared/ipc";
import { AppController, type AutoSaveFlushResult } from "./app-controller";
import { ElectronBoardConverter } from "./board-converter";
import { parseSafeExternalUrl } from "./external-url";

const WINDOW_BG_LIGHT = "#ffffff";
const WINDOW_BG_DARK = "#101012";

function getWindowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? WINDOW_BG_DARK : WINDOW_BG_LIGHT;
}

function getAppWindows(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter(
    (win) => !win.isDestroyed() && !(boardConverter?.isConverterWindow(win) ?? false),
  );
}

function syncWindowBackgroundColors(): void {
  const color = getWindowBackgroundColor();
  for (const win of getAppWindows()) {
    win.setBackgroundColor(color);
  }
}

function broadcastEvent<K extends IpcEventChannel>(
  channel: K,
  payload: IpcEventPayloadMap[K],
): void {
  for (const win of getAppWindows()) {
    if (!win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

async function pickFolder(): Promise<string | null> {
  const focused = BrowserWindow.getFocusedWindow();
  const owner =
    focused && !focused.isDestroyed() && !(boardConverter?.isConverterWindow(focused) ?? false)
      ? focused
      : getAppWindows()[0];
  const options: Electron.OpenDialogOptions = {
    properties: ["openDirectory", "createDirectory"],
  };
  const result = owner
    ? await dialog.showOpenDialog(owner, options)
    : await dialog.showOpenDialog(options);

  return result.canceled ? null : (result.filePaths[0] ?? null);
}

let controller: AppController | null = null;
let boardConverter: ElectronBoardConverter | null = null;

function createAppController(): AppController {
  const userDataDir = app.getPath("userData");
  const registry = new WorkspaceRegistry({
    registryFilePath: join(userDataDir, "workspaces.json"),
    defaultWorkspacesDir: join(app.getPath("home"), "Saphren"),
  });
  const mcpConfigStore = new McpConfigStore({
    configFilePath: join(userDataDir, "mcp.json"),
  });
  const proposalHistoryStore = new ProposalHistoryStore({
    historyDir: join(userDataDir, "proposal-history"),
  });
  const trashStore = new TrashStore({
    trashDir: join(userDataDir, "trash"),
  });
  boardConverter = new ElectronBoardConverter({
    preloadPath: join(__dirname, "../preload/index.js"),
    loadConverterWindow: async (win) => {
      const rendererUrl = process.env["ELECTRON_RENDERER_URL"];
      if (!app.isPackaged && rendererUrl) {
        const url = new URL(rendererUrl);
        url.searchParams.set("mode", "board-converter");
        await win.loadURL(url.toString());
      } else {
        await win.loadFile(join(__dirname, "../renderer/index.html"), {
          query: { mode: "board-converter" },
        });
      }
    },
  });

  return new AppController({
    pickFolder,
    revealPath: (targetPath) => {
      shell.showItemInFolder(targetPath);
    },
    trashItem: (targetPath) => shell.trashItem(targetPath),
    registry,
    mcpConfigStore,
    proposalHistoryStore,
    trashStore,
    boardConverter,
    emit: broadcastEvent,
    onWatcherError: (error) => {
      console.error("[saphren] workspace watcher error:", error);
    },
    onHistoryError: (error) => {
      console.error("[saphren] proposal history error:", error);
    },
    onTrashError: (error) => {
      console.error("[saphren] trash store error:", error);
    },
  });
}

function registerIpcHandlers(appController: AppController): void {
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_BOOTSTRAP, () => appController.bootstrapWorkspace());
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_LIST, () => appController.listWorkspaces());
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_CREATE, (_event, input: CreateWorkspaceInput) =>
    appController.createWorkspace(input),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_SWITCH, (_event, id: string) =>
    appController.switchWorkspace(id),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_REMOVE, (_event, id: string) =>
    appController.removeWorkspace(id),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_PICK_FOLDER, () => appController.pickFolder());
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_OPEN_FOLDER_PATH, (_event, folderPath: string) =>
    appController.openFolderPath(folderPath),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_REVEAL, (_event, id: string) =>
    appController.revealWorkspace(id),
  );
  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SEARCH,
    (_event, query: string, options?: WorkspaceSearchOptions) =>
      appController.searchWorkspace(query, options),
  );

  ipcMain.handle(
    IPC_CHANNELS.FILE_OPEN,
    (_event, relPath: string, options?: OpenFileOptions) =>
      appController.openFile(relPath, options),
  );
  ipcMain.handle(IPC_CHANNELS.FILE_CLOSE, (_event, options?: CloseActiveFileOptions) =>
    appController.closeFile(options),
  );
  ipcMain.handle(IPC_CHANNELS.FILE_UPDATE_BUFFER, (_event, content: string) =>
    appController.updateBuffer(content),
  );
  ipcMain.handle(IPC_CHANNELS.FILE_SAVE, (_event, options?: SaveActiveFileOptions) =>
    appController.saveFile(options),
  );
  ipcMain.handle(IPC_CHANNELS.FILE_RELOAD_FROM_DISK, () => appController.reloadFileFromDisk());
  ipcMain.handle(IPC_CHANNELS.FILE_RENAME, (_event, newFileName: string) =>
    appController.renameFile(newFileName),
  );
  ipcMain.handle(
    IPC_CHANNELS.FILE_RENAME_PATH,
    (_event, oldPath: string, newFileName: string) =>
      appController.renameFileAtPath(oldPath, newFileName),
  );
  ipcMain.handle(IPC_CHANNELS.FILE_CREATE, (_event, options?: CreateFileOptions) =>
    appController.createFile(options),
  );
  ipcMain.handle(IPC_CHANNELS.FILE_MOVE, (_event, oldPath: string, destParentDir: string) =>
    appController.moveFile(oldPath, destParentDir),
  );

  ipcMain.handle(IPC_CHANNELS.FOLDER_CREATE, (_event, parentDir?: string) =>
    appController.createFolder(parentDir),
  );
  ipcMain.handle(
    IPC_CHANNELS.FOLDER_RENAME,
    (_event, oldPath: string, newFolderName: string) =>
      appController.renameFolder(oldPath, newFolderName),
  );
  ipcMain.handle(IPC_CHANNELS.FOLDER_MOVE, (_event, oldPath: string, destParentDir: string) =>
    appController.moveFolder(oldPath, destParentDir),
  );

  ipcMain.handle(
    IPC_CHANNELS.ENTRY_INSPECT_DELETE,
    (_event, relPath: string, kind: DeleteEntryKind) => appController.inspectDelete(relPath, kind),
  );
  ipcMain.handle(
    IPC_CHANNELS.ENTRY_DELETE,
    (_event, relPath: string, kind: DeleteEntryKind, options?: DeleteEntryOptions) =>
      appController.deleteEntry(relPath, kind, options),
  );
  ipcMain.handle(
    IPC_CHANNELS.ENTRY_SHOW_CONTEXT_MENU,
    (event, relPath: string, kind: DeleteEntryKind): Promise<TreeContextMenuAction | null> => {
      const win = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow();
      if (!win || win.isDestroyed()) {
        return Promise.resolve(null);
      }

      const revealLabel =
        process.platform === "darwin" ? "Reveal in Finder" : "Reveal in File Manager";

      return new Promise<TreeContextMenuAction | null>((resolve) => {
        let settled = false;
        let selected: TreeContextMenuAction | null = null;
        const settle = (action: TreeContextMenuAction | null): void => {
          if (settled) {
            return;
          }
          settled = true;
          resolve(action);
        };

        const pick = (action: TreeContextMenuAction) => {
          selected = action;
          settle(action);
        };

        const revealItem: Electron.MenuItemConstructorOptions = {
          label: revealLabel,
          click: () => {
            void appController.revealEntry(relPath, kind).catch(() => {});
            settle(null);
          },
        };

        const template: Electron.MenuItemConstructorOptions[] =
          kind === "folder"
            ? [
                { label: "New note", click: () => pick("new-file") },
                { label: "New board", click: () => pick("new-board") },
                { label: "New folder", click: () => pick("new-folder") },
                { type: "separator" },
                revealItem,
                { type: "separator" },
                { label: "Rename...", click: () => pick("rename") },
                { label: "Delete", click: () => pick("delete") },
              ]
            : [
                revealItem,
                { type: "separator" },
                { label: "Rename...", click: () => pick("rename") },
                { label: "Delete", click: () => pick("delete") },
              ];

        const menu = Menu.buildFromTemplate(template);
        menu.popup({
          window: win,
          callback: () => {
            // Defer one tick so macOS click callbacks fire before dismissal settles null.
            setTimeout(() => settle(selected), 0);
          },
        });
      });
    },
  );

  ipcMain.handle(IPC_CHANNELS.TRASH_LIST, () => appController.listTrash());
  ipcMain.handle(
    IPC_CHANNELS.TRASH_RESTORE,
    (_event, id: string, options?: RestoreTrashEntryOptions) =>
      appController.restoreTrashEntry(id, options),
  );
  ipcMain.handle(IPC_CHANNELS.TRASH_DELETE_PERMANENTLY, (_event, id: string) =>
    appController.deleteTrashEntryPermanently(id),
  );
  ipcMain.handle(IPC_CHANNELS.TRASH_EMPTY, () => appController.emptyTrash());

  ipcMain.handle(
    IPC_CHANNELS.HISTORY_LIST,
    (_event, options?: ListProposalHistoryOptions) => appController.listProposalHistory(options),
  );
  ipcMain.handle(IPC_CHANNELS.HISTORY_GET, (_event, id: string) =>
    appController.getProposalHistoryEntry(id),
  );
  ipcMain.handle(
    IPC_CHANNELS.HISTORY_REVERT,
    (_event, id: string, options?: RevertProposalHistoryOptions) =>
      appController.revertProposalHistory(id, options),
  );
  ipcMain.handle(IPC_CHANNELS.HISTORY_CLEAR, () => appController.clearProposalHistory());

  ipcMain.handle(IPC_CHANNELS.MCP_START, () => appController.startMcp());
  ipcMain.handle(IPC_CHANNELS.MCP_STOP, () => appController.stopMcp());
  ipcMain.handle(IPC_CHANNELS.MCP_RETRY, () => appController.retryMcp());
  ipcMain.handle(IPC_CHANNELS.MCP_GET_STATUS, () => appController.getMcpStatus());
  ipcMain.handle(IPC_CHANNELS.MCP_REGENERATE_TOKEN, () => appController.regenerateMcpToken());
  ipcMain.handle(IPC_CHANNELS.MCP_GET_AGENTS, () => appController.getMcpAgents());
  ipcMain.handle(IPC_CHANNELS.MCP_INSTALL_AGENT, (_event, agentId: McpInstallableAgentId) =>
    appController.installMcpAgent(agentId),
  );

  ipcMain.handle(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, async (_event, rawUrl: unknown) => {
    if (typeof rawUrl !== "string") {
      return false;
    }
    const safeUrl = parseSafeExternalUrl(rawUrl);
    if (!safeUrl) {
      return false;
    }
    await shell.openExternal(safeUrl);
    return true;
  });

  ipcMain.handle(IPC_CHANNELS.THEME_SET_SOURCE, (_event, rawSource: unknown) => {
    if (rawSource === "light" || rawSource === "dark" || rawSource === "system") {
      nativeTheme.themeSource = rawSource;
      syncWindowBackgroundColors();
    }
  });
}

function createWindow(): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: getWindowBackgroundColor(),
    title: "Saphren",
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 16, y: 13 },
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.on("ready-to-show", () => {
    mainWindow.show();
  });

  mainWindow.on("blur", () => {
    controller?.flushAutoSave();
  });

  mainWindow.on("close", (event) => {
    if (isQuitting || !controller) {
      return;
    }
    const flushResult = controller.flushAutoSave();
    if (
      process.platform !== "darwin" &&
      getAppWindows().length <= 1 &&
      (flushResult.status === "conflict" || flushResult.status === "error")
    ) {
      event.preventDefault();
      promptQuitDespiteUnsavedChanges(flushResult, mainWindow);
    }
  });

  mainWindow.on("closed", () => {
    if (process.platform !== "darwin" && getAppWindows().length === 0) {
      boardConverter?.dispose();
    }
  });

  const rendererUrl = process.env["ELECTRON_RENDERER_URL"];
  if (!app.isPackaged && rendererUrl) {
    void mainWindow.loadURL(rendererUrl);
  } else {
    void mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }

  return mainWindow;
}

let isQuitting = false;
let isConfirmingQuit = false;

function finalizeQuit(): void {
  if (isQuitting || !controller) {
    return;
  }
  isQuitting = true;
  void controller.dispose().finally(() => {
    app.quit();
  });
}

function promptQuitDespiteUnsavedChanges(
  flushResult: Extract<AutoSaveFlushResult, { readonly status: "conflict" | "error" }>,
  owner?: BrowserWindow,
): void {
  if (isConfirmingQuit || isQuitting) {
    return;
  }
  isConfirmingQuit = true;

  const filePath =
    flushResult.status === "conflict" ? flushResult.buffer.path : flushResult.path;
  const detail =
    flushResult.status === "conflict"
      ? `"${filePath}" was modified or deleted on disk and could not be auto-saved. Quitting now will discard your unsaved local edits.`
      : `"${filePath}" could not be saved: ${flushResult.message}. Quitting now will discard your unsaved local edits.`;

  const options: Electron.MessageBoxOptions = {
    type: "warning",
    buttons: ["Cancel", "Quit anyway"],
    defaultId: 0,
    cancelId: 0,
    title: "Unsaved changes could not be saved",
    message: `Could not auto-save ${filePath}`,
    detail,
  };

  const targetWindow =
    owner && !owner.isDestroyed()
      ? owner
      : (BrowserWindow.getFocusedWindow() ?? getAppWindows()[0]);
  const prompt =
    targetWindow && !targetWindow.isDestroyed()
      ? dialog.showMessageBox(targetWindow, options)
      : dialog.showMessageBox(options);

  void prompt
    .then(({ response }) => {
      isConfirmingQuit = false;
      if (response === 1) {
        finalizeQuit();
      }
    })
    .catch(() => {
      isConfirmingQuit = false;
    });
}

app.on("before-quit", (event) => {
  if (isQuitting || !controller) {
    return;
  }
  // Hold process exit until pending auto-save flushes and watcher/MCP shut down cleanly.
  event.preventDefault();
  const flushResult = controller.flushAutoSave();
  if (flushResult.status === "conflict" || flushResult.status === "error") {
    promptQuitDespiteUnsavedChanges(flushResult);
    return;
  }
  finalizeQuit();
});

void app.whenReady().then(() => {
  nativeTheme.on("updated", syncWindowBackgroundColors);
  controller = createAppController();
  registerIpcHandlers(controller);
  createWindow();
  void controller.bootstrapMcp();

  app.on("activate", () => {
    if (getAppWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
