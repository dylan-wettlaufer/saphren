import { useCallback, useEffect, useRef, useState } from "react";
import type { McpStatus, OpenFileBuffer } from "@shared/ipc";

const BUFFER_SYNC_DEBOUNCE_MS = 100;

const INITIAL_MCP_STATUS: McpStatus = {
  running: false,
  url: null,
  port: null,
  token: null,
};

export type PendingNavigation =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "workspace" };

export interface WorkspaceControllerState {
  readonly workspaceRoot: string | null;
  readonly files: readonly string[];
  readonly openFile: OpenFileBuffer | null;
  readonly reloadVersion: number;
  readonly mcpStatus: McpStatus;
  readonly pendingNavigation: PendingNavigation | null;
  readonly notice: string | null;
  readonly isSaving: boolean;
  readonly openFolder: () => Promise<void>;
  readonly selectFile: (relPath: string) => Promise<void>;
  readonly updateEditorContent: (content: string) => void;
  readonly saveActiveFile: () => Promise<boolean>;
  readonly confirmSaveAndSwitch: () => Promise<void>;
  readonly confirmDiscardAndSwitch: () => Promise<void>;
  readonly cancelPendingNavigation: () => void;
  readonly clearNotice: () => void;
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export function useWorkspace(): WorkspaceControllerState {
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [files, setFiles] = useState<readonly string[]>([]);
  const [openFile, setOpenFile] = useState<OpenFileBuffer | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [mcpStatus, setMcpStatus] = useState<McpStatus>(INITIAL_MCP_STATUS);
  const [pendingNavigation, setPendingNavigation] = useState<PendingNavigation | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const openFileRef = useRef<OpenFileBuffer | null>(null);
  const pendingNavigationRef = useRef<PendingNavigation | null>(null);
  const pendingBufferRef = useRef<{ path: string; content: string } | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightSyncRef = useRef<Promise<OpenFileBuffer | null> | null>(null);
  const savingRef = useRef(false);

  const setActiveOpenFile = useCallback((next: OpenFileBuffer | null) => {
    openFileRef.current = next;
    setOpenFile(next);
  }, []);

  const setModalNavigation = useCallback((next: PendingNavigation | null) => {
    pendingNavigationRef.current = next;
    setPendingNavigation(next);
  }, []);

  const clearPendingBuffer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingBufferRef.current = null;
  }, []);

  const flushPendingBuffer = useCallback(async (): Promise<OpenFileBuffer | null> => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    if (inFlightSyncRef.current) {
      await inFlightSyncRef.current;
    }

    const api = window.saphren;
    if (!api) {
      return openFileRef.current;
    }

    // Drain any keystrokes queued while an earlier updateBuffer IPC call was in flight.
    while (pendingBufferRef.current !== null) {
      const pending = pendingBufferRef.current;
      pendingBufferRef.current = null;

      if (openFileRef.current?.path !== pending.path) {
        continue;
      }

      const syncTask = api.file
        .updateBuffer(pending.content)
        .then((updated) => {
          if (openFileRef.current?.path === updated.path) {
            setActiveOpenFile(updated);
          }
          return openFileRef.current;
        })
        .catch((error: unknown) => {
          setNotice(getErrorMessage(error, "Failed to sync editor changes."));
          return openFileRef.current;
        })
        .finally(() => {
          if (inFlightSyncRef.current === syncTask) {
            inFlightSyncRef.current = null;
          }
        });

      inFlightSyncRef.current = syncTask;
      await syncTask;
    }

    return openFileRef.current;
  }, [setActiveOpenFile]);

  const openFileDirectly = useCallback(
    async (relPath: string, discardDirty: boolean): Promise<void> => {
      const api = window.saphren;
      if (!api) {
        return;
      }

      clearPendingBuffer();
      try {
        const buffer = await api.file.open(
          relPath,
          discardDirty ? { discardDirty: true } : undefined,
        );
        setNotice(null);
        setActiveOpenFile(buffer);
        setReloadVersion((version) => version + 1);
      } catch (error: unknown) {
        setNotice(getErrorMessage(error, `Could not open ${relPath}.`));
      }
    },
    [clearPendingBuffer, setActiveOpenFile],
  );

  const openFolderDirectly = useCallback(async (): Promise<void> => {
    const api = window.saphren;
    if (!api) {
      return;
    }

    try {
      const snapshot = await api.workspace.openFolder();
      if (!snapshot) {
        return;
      }
      clearPendingBuffer();
      setNotice(null);
      setWorkspaceRoot(snapshot.root);
      setFiles(snapshot.files);
      setActiveOpenFile(null);
    } catch (error: unknown) {
      setNotice(getErrorMessage(error, "Could not open folder."));
    }
  }, [clearPendingBuffer, setActiveOpenFile]);

  const updateEditorContent = useCallback(
    (content: string) => {
      const active = openFileRef.current;
      if (!active) {
        return;
      }

      pendingBufferRef.current = { path: active.path, content };
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        void flushPendingBuffer();
      }, BUFFER_SYNC_DEBOUNCE_MS);
    },
    [flushPendingBuffer],
  );

  const saveActiveFile = useCallback(async (): Promise<boolean> => {
    const api = window.saphren;
    if (!api || !openFileRef.current || savingRef.current) {
      return false;
    }

    savingRef.current = true;
    setIsSaving(true);
    try {
      const latest = await flushPendingBuffer();
      if (!latest) {
        return false;
      }

      const result = await api.file.save();
      if (result.status === "saved") {
        setActiveOpenFile(result.buffer);
        setNotice(null);
        return true;
      }

      // Preserve the live CodeMirror document; do not bump reloadVersion on conflict.
      setActiveOpenFile(result.buffer);
      setNotice("File changed on disk since last load. Save blocked to protect external edits.");
      return false;
    } catch (error: unknown) {
      setNotice(getErrorMessage(error, "Failed to save file."));
      return false;
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  }, [flushPendingBuffer, setActiveOpenFile]);

  const selectFile = useCallback(
    async (relPath: string): Promise<void> => {
      if (openFileRef.current?.path === relPath) {
        return;
      }

      // Flush pending keystrokes before checking dirty state to avoid the 100ms debounce race.
      const latest = await flushPendingBuffer();
      if (latest?.isDirty) {
        setModalNavigation({ kind: "file", path: relPath });
        return;
      }

      await openFileDirectly(relPath, false);
    },
    [flushPendingBuffer, openFileDirectly, setModalNavigation],
  );

  const openFolder = useCallback(async (): Promise<void> => {
    const latest = await flushPendingBuffer();
    if (latest?.isDirty) {
      setModalNavigation({ kind: "workspace" });
      return;
    }

    await openFolderDirectly();
  }, [flushPendingBuffer, openFolderDirectly, setModalNavigation]);

  const confirmSaveAndSwitch = useCallback(async (): Promise<void> => {
    const target = pendingNavigationRef.current;
    if (!target) {
      return;
    }

    const saved = await saveActiveFile();
    setModalNavigation(null);
    if (!saved) {
      return;
    }

    if (target.kind === "file") {
      await openFileDirectly(target.path, false);
    } else {
      await openFolderDirectly();
    }
  }, [openFileDirectly, openFolderDirectly, saveActiveFile, setModalNavigation]);

  const confirmDiscardAndSwitch = useCallback(async (): Promise<void> => {
    const target = pendingNavigationRef.current;
    if (!target) {
      return;
    }

    setModalNavigation(null);
    if (target.kind === "file") {
      clearPendingBuffer();
      await openFileDirectly(target.path, true);
    } else {
      await openFolderDirectly();
    }
  }, [clearPendingBuffer, openFileDirectly, openFolderDirectly, setModalNavigation]);

  const cancelPendingNavigation = useCallback(() => {
    setModalNavigation(null);
  }, [setModalNavigation]);

  const clearNotice = useCallback(() => {
    setNotice(null);
  }, []);

  useEffect(() => {
    const api = window.saphren;
    if (!api) {
      return;
    }

    let cancelled = false;
    void api.mcp.getStatus().then((status) => {
      if (!cancelled) {
        setMcpStatus(status);
      }
    });

    const unsubTree = api.onTreeUpdated((event) => {
      setFiles(event.files);
      const active = openFileRef.current;
      // Core closes clean active files deleted on disk without emitting file:reloaded.
      if (
        active &&
        !active.isDirty &&
        pendingBufferRef.current === null &&
        !event.files.includes(active.path)
      ) {
        setActiveOpenFile(null);
      }
    });

    const unsubReload = api.onFileReloaded((buffer) => {
      clearPendingBuffer();
      setActiveOpenFile(buffer);
      setReloadVersion((version) => version + 1);
      setNotice(null);
    });

    const unsubConflict = api.onExternalConflict((buffer) => {
      // Never bump reloadVersion on external conflict so unsaved CodeMirror edits remain intact.
      setActiveOpenFile(buffer);
      setNotice("This file changed on disk while you have unsaved edits.");
    });

    const unsubMcp = api.onMcpStatusChanged((status) => {
      setMcpStatus(status);
    });

    return () => {
      cancelled = true;
      clearPendingBuffer();
      unsubTree();
      unsubReload();
      unsubConflict();
      unsubMcp();
    };
  }, [clearPendingBuffer, setActiveOpenFile]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || pendingNavigationRef.current !== null) {
        return;
      }

      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey || event.shiftKey) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === "s" && openFileRef.current) {
        event.preventDefault();
        void saveActiveFile();
      } else if (key === "o") {
        event.preventDefault();
        void openFolder();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [openFolder, saveActiveFile]);

  return {
    workspaceRoot,
    files,
    openFile,
    reloadVersion,
    mcpStatus,
    pendingNavigation,
    notice,
    isSaving,
    openFolder,
    selectFile,
    updateEditorContent,
    saveActiveFile,
    confirmSaveAndSwitch,
    confirmDiscardAndSwitch,
    cancelPendingNavigation,
    clearNotice,
  };
}
