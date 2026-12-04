import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { WorkspaceRegistry } from "@core/index";
import { McpConfigStore } from "@mcp/index";
import {
  IPC_CHANNELS,
  type AcceptProposalOptions,
  type CloseActiveFileOptions,
  type CreateFileOptions,
  type CreateWorkspaceInput,
  type IpcEventChannel,
  type IpcEventPayloadMap,
  type OpenFileOptions,
  type SaveActiveFileOptions,
} from "@shared/ipc";
import { AppController } from "./app-controller";
import { parseSafeExternalUrl } from "./external-url";

function broadcastEvent<K extends IpcEventChannel>(
  channel: K,
  payload: IpcEventPayloadMap[K],
): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

async function pickFolder(): Promise<string | null> {
  const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const options: Electron.OpenDialogOptions = {
    properties: ["openDirectory", "createDirectory"],
  };
  const result = owner
    ? await dialog.showOpenDialog(owner, options)
    : await dialog.showOpenDialog(options);

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  return result.filePaths[0] ?? null;
}

let controller: AppController | null = null;

function createAppController(): AppController {
  const userDataDir = app.getPath("userData");
  const registry = new WorkspaceRegistry({
    registryFilePath: join(userDataDir, "workspaces.json"),
    defaultWorkspacesDir: join(app.getPath("home"), "Saphren"),
  });
  const mcpConfigStore = new McpConfigStore({
    configFilePath: join(userDataDir, "mcp.json"),
  });

  return new AppController({
    pickFolder,
    revealPath: (targetPath) => {
      shell.showItemInFolder(targetPath);
    },
    registry,
    mcpConfigStore,
    emit: broadcastEvent,
    onWatcherError: (error) => {
      console.error("[saphren] workspace watcher error:", error);
    },
  });
}

function registerIpcHandlers(appController: AppController): void {
  ipcMain.handle(IPC_CHANNELS.GET_APP_INFO, () => appController.getAppInfo());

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
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_OPEN_FOLDER, () => appController.openFolder());
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_OPEN_FOLDER_PATH, (_event, folderPath: string) =>
    appController.openFolderPath(folderPath),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_REVEAL, (_event, id: string) =>
    appController.revealWorkspace(id),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_LIST_FILES, () => appController.listFiles());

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
  ipcMain.handle(IPC_CHANNELS.FILE_CREATE, (_event, options?: CreateFileOptions) =>
    appController.createFile(options),
  );

  ipcMain.handle(IPC_CHANNELS.FOLDER_CREATE, (_event, parentDir?: string) =>
    appController.createFolder(parentDir),
  );
  ipcMain.handle(
    IPC_CHANNELS.FOLDER_RENAME,
    (_event, oldPath: string, newFolderName: string) =>
      appController.renameFolder(oldPath, newFolderName),
  );

  ipcMain.handle(IPC_CHANNELS.PROPOSALS_LIST, () => appController.listProposals());
  ipcMain.handle(
    IPC_CHANNELS.PROPOSALS_ACCEPT,
    (_event, id: string, options?: AcceptProposalOptions) =>
      appController.acceptProposal(id, options),
  );
  ipcMain.handle(IPC_CHANNELS.PROPOSALS_REJECT, (_event, id: string) =>
    appController.rejectProposal(id),
  );
  ipcMain.handle(IPC_CHANNELS.PROPOSALS_ACCEPT_ALL, () => appController.acceptAllProposals());

  ipcMain.handle(IPC_CHANNELS.MCP_START, () => appController.startMcp());
  ipcMain.handle(IPC_CHANNELS.MCP_STOP, () => appController.stopMcp());
  ipcMain.handle(IPC_CHANNELS.MCP_GET_STATUS, () => appController.getMcpStatus());
  ipcMain.handle(IPC_CHANNELS.MCP_REGENERATE_TOKEN, () => appController.regenerateMcpToken());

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
}

function createWindow(): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: "#1C1C1C",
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

  const rendererUrl = process.env["ELECTRON_RENDERER_URL"];
  if (!app.isPackaged && rendererUrl) {
    void mainWindow.loadURL(rendererUrl);
  } else {
    void mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }

  return mainWindow;
}

let isQuitting = false;

app.on("before-quit", (event) => {
  if (isQuitting || !controller) {
    return;
  }
  // Hold process exit until the file watcher and MCP HTTP server shut down cleanly.
  event.preventDefault();
  isQuitting = true;
  void controller.dispose().finally(() => {
    app.quit();
  });
});

void app.whenReady().then(() => {
  controller = createAppController();
  registerIpcHandlers(controller);
  createWindow();
  void controller.bootstrapMcp();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
