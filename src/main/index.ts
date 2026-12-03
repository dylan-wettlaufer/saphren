import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import {
  IPC_CHANNELS,
  type AcceptProposalOptions,
  type CloseActiveFileOptions,
  type CreateFileOptions,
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
    properties: ["openDirectory"],
  };
  const result = owner
    ? await dialog.showOpenDialog(owner, options)
    : await dialog.showOpenDialog(options);

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  return result.filePaths[0] ?? null;
}

const controller = new AppController({
  pickFolder,
  emit: broadcastEvent,
  onWatcherError: (error) => {
    console.error("[saphren] workspace watcher error:", error);
  },
});

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.GET_APP_INFO, () => controller.getAppInfo());

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_OPEN_FOLDER, () => controller.openFolder());
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_LIST_FILES, () => controller.listFiles());

  ipcMain.handle(
    IPC_CHANNELS.FILE_OPEN,
    (_event, relPath: string, options?: OpenFileOptions) => controller.openFile(relPath, options),
  );
  ipcMain.handle(IPC_CHANNELS.FILE_CLOSE, (_event, options?: CloseActiveFileOptions) =>
    controller.closeFile(options),
  );
  ipcMain.handle(IPC_CHANNELS.FILE_UPDATE_BUFFER, (_event, content: string) =>
    controller.updateBuffer(content),
  );
  ipcMain.handle(IPC_CHANNELS.FILE_SAVE, (_event, options?: SaveActiveFileOptions) =>
    controller.saveFile(options),
  );
  ipcMain.handle(IPC_CHANNELS.FILE_RELOAD_FROM_DISK, () => controller.reloadFileFromDisk());
  ipcMain.handle(IPC_CHANNELS.FILE_RENAME, (_event, newFileName: string) =>
    controller.renameFile(newFileName),
  );
  ipcMain.handle(IPC_CHANNELS.FILE_CREATE, (_event, options?: CreateFileOptions) =>
    controller.createFile(options),
  );

  ipcMain.handle(IPC_CHANNELS.FOLDER_CREATE, (_event, parentDir?: string) =>
    controller.createFolder(parentDir),
  );
  ipcMain.handle(
    IPC_CHANNELS.FOLDER_RENAME,
    (_event, oldPath: string, newFolderName: string) =>
      controller.renameFolder(oldPath, newFolderName),
  );

  ipcMain.handle(IPC_CHANNELS.PROPOSALS_LIST, () => controller.listProposals());
  ipcMain.handle(
    IPC_CHANNELS.PROPOSALS_ACCEPT,
    (_event, id: string, options?: AcceptProposalOptions) =>
      controller.acceptProposal(id, options),
  );
  ipcMain.handle(IPC_CHANNELS.PROPOSALS_REJECT, (_event, id: string) =>
    controller.rejectProposal(id),
  );
  ipcMain.handle(IPC_CHANNELS.PROPOSALS_ACCEPT_ALL, () => controller.acceptAllProposals());

  ipcMain.handle(IPC_CHANNELS.MCP_START, () => controller.startMcp());
  ipcMain.handle(IPC_CHANNELS.MCP_STOP, () => controller.stopMcp());
  ipcMain.handle(IPC_CHANNELS.MCP_GET_STATUS, () => controller.getMcpStatus());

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
  if (isQuitting) {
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
  registerIpcHandlers();
  createWindow();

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
