import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AppInfo,
  McpStatus,
  OpenFileBuffer,
  PendingChange,
} from "@shared/ipc";
import type {
  AcceptAllNotice,
  ExternalConflictState,
  ProposalViewMode,
  StaleProposalConflict,
  UnsavedSwitchGuard,
} from "../types";

const INITIAL_MCP_STATUS: McpStatus = {
  running: false,
  url: null,
  port: null,
  token: null,
  connectedClients: 0,
};

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    // Strip Electron's `Error invoking remote method '...': ` prefix when present.
    return err.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "");
  }
  return String(err);
}

function isNotFoundError(err: unknown): boolean {
  return /not found|NotFound/i.test(getErrorMessage(err));
}

function isUnsavedChangesError(err: unknown): boolean {
  return /unsaved changes|UnsavedChanges/i.test(getErrorMessage(err));
}

export interface RenameFileOutcome {
  readonly ok: boolean;
  readonly error?: string;
}

export interface RenameFolderOutcome {
  readonly ok: boolean;
  readonly newPath?: string;
  readonly error?: string;
}

export interface UseWorkspaceResult {
  appInfo: AppInfo | null;
  workspaceRoot: string | null;
  files: readonly string[];
  folders: readonly string[];
  openFile: OpenFileBuffer | null;
  documentId: number;
  reloadVersion: number;
  autoFocusTitle: boolean;
  proposals: readonly PendingChange[];
  proposalsByPath: ReadonlyMap<string, PendingChange>;
  activeProposal: PendingChange | null;
  proposalViewMode: ProposalViewMode;
  setProposalViewMode: (mode: ProposalViewMode) => void;
  staleConflicts: ReadonlyMap<string, StaleProposalConflict>;
  activeStaleConflict: StaleProposalConflict | null;
  externalConflict: ExternalConflictState | null;
  acceptAllNotice: AcceptAllNotice | null;
  dismissAcceptAllNotice: () => void;
  unsavedSwitchGuard: UnsavedSwitchGuard | null;
  cancelUnsavedSwitch: () => void;
  confirmDiscardAndSwitch: () => Promise<void>;
  confirmSaveAndSwitch: () => Promise<void>;
  mcpStatus: McpStatus;
  mcpBusy: boolean;
  proposalBusy: boolean;
  errorMessage: string | null;
  clearError: () => void;
  openFolder: () => Promise<void>;
  selectFile: (relPath: string, options?: { discardDirty?: boolean }) => Promise<void>;
  createFile: (parentDir?: string, options?: { discardDirty?: boolean }) => Promise<string | null>;
  createFolder: (parentDir?: string) => Promise<string | null>;
  updateContent: (content: string) => void;
  saveFile: (options?: { force?: boolean }) => Promise<boolean>;
  reloadFileFromDisk: () => Promise<void>;
  closeFile: (options?: { discardDirty?: boolean }) => Promise<void>;
  renameFile: (newName: string) => Promise<RenameFileOutcome>;
  renameFolder: (oldPath: string, newName: string) => Promise<RenameFolderOutcome>;
  acceptProposal: (id: string, force?: boolean) => Promise<void>;
  rejectProposal: (id: string) => Promise<void>;
  acceptAllProposals: () => Promise<void>;
  jumpToNextPending: () => Promise<void>;
  toggleMcp: () => Promise<void>;
}

/**
 * Owns renderer UI state synchronized with the Electron main process via `window.saphren`.
 * Keeps all diffing, hashing, and conflict detection strictly in `src/core/`.
 */
export function useWorkspace(): UseWorkspaceResult {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [files, setFiles] = useState<readonly string[]>([]);
  const [folders, setFolders] = useState<readonly string[]>([]);
  const [openFile, setOpenFile] = useState<OpenFileBuffer | null>(null);
  const [documentId, setDocumentId] = useState(0);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [autoFocusTitle, setAutoFocusTitle] = useState(false);
  const [proposals, setProposals] = useState<readonly PendingChange[]>([]);
  const [proposalViewMode, setProposalViewMode] = useState<ProposalViewMode>("diff");
  const [staleConflicts, setStaleConflicts] = useState<Map<string, StaleProposalConflict>>(
    () => new Map(),
  );
  const [externalConflict, setExternalConflict] = useState<ExternalConflictState | null>(null);
  const [acceptAllNotice, setAcceptAllNotice] = useState<AcceptAllNotice | null>(null);
  const [unsavedSwitchGuard, setUnsavedSwitchGuard] = useState<UnsavedSwitchGuard | null>(null);
  const [mcpStatus, setMcpStatus] = useState<McpStatus>(INITIAL_MCP_STATUS);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [proposalBusy, setProposalBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const openFileRef = useRef<OpenFileBuffer | null>(null);
  openFileRef.current = openFile;

  const filesRef = useRef<readonly string[]>([]);
  filesRef.current = files;

  const proposalsRef = useRef<readonly PendingChange[]>([]);
  proposalsRef.current = proposals;

  // Monotonic sequence so out-of-order IPC responses from rapid typing never clobber newer text.
  const bufferSyncSeqRef = useRef(0);
  // Latest in-flight `file.updateBuffer` promise so rename can flush pending keystrokes first.
  const pendingBufferSyncRef = useRef<Promise<void> | null>(null);
  // Guards against `workspace:tree-updated` arriving before `file:rename` resolves, and
  // lets concurrent file actions (e.g. sidebar click during title onBlur) serialize cleanly.
  const inFlightRenameFromRef = useRef<string | null>(null);
  const inFlightFolderRenameFromRef = useRef<string | null>(null);
  const inFlightRenamePromiseRef = useRef<{
    readonly fromPath: string;
    readonly promise: Promise<RenameFileOutcome & { readonly newPath?: string }>;
  } | null>(null);
  // Track last-seen proposal ID per open file so a newly arrived proposal snaps back to diff mode.
  const lastSeenProposalIdForActiveRef = useRef<string | null>(null);

  const proposalsByPath = useMemo(() => {
    const map = new Map<string, PendingChange>();
    for (const proposal of proposals) {
      map.set(proposal.path, proposal);
    }
    return map;
  }, [proposals]);

  const activeProposal = useMemo(() => {
    if (!openFile) {
      return null;
    }
    return proposalsByPath.get(openFile.path) ?? null;
  }, [openFile, proposalsByPath]);

  const activeStaleConflict = useMemo(() => {
    if (!activeProposal) {
      return null;
    }
    return staleConflicts.get(activeProposal.id) ?? null;
  }, [activeProposal, staleConflicts]);

  // Initial bootstrap + IPC event subscriptions.
  useEffect(() => {
    const api = window.saphren;
    if (!api) {
      return;
    }

    let cancelled = false;
    void api.getAppInfo().then((info) => {
      if (!cancelled) {
        setAppInfo(info);
      }
    });
    void api.mcp.getStatus().then((status) => {
      if (!cancelled) {
        setMcpStatus(status);
      }
    });

    const unsubTree = api.onTreeUpdated((event) => {
      setFiles(event.files);
      setFolders(event.folders);
      const current = openFileRef.current;
      if (current && !event.files.includes(current.path)) {
        // Ignore the transient gap while our own file or folder rename IPC is still resolving.
        if (inFlightRenameFromRef.current === current.path) {
          return;
        }
        if (
          inFlightFolderRenameFromRef.current &&
          current.path.startsWith(`${inFlightFolderRenameFromRef.current}/`)
        ) {
          return;
        }
        if (!current.isDirty) {
          // Core closes clean open files when deleted externally on disk.
          setOpenFile(null);
          setExternalConflict(null);
        } else {
          setExternalConflict({ path: current.path, deletedOnDisk: true });
        }
      } else if (current && event.files.includes(current.path)) {
        setExternalConflict((prev) =>
          prev && prev.path === current.path && prev.deletedOnDisk
            ? { path: current.path, deletedOnDisk: false }
            : prev,
        );
      }
    });

    const unsubReloaded = api.onFileReloaded((buffer) => {
      bufferSyncSeqRef.current += 1;
      setOpenFile(buffer);
      setReloadVersion((v) => v + 1);
      setExternalConflict(null);
    });

    const unsubExternalConflict = api.onExternalConflict((buffer) => {
      setOpenFile(buffer);
      const deletedOnDisk = !filesRef.current.includes(buffer.path);
      setExternalConflict({ path: buffer.path, deletedOnDisk });
    });

    const unsubProposals = api.onProposalsUpdated((nextProposals) => {
      setProposals(nextProposals);

      const nextIds = new Set(nextProposals.map((p) => p.id));
      setStaleConflicts((prev) => {
        let changed = false;
        const pruned = new Map<string, StaleProposalConflict>();
        for (const [id, conflict] of prev) {
          if (nextIds.has(id)) {
            pruned.set(id, conflict);
          } else {
            changed = true;
          }
        }
        return changed ? pruned : prev;
      });

      const current = openFileRef.current;
      if (current) {
        const nextForActive = nextProposals.find((p) => p.path === current.path) ?? null;
        if (nextForActive && nextForActive.id !== lastSeenProposalIdForActiveRef.current) {
          lastSeenProposalIdForActiveRef.current = nextForActive.id;
          setProposalViewMode("diff");
        } else if (!nextForActive) {
          lastSeenProposalIdForActiveRef.current = null;
        }
      }
    });

    const unsubMcp = api.onMcpStatusChanged((status) => {
      setMcpStatus(status);
    });

    return () => {
      cancelled = true;
      unsubTree();
      unsubReloaded();
      unsubExternalConflict();
      unsubProposals();
      unsubMcp();
    };
  }, []);

  const openFolder = useCallback(async () => {
    const api = window.saphren;
    if (!api) {
      return;
    }
    if (inFlightRenamePromiseRef.current) {
      await inFlightRenamePromiseRef.current.promise;
    }
    setErrorMessage(null);
    try {
      const snapshot = await api.workspace.openFolder();
      if (!snapshot) {
        return;
      }
      bufferSyncSeqRef.current += 1;
      lastSeenProposalIdForActiveRef.current = null;
      setWorkspaceRoot(snapshot.root);
      setFiles(snapshot.files);
      setFolders(snapshot.folders);
      setOpenFile(null);
      setDocumentId((id) => id + 1);
      setAutoFocusTitle(false);
      setReloadVersion((v) => v + 1);
      setExternalConflict(null);
      setStaleConflicts(new Map());
      setAcceptAllNotice(null);
      setUnsavedSwitchGuard(null);
      setProposalViewMode("diff");
      const currentProposals = await api.proposals.list();
      setProposals(currentProposals);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, []);

  const selectFile = useCallback(
    async (relPath: string, options?: { discardDirty?: boolean }) => {
      const api = window.saphren;
      if (!api) {
        return;
      }
      let targetPath = relPath;
      if (inFlightRenamePromiseRef.current) {
        const { fromPath, promise } = inFlightRenamePromiseRef.current;
        const outcome = await promise;
        if (targetPath === fromPath && outcome.ok && outcome.newPath) {
          targetPath = outcome.newPath;
        }
      }
      const current = openFileRef.current;
      if (current && current.path === targetPath) {
        // Re-clicking the active file with a pending proposal jumps back to diff view.
        if (proposalsRef.current.some((p) => p.path === targetPath)) {
          setProposalViewMode("diff");
        }
        return;
      }
      if (current && current.isDirty && !options?.discardDirty) {
        setUnsavedSwitchGuard({ kind: "open-file", targetPath });
        return;
      }

      setErrorMessage(null);
      try {
        bufferSyncSeqRef.current += 1;
        const buffer = await api.file.open(targetPath, options);
        setOpenFile(buffer);
        setDocumentId((id) => id + 1);
        setAutoFocusTitle(false);
        setUnsavedSwitchGuard(null);
        setExternalConflict(
          buffer.hasExternalConflict
            ? { path: buffer.path, deletedOnDisk: !filesRef.current.includes(buffer.path) }
            : null,
        );
        const pendingForFile = proposalsRef.current.find((p) => p.path === buffer.path) ?? null;
        lastSeenProposalIdForActiveRef.current = pendingForFile?.id ?? null;
        setProposalViewMode("diff");
      } catch (err) {
        if (isUnsavedChangesError(err)) {
          setUnsavedSwitchGuard({ kind: "open-file", targetPath });
          return;
        }
        setErrorMessage(getErrorMessage(err));
      }
    },
    [],
  );

  const createFile = useCallback(
    async (
      parentDir?: string,
      options?: { discardDirty?: boolean },
    ): Promise<string | null> => {
      const api = window.saphren;
      if (!api) {
        return null;
      }
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }
      const current = openFileRef.current;
      if (current && current.isDirty && !options?.discardDirty) {
        setUnsavedSwitchGuard({ kind: "create-file", parentDir });
        return null;
      }

      setErrorMessage(null);
      try {
        bufferSyncSeqRef.current += 1;
        const result = await api.file.create({
          parentDir,
          discardDirty: options?.discardDirty,
        });
        openFileRef.current = result.buffer;
        filesRef.current = result.files;
        setFiles(result.files);
        setFolders(result.folders);
        setOpenFile(result.buffer);
        setDocumentId((id) => id + 1);
        setAutoFocusTitle(true);
        setUnsavedSwitchGuard(null);
        setExternalConflict(null);
        lastSeenProposalIdForActiveRef.current = null;
        setProposalViewMode("diff");
        return result.path;
      } catch (err) {
        if (isUnsavedChangesError(err)) {
          setUnsavedSwitchGuard({ kind: "create-file", parentDir });
          return null;
        }
        setErrorMessage(getErrorMessage(err));
        return null;
      }
    },
    [],
  );

  const createFolder = useCallback(async (parentDir?: string): Promise<string | null> => {
    const api = window.saphren;
    if (!api) {
      return null;
    }
    if (inFlightRenamePromiseRef.current) {
      await inFlightRenamePromiseRef.current.promise;
    }
    setErrorMessage(null);
    try {
      const result = await api.folder.create(parentDir);
      filesRef.current = result.files;
      setFiles(result.files);
      setFolders(result.folders);
      return result.path;
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
      return null;
    }
  }, []);

  const updateContent = useCallback((content: string) => {
    const api = window.saphren;
    const current = openFileRef.current;
    if (!api || !current) {
      return;
    }

    // Update visible text immediately so typing stays lag-free while core recomputes hash/dirty.
    setOpenFile((prev) => (prev && prev.path === current.path ? { ...prev, content } : prev));
    const seq = ++bufferSyncSeqRef.current;

    const syncTask = api.file
      .updateBuffer(content)
      .then((updated) => {
        if (seq !== bufferSyncSeqRef.current) {
          return;
        }
        setOpenFile(updated);
      })
      .catch((err) => {
        if (seq !== bufferSyncSeqRef.current) {
          return;
        }
        setErrorMessage(getErrorMessage(err));
      })
      .finally(() => {
        if (pendingBufferSyncRef.current === syncTask) {
          pendingBufferSyncRef.current = null;
        }
      });

    pendingBufferSyncRef.current = syncTask;
  }, []);

  const saveFile = useCallback(async (options?: { force?: boolean }): Promise<boolean> => {
    const api = window.saphren;
    if (!api) {
      return false;
    }
    if (inFlightRenamePromiseRef.current) {
      await inFlightRenamePromiseRef.current.promise;
    }
    if (!openFileRef.current) {
      return false;
    }
    setErrorMessage(null);
    try {
      const result = await api.file.save(options);
      bufferSyncSeqRef.current += 1;
      setOpenFile(result.buffer);
      if (result.status === "conflict") {
        setExternalConflict({
          path: result.buffer.path,
          deletedOnDisk: result.diskHash === null,
        });
        return false;
      }
      setExternalConflict(null);
      return true;
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
      return false;
    }
  }, []);

  const reloadFileFromDisk = useCallback(async () => {
    const api = window.saphren;
    if (!api) {
      return;
    }
    if (inFlightRenamePromiseRef.current) {
      await inFlightRenamePromiseRef.current.promise;
    }
    const current = openFileRef.current;
    if (!current) {
      return;
    }
    setErrorMessage(null);
    try {
      const buffer = await api.file.reloadFromDisk();
      bufferSyncSeqRef.current += 1;
      setOpenFile(buffer);
      setReloadVersion((v) => v + 1);
      setExternalConflict(null);
    } catch (err) {
      if (isNotFoundError(err)) {
        setExternalConflict({ path: current.path, deletedOnDisk: true });
        setErrorMessage(
          "This file was deleted on disk. Choose Keep local edits to recreate it, or Close & discard.",
        );
        return;
      }
      setErrorMessage(getErrorMessage(err));
    }
  }, []);

  const closeFile = useCallback(async (options?: { discardDirty?: boolean }) => {
    const api = window.saphren;
    if (!api) {
      return;
    }
    if (inFlightRenamePromiseRef.current) {
      await inFlightRenamePromiseRef.current.promise;
    }
    if (!openFileRef.current) {
      return;
    }
    setErrorMessage(null);
    try {
      await api.file.close(options);
      bufferSyncSeqRef.current += 1;
      lastSeenProposalIdForActiveRef.current = null;
      setOpenFile(null);
      setDocumentId((id) => id + 1);
      setAutoFocusTitle(false);
      setExternalConflict(null);
      setUnsavedSwitchGuard(null);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, []);

  const renameFile = useCallback(async (rawName: string): Promise<RenameFileOutcome> => {
    const api = window.saphren;
    const current = openFileRef.current;
    if (!api || !current) {
      return { ok: false, error: "No file is currently open." };
    }

    const trimmed = rawName.trim();
    if (trimmed.length === 0) {
      return { ok: false, error: "File name cannot be empty." };
    }

    // Normalize any `.md` / `.MD` suffix to lowercase `.md` so renderer and core agree.
    const stem = trimmed.replace(/\.md$/i, "").trim();
    if (stem.length === 0) {
      return { ok: false, error: "File name cannot be empty." };
    }
    const targetFileName = `${stem}.md`;

    const slashIndex = current.path.lastIndexOf("/");
    const currentFileName = slashIndex === -1 ? current.path : current.path.slice(slashIndex + 1);
    if (targetFileName === currentFileName) {
      return { ok: true };
    }

    const fromPath = current.path;
    const runRename = async (): Promise<RenameFileOutcome & { readonly newPath?: string }> => {
      inFlightRenameFromRef.current = fromPath;
      try {
        if (pendingBufferSyncRef.current) {
          await pendingBufferSyncRef.current;
        }
        const result = await api.file.rename(targetFileName);
        bufferSyncSeqRef.current += 1;
        openFileRef.current = result.buffer;
        filesRef.current = result.files;
        setOpenFile(result.buffer);
        setFiles(result.files);
        setFolders(result.folders);
        setExternalConflict((prev) =>
          prev && prev.path === result.oldPath ? { ...prev, path: result.buffer.path } : prev,
        );
        setStaleConflicts((prev) => {
          let changed = false;
          const next = new Map<string, StaleProposalConflict>();
          for (const [id, conflict] of prev) {
            if (conflict.path === result.oldPath) {
              next.set(id, { ...conflict, path: result.buffer.path });
              changed = true;
            } else {
              next.set(id, conflict);
            }
          }
          return changed ? next : prev;
        });
        setAcceptAllNotice((prev) => {
          if (!prev || !prev.conflictedPaths.includes(result.oldPath)) {
            return prev;
          }
          return {
            ...prev,
            conflictedPaths: prev.conflictedPaths.map((p) =>
              p === result.oldPath ? result.buffer.path : p,
            ),
          };
        });
        return { ok: true, newPath: result.buffer.path };
      } catch (err) {
        return { ok: false, error: getErrorMessage(err) };
      } finally {
        if (inFlightRenameFromRef.current === fromPath) {
          inFlightRenameFromRef.current = null;
        }
      }
    };

    const renameTask = runRename();
    const trackedRename = { fromPath, promise: renameTask };
    inFlightRenamePromiseRef.current = trackedRename;
    try {
      const outcome = await renameTask;
      return outcome.ok ? { ok: true } : { ok: false, error: outcome.error };
    } finally {
      if (inFlightRenamePromiseRef.current === trackedRename) {
        inFlightRenamePromiseRef.current = null;
      }
    }
  }, []);

  const renameFolder = useCallback(
    async (oldPath: string, rawName: string): Promise<RenameFolderOutcome> => {
      const api = window.saphren;
      if (!api) {
        return { ok: false, error: "Workspace API is unavailable." };
      }
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }

      const trimmed = rawName.trim();
      if (trimmed.length === 0) {
        return { ok: false, error: "Folder name cannot be empty." };
      }

      const slashIndex = oldPath.lastIndexOf("/");
      const currentName = slashIndex === -1 ? oldPath : oldPath.slice(slashIndex + 1);
      if (trimmed === currentName) {
        return { ok: true, newPath: oldPath };
      }

      inFlightFolderRenameFromRef.current = oldPath;
      try {
        if (
          pendingBufferSyncRef.current &&
          openFileRef.current?.path.startsWith(`${oldPath}/`)
        ) {
          await pendingBufferSyncRef.current;
        }
        const result = await api.folder.rename(oldPath, trimmed);
        const oldPrefix = `${result.oldPath}/`;
        const remapPath = (targetPath: string): string =>
          targetPath.startsWith(oldPrefix)
            ? `${result.newPath}${targetPath.slice(result.oldPath.length)}`
            : targetPath;

        filesRef.current = result.files;
        setFiles(result.files);
        setFolders(result.folders);
        if (result.activeFile) {
          bufferSyncSeqRef.current += 1;
          openFileRef.current = result.activeFile;
          setOpenFile(result.activeFile);
        }
        setExternalConflict((prev) => {
          if (!prev || !prev.path.startsWith(oldPrefix)) {
            return prev;
          }
          return { ...prev, path: remapPath(prev.path) };
        });
        setStaleConflicts((prev) => {
          let changed = false;
          const next = new Map<string, StaleProposalConflict>();
          for (const [id, conflict] of prev) {
            if (conflict.path.startsWith(oldPrefix)) {
              next.set(id, { ...conflict, path: remapPath(conflict.path) });
              changed = true;
            } else {
              next.set(id, conflict);
            }
          }
          return changed ? next : prev;
        });
        setAcceptAllNotice((prev) => {
          if (!prev || !prev.conflictedPaths.some((p) => p.startsWith(oldPrefix))) {
            return prev;
          }
          return {
            ...prev,
            conflictedPaths: prev.conflictedPaths.map(remapPath),
          };
        });
        return { ok: true, newPath: result.newPath };
      } catch (err) {
        return { ok: false, error: getErrorMessage(err) };
      } finally {
        if (inFlightFolderRenameFromRef.current === oldPath) {
          inFlightFolderRenameFromRef.current = null;
        }
      }
    },
    [],
  );

  const cancelUnsavedSwitch = useCallback(() => {
    setUnsavedSwitchGuard(null);
  }, []);

  const confirmDiscardAndSwitch = useCallback(async () => {
    const guard = unsavedSwitchGuard;
    setUnsavedSwitchGuard(null);
    if (!guard) {
      return;
    }
    if (guard.kind === "create-file") {
      await createFile(guard.parentDir, { discardDirty: true });
    } else {
      await selectFile(guard.targetPath, { discardDirty: true });
    }
  }, [unsavedSwitchGuard, createFile, selectFile]);

  const confirmSaveAndSwitch = useCallback(async () => {
    const guard = unsavedSwitchGuard;
    setUnsavedSwitchGuard(null);
    if (!guard) {
      return;
    }
    const saved = await saveFile();
    if (!saved) {
      return;
    }
    if (guard.kind === "create-file") {
      await createFile(guard.parentDir);
    } else {
      await selectFile(guard.targetPath);
    }
  }, [unsavedSwitchGuard, saveFile, createFile, selectFile]);

  const acceptProposal = useCallback(async (id: string, force = false) => {
    const api = window.saphren;
    if (!api) {
      return;
    }
    setProposalBusy(true);
    setErrorMessage(null);
    try {
      const result = await api.proposals.accept(id, { force });
      if (result.status === "accepted") {
        if (result.openFile) {
          bufferSyncSeqRef.current += 1;
          setOpenFile(result.openFile);
          setReloadVersion((v) => v + 1);
          setExternalConflict(null);
        }
        setStaleConflicts((prev) => {
          if (!prev.has(id)) {
            return prev;
          }
          const next = new Map(prev);
          next.delete(id);
          return next;
        });
        setAcceptAllNotice((prev) => {
          if (!prev) {
            return null;
          }
          const remaining = prev.conflictedPaths.filter((p) => p !== result.path);
          return remaining.length === 0 ? null : { ...prev, conflictedPaths: remaining };
        });
      } else {
        setStaleConflicts((prev) => {
          const next = new Map(prev);
          next.set(result.proposal.id, {
            proposalId: result.proposal.id,
            path: result.proposal.path,
            currentHash: result.currentHash,
          });
          return next;
        });
      }
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setProposalBusy(false);
    }
  }, []);

  const rejectProposal = useCallback(async (id: string) => {
    const api = window.saphren;
    if (!api) {
      return;
    }
    const targetProposal = proposalsRef.current.find((p) => p.id === id);
    setProposalBusy(true);
    setErrorMessage(null);
    try {
      await api.proposals.reject(id);
      setStaleConflicts((prev) => {
        if (!prev.has(id)) {
          return prev;
        }
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      if (targetProposal) {
        setAcceptAllNotice((prev) => {
          if (!prev) {
            return null;
          }
          const remaining = prev.conflictedPaths.filter((p) => p !== targetProposal.path);
          return remaining.length === 0 ? null : { ...prev, conflictedPaths: remaining };
        });
      }
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setProposalBusy(false);
    }
  }, []);

  const acceptAllProposals = useCallback(async () => {
    const api = window.saphren;
    if (!api || proposalsRef.current.length === 0) {
      return;
    }
    setProposalBusy(true);
    setErrorMessage(null);
    try {
      const result = await api.proposals.acceptAll();
      for (const accepted of result.accepted) {
        if (accepted.openFile) {
          bufferSyncSeqRef.current += 1;
          setOpenFile(accepted.openFile);
          setReloadVersion((v) => v + 1);
          setExternalConflict(null);
        }
      }

      if (result.conflicted.length > 0) {
        setStaleConflicts((prev) => {
          const next = new Map(prev);
          for (const accepted of result.accepted) {
            next.delete(accepted.id);
          }
          for (const conflict of result.conflicted) {
            next.set(conflict.proposal.id, {
              proposalId: conflict.proposal.id,
              path: conflict.proposal.path,
              currentHash: conflict.currentHash,
            });
          }
          return next;
        });
        const conflictedPaths = result.conflicted.map((c) => c.proposal.path);
        setAcceptAllNotice({
          acceptedCount: result.accepted.length,
          conflictedPaths,
        });

        const current = openFileRef.current;
        const firstConflictedPath = conflictedPaths[0];
        if (
          firstConflictedPath &&
          (!current || (!current.isDirty && !conflictedPaths.includes(current.path)))
        ) {
          await selectFile(firstConflictedPath);
        }
      } else {
        setStaleConflicts(new Map());
        setAcceptAllNotice(null);
      }
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setProposalBusy(false);
    }
  }, [selectFile]);

  const jumpToNextPending = useCallback(async () => {
    const list = proposalsRef.current;
    if (list.length === 0) {
      return;
    }
    const currentPath = openFileRef.current?.path ?? null;
    const currentIndex = currentPath ? list.findIndex((p) => p.path === currentPath) : -1;
    const nextProposal = list[(currentIndex + 1) % list.length];
    if (!nextProposal) {
      return;
    }
    if (nextProposal.path === currentPath) {
      setProposalViewMode("diff");
      return;
    }
    await selectFile(nextProposal.path);
  }, [selectFile]);

  const toggleMcp = useCallback(async () => {
    const api = window.saphren;
    if (!api || mcpBusy) {
      return;
    }
    setMcpBusy(true);
    setErrorMessage(null);
    try {
      const next = mcpStatus.running ? await api.mcp.stop() : await api.mcp.start();
      setMcpStatus(next);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setMcpBusy(false);
    }
  }, [mcpBusy, mcpStatus.running]);

  const dismissAcceptAllNotice = useCallback(() => {
    setAcceptAllNotice(null);
  }, []);

  const clearError = useCallback(() => {
    setErrorMessage(null);
  }, []);

  return {
    appInfo,
    workspaceRoot,
    files,
    folders,
    openFile,
    documentId,
    reloadVersion,
    autoFocusTitle,
    proposals,
    proposalsByPath,
    activeProposal,
    proposalViewMode,
    setProposalViewMode,
    staleConflicts,
    activeStaleConflict,
    externalConflict,
    acceptAllNotice,
    dismissAcceptAllNotice,
    unsavedSwitchGuard,
    cancelUnsavedSwitch,
    confirmDiscardAndSwitch,
    confirmSaveAndSwitch,
    mcpStatus,
    mcpBusy,
    proposalBusy,
    errorMessage,
    clearError,
    openFolder,
    selectFile,
    createFile,
    createFolder,
    updateContent,
    saveFile,
    reloadFileFromDisk,
    closeFile,
    renameFile,
    renameFolder,
    acceptProposal,
    rejectProposal,
    acceptAllProposals,
    jumpToNextPending,
    toggleMcp,
  };
}
