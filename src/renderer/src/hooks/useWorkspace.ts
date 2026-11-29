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

export interface UseWorkspaceResult {
  appInfo: AppInfo | null;
  workspaceRoot: string | null;
  files: readonly string[];
  openFile: OpenFileBuffer | null;
  reloadVersion: number;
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
  updateContent: (content: string) => void;
  saveFile: (options?: { force?: boolean }) => Promise<boolean>;
  reloadFileFromDisk: () => Promise<void>;
  closeFile: (options?: { discardDirty?: boolean }) => Promise<void>;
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
  const [openFile, setOpenFile] = useState<OpenFileBuffer | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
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
      const current = openFileRef.current;
      if (current && !event.files.includes(current.path)) {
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
      setOpenFile(null);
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
      const current = openFileRef.current;
      if (current && current.path === relPath) {
        // Re-clicking the active file with a pending proposal jumps back to diff view.
        if (proposalsRef.current.some((p) => p.path === relPath)) {
          setProposalViewMode("diff");
        }
        return;
      }
      if (current && current.isDirty && !options?.discardDirty) {
        setUnsavedSwitchGuard({ targetPath: relPath });
        return;
      }

      setErrorMessage(null);
      try {
        bufferSyncSeqRef.current += 1;
        const buffer = await api.file.open(relPath, options);
        setOpenFile(buffer);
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
          setUnsavedSwitchGuard({ targetPath: relPath });
          return;
        }
        setErrorMessage(getErrorMessage(err));
      }
    },
    [],
  );

  const updateContent = useCallback((content: string) => {
    const api = window.saphren;
    const current = openFileRef.current;
    if (!api || !current) {
      return;
    }

    // Update visible text immediately so typing stays lag-free while core recomputes hash/dirty.
    setOpenFile((prev) => (prev && prev.path === current.path ? { ...prev, content } : prev));
    const seq = ++bufferSyncSeqRef.current;

    void api.file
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
      });
  }, []);

  const saveFile = useCallback(async (options?: { force?: boolean }): Promise<boolean> => {
    const api = window.saphren;
    if (!api || !openFileRef.current) {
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
    const current = openFileRef.current;
    if (!api || !current) {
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
    if (!api || !openFileRef.current) {
      return;
    }
    setErrorMessage(null);
    try {
      await api.file.close(options);
      bufferSyncSeqRef.current += 1;
      lastSeenProposalIdForActiveRef.current = null;
      setOpenFile(null);
      setExternalConflict(null);
      setUnsavedSwitchGuard(null);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, []);

  const cancelUnsavedSwitch = useCallback(() => {
    setUnsavedSwitchGuard(null);
  }, []);

  const confirmDiscardAndSwitch = useCallback(async () => {
    const target = unsavedSwitchGuard?.targetPath;
    setUnsavedSwitchGuard(null);
    if (!target) {
      return;
    }
    await selectFile(target, { discardDirty: true });
  }, [unsavedSwitchGuard, selectFile]);

  const confirmSaveAndSwitch = useCallback(async () => {
    const target = unsavedSwitchGuard?.targetPath;
    setUnsavedSwitchGuard(null);
    if (!target) {
      return;
    }
    const saved = await saveFile();
    if (saved) {
      await selectFile(target);
    }
  }, [unsavedSwitchGuard, saveFile, selectFile]);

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
    openFile,
    reloadVersion,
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
    updateContent,
    saveFile,
    reloadFileFromDisk,
    closeFile,
    acceptProposal,
    rejectProposal,
    acceptAllProposals,
    jumpToNextPending,
    toggleMcp,
  };
}
