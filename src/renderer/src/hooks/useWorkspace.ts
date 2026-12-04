import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AppInfo,
  DeleteEntryKind,
  DeleteEntryResult,
  McpAgentsSnapshot,
  McpInstallAgentResult,
  McpInstallableAgentId,
  McpStatus,
  OpenFileBuffer,
  PendingChange,
  WorkspaceListItem,
  WorkspaceSnapshot,
} from "@shared/ipc";
import {
  MAX_RECENT_FILES,
  recordRecentFile,
  remapRecentFilesOnFileRename,
  remapRecentFilesOnFolderRename,
} from "@shared/quick-switcher";
import type { CreateWorkspaceOutcome } from "../components/NewWorkspaceModal";
import type {
  AcceptAllNotice,
  DeleteConfirmGuard,
  ExternalConflictState,
  ProposalViewMode,
  StaleProposalConflict,
  UnsavedSwitchGuard,
} from "../types";
import { formatWorkspaceRoot } from "../utils/file-tree";

const CONFIRM_DELETE_STORAGE_KEY = "saphren:confirmDelete";

function loadConfirmDeletePreference(): boolean {
  try {
    return window.localStorage.getItem(CONFIRM_DELETE_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

function saveConfirmDeletePreference(confirm: boolean): void {
  try {
    window.localStorage.setItem(CONFIRM_DELETE_STORAGE_KEY, confirm ? "true" : "false");
  } catch {
    // Ignore storage write errors.
  }
}

function matchesDeletedPath(targetPath: string, deletedPath: string, kind: DeleteEntryKind): boolean {
  if (kind === "file") {
    return targetPath === deletedPath;
  }
  return targetPath === deletedPath || targetPath.startsWith(`${deletedPath}/`);
}

const INITIAL_MCP_STATUS: McpStatus = {
  running: false,
  enabled: true,
  url: null,
  port: null,
  configuredPort: 4721,
  token: null,
  connectedClients: 0,
  error: null,
};

const RECENT_FILES_STORAGE_PREFIX = "saphren:recent-files:";

function recentFilesStorageKey(root: string): string {
  return `${RECENT_FILES_STORAGE_PREFIX}${root.replace(/[\\/]+$/, "")}`;
}

function loadRecentFiles(root: string): string[] {
  try {
    const raw = window.localStorage.getItem(recentFilesStorageKey(root));
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
      .slice(0, MAX_RECENT_FILES);
  } catch {
    return [];
  }
}

function saveRecentFiles(root: string | null, recent: readonly string[]): void {
  if (!root) {
    return;
  }
  try {
    window.localStorage.setItem(
      recentFilesStorageKey(root),
      JSON.stringify(recent.slice(0, MAX_RECENT_FILES)),
    );
  } catch {
    // Ignore storage write errors (e.g. quota exceeded or disabled storage).
  }
}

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

function isSameDisplayPath(a: string | null, b: string): boolean {
  if (!a) {
    return false;
  }
  const cleanA = a.replace(/[\\/]+$/, "");
  const cleanB = b.replace(/[\\/]+$/, "");
  return cleanA === cleanB;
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

export interface MoveEntryOutcome {
  readonly ok: boolean;
  readonly newPath?: string;
  readonly changed?: boolean;
  readonly error?: string;
}

export type InstallMcpAgentOutcome =
  | { readonly ok: true; readonly result: McpInstallAgentResult }
  | { readonly ok: false; readonly error: string };

export interface UseWorkspaceResult {
  appInfo: AppInfo | null;
  bootstrapping: boolean;
  workspaceRoot: string | null;
  activeWorkspaceId: string | null;
  activeWorkspaceName: string | null;
  workspaces: readonly WorkspaceListItem[];
  defaultWorkspacesDir: string;
  workspaceNotice: string | null;
  dismissWorkspaceNotice: () => void;
  files: readonly string[];
  folders: readonly string[];
  recentFiles: readonly string[];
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
  deleteConfirmGuard: DeleteConfirmGuard | null;
  deleteBusy: boolean;
  cancelDeleteConfirm: () => void;
  confirmDeleteEntry: (options?: { dontAskAgain?: boolean }) => Promise<void>;
  mcpStatus: McpStatus;
  mcpBusy: boolean;
  mcpAgents: McpAgentsSnapshot | null;
  mcpAgentsLoading: boolean;
  installingAgentId: McpInstallableAgentId | null;
  proposalBusy: boolean;
  errorMessage: string | null;
  clearError: () => void;
  refreshWorkspaces: () => Promise<void>;
  switchWorkspace: (id: string) => Promise<void>;
  createWorkspace: (name: string, parentDir?: string) => Promise<CreateWorkspaceOutcome>;
  removeWorkspace: (id: string) => Promise<void>;
  revealWorkspace: (id: string) => Promise<void>;
  pickFolderLocation: () => Promise<string | null>;
  openFolder: () => Promise<void>;
  selectFile: (relPath: string, options?: { discardDirty?: boolean }) => Promise<void>;
  createFile: (parentDir?: string, options?: { discardDirty?: boolean }) => Promise<string | null>;
  createFolder: (parentDir?: string) => Promise<string | null>;
  updateContent: (content: string) => void;
  saveFile: (options?: { force?: boolean }) => Promise<boolean>;
  reloadFileFromDisk: () => Promise<void>;
  closeFile: (options?: { discardDirty?: boolean }) => Promise<void>;
  renameFile: (newName: string) => Promise<RenameFileOutcome>;
  renameFileAtPath: (oldPath: string, newName: string) => Promise<RenameFileOutcome>;
  renameFolder: (oldPath: string, newName: string) => Promise<RenameFolderOutcome>;
  moveFile: (oldPath: string, destParentDir: string) => Promise<MoveEntryOutcome>;
  moveFolder: (oldPath: string, destParentDir: string) => Promise<MoveEntryOutcome>;
  requestDeleteEntry: (relPath: string, kind: DeleteEntryKind) => Promise<void>;
  acceptProposal: (id: string, force?: boolean) => Promise<void>;
  rejectProposal: (id: string) => Promise<void>;
  acceptAllProposals: () => Promise<void>;
  jumpToNextPending: () => Promise<void>;
  toggleMcp: () => Promise<void>;
  retryMcp: () => Promise<void>;
  regenerateMcpToken: () => Promise<void>;
  refreshMcpAgents: () => Promise<void>;
  installMcpAgent: (agentId: McpInstallableAgentId) => Promise<InstallMcpAgentOutcome>;
}

/**
 * Owns renderer UI state synchronized with the Electron main process via `window.saphren`.
 * Keeps all diffing, hashing, and conflict detection strictly in `src/core/`.
 */
export function useWorkspace(): UseWorkspaceResult {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [activeWorkspaceName, setActiveWorkspaceName] = useState<string | null>(null);
  const [workspaces, setWorkspaces] = useState<readonly WorkspaceListItem[]>([]);
  const [defaultWorkspacesDir, setDefaultWorkspacesDir] = useState("");
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  const [files, setFiles] = useState<readonly string[]>([]);
  const [folders, setFolders] = useState<readonly string[]>([]);
  const [recentFiles, setRecentFiles] = useState<readonly string[]>([]);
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
  const [deleteConfirmGuard, setDeleteConfirmGuard] = useState<DeleteConfirmGuard | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [mcpStatus, setMcpStatus] = useState<McpStatus>(INITIAL_MCP_STATUS);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpAgents, setMcpAgents] = useState<McpAgentsSnapshot | null>(null);
  const [mcpAgentsLoading, setMcpAgentsLoading] = useState(false);
  const [installingAgentId, setInstallingAgentId] = useState<McpInstallableAgentId | null>(null);
  const [proposalBusy, setProposalBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const openFileRef = useRef<OpenFileBuffer | null>(null);
  openFileRef.current = openFile;

  const workspaceRootRef = useRef<string | null>(null);
  workspaceRootRef.current = workspaceRoot;

  const activeWorkspaceIdRef = useRef<string | null>(null);
  activeWorkspaceIdRef.current = activeWorkspaceId;

  const workspacesRef = useRef<readonly WorkspaceListItem[]>([]);
  workspacesRef.current = workspaces;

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
  const inFlightDeleteRef = useRef<{ readonly path: string; readonly kind: DeleteEntryKind } | null>(
    null,
  );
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

  const applyWorkspaceSnapshot = useCallback(
    (snapshot: WorkspaceSnapshot | null, initialOpenFile: OpenFileBuffer | null = null) => {
      bufferSyncSeqRef.current += 1;
      lastSeenProposalIdForActiveRef.current = null;
      setWorkspaceRoot(snapshot?.root ?? null);
      setActiveWorkspaceId(snapshot?.id ?? null);
      setActiveWorkspaceName(
        snapshot ? (snapshot.name ?? formatWorkspaceRoot(snapshot.root).name) : null,
      );
      setFiles(snapshot?.files ?? []);
      setFolders(snapshot?.folders ?? []);
      if (snapshot) {
        const stored = loadRecentFiles(snapshot.root);
        const nextRecent = initialOpenFile
          ? recordRecentFile(stored, initialOpenFile.path)
          : stored;
        setRecentFiles(nextRecent);
        if (initialOpenFile) {
          saveRecentFiles(snapshot.root, nextRecent);
        }
      } else {
        setRecentFiles([]);
      }
      setOpenFile(initialOpenFile);
      setDocumentId((id) => id + 1);
      setAutoFocusTitle(false);
      setReloadVersion((v) => v + 1);
      setExternalConflict(null);
      setStaleConflicts(new Map());
      setAcceptAllNotice(null);
      setUnsavedSwitchGuard(null);
      setDeleteConfirmGuard(null);
      setProposalViewMode("diff");
      if (!snapshot) {
        setProposals([]);
      }
    },
    [],
  );

  // Initial bootstrap + IPC event subscriptions.
  useEffect(() => {
    const api = window.saphren;
    if (!api) {
      setBootstrapping(false);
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
    void api.mcp
      .getAgents()
      .then((agents) => {
        if (!cancelled) {
          setMcpAgents(agents);
        }
      })
      .catch(() => {
        // Ignore startup agent detection errors; modal refresh surfaces details if needed.
      });

    void api.workspace
      .bootstrap()
      .then(async (result) => {
        if (cancelled) {
          return;
        }
        setWorkspaces(result.registry.workspaces);
        setDefaultWorkspacesDir(result.registry.defaultWorkspacesDir);
        applyWorkspaceSnapshot(result.workspace, result.openFile);
        if (result.notice) {
          setWorkspaceNotice(result.notice);
        }
        if (result.workspace) {
          const currentProposals = await api.proposals.list();
          if (!cancelled) {
            setProposals(currentProposals);
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(getErrorMessage(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBootstrapping(false);
        }
      });

    const unsubWorkspaces = api.onWorkspacesUpdated((snapshot) => {
      setWorkspaces(snapshot.workspaces);
      setDefaultWorkspacesDir(snapshot.defaultWorkspacesDir);
      setActiveWorkspaceId(snapshot.activeWorkspaceId);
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
        if (
          inFlightDeleteRef.current &&
          matchesDeletedPath(current.path, inFlightDeleteRef.current.path, inFlightDeleteRef.current.kind)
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
      unsubWorkspaces();
      unsubTree();
      unsubReloaded();
      unsubExternalConflict();
      unsubProposals();
      unsubMcp();
    };
  }, [applyWorkspaceSnapshot]);

  const checkWorkspaceTransitionGuard = useCallback(() => {
    const hasDirtyFile = Boolean(openFileRef.current?.isDirty);
    const pendingProposalCount = proposalsRef.current.length;
    return {
      needsGuard: hasDirtyFile || pendingProposalCount > 0,
      hasDirtyFile,
      pendingProposalCount,
    };
  }, []);

  const refreshWorkspaces = useCallback(async () => {
    const api = window.saphren;
    if (!api) {
      return;
    }
    try {
      const snapshot = await api.workspace.list();
      setWorkspaces(snapshot.workspaces);
      setDefaultWorkspacesDir(snapshot.defaultWorkspacesDir);
      setActiveWorkspaceId(snapshot.activeWorkspaceId);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, []);

  const executeSwitchWorkspace = useCallback(
    async (id: string) => {
      const api = window.saphren;
      if (!api) {
        return;
      }
      setErrorMessage(null);
      setWorkspaceNotice(null);
      try {
        const snapshot = await api.workspace.switch(id);
        applyWorkspaceSnapshot(snapshot);
        const currentProposals = await api.proposals.list();
        setProposals(currentProposals);
      } catch (err) {
        setErrorMessage(getErrorMessage(err));
      }
    },
    [applyWorkspaceSnapshot],
  );

  const executeOpenFolderPath = useCallback(
    async (folderPath: string) => {
      const api = window.saphren;
      if (!api) {
        return;
      }
      setErrorMessage(null);
      setWorkspaceNotice(null);
      try {
        const snapshot = await api.workspace.openFolderPath(folderPath);
        applyWorkspaceSnapshot(snapshot);
        const currentProposals = await api.proposals.list();
        setProposals(currentProposals);
      } catch (err) {
        setErrorMessage(getErrorMessage(err));
      }
    },
    [applyWorkspaceSnapshot],
  );

  const executeCreateWorkspace = useCallback(
    async (name: string, parentDir?: string): Promise<CreateWorkspaceOutcome> => {
      const api = window.saphren;
      if (!api) {
        return { ok: false, error: "Workspace API is unavailable." };
      }
      setErrorMessage(null);
      setWorkspaceNotice(null);
      try {
        const snapshot = await api.workspace.create({ name, parentDir });
        applyWorkspaceSnapshot(snapshot);
        const currentProposals = await api.proposals.list();
        setProposals(currentProposals);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: getErrorMessage(err) };
      }
    },
    [applyWorkspaceSnapshot],
  );

  const executeRemoveWorkspace = useCallback(
    async (id: string) => {
      const api = window.saphren;
      if (!api) {
        return;
      }
      setErrorMessage(null);
      try {
        const result = await api.workspace.remove(id);
        setWorkspaces(result.registry.workspaces);
        setDefaultWorkspacesDir(result.registry.defaultWorkspacesDir);
        setActiveWorkspaceId(result.registry.activeWorkspaceId);
        if (result.wasActive) {
          applyWorkspaceSnapshot(result.activeWorkspace);
          if (result.activeWorkspace) {
            const currentProposals = await api.proposals.list();
            setProposals(currentProposals);
          }
        }
      } catch (err) {
        setErrorMessage(getErrorMessage(err));
      }
    },
    [applyWorkspaceSnapshot],
  );

  const switchWorkspace = useCallback(
    async (id: string) => {
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }
      if (id === activeWorkspaceIdRef.current) {
        return;
      }
      const target = workspacesRef.current.find((w) => w.id === id);
      const { needsGuard, hasDirtyFile, pendingProposalCount } = checkWorkspaceTransitionGuard();
      if (needsGuard) {
        setUnsavedSwitchGuard({
          kind: "workspace-switch",
          workspaceId: id,
          targetLabel: target?.name ?? "selected workspace",
          hasDirtyFile,
          pendingProposalCount,
        });
        return;
      }
      await executeSwitchWorkspace(id);
    },
    [checkWorkspaceTransitionGuard, executeSwitchWorkspace],
  );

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
      const selectedPath = await api.workspace.pickFolder();
      if (!selectedPath) {
        return;
      }
      if (isSameDisplayPath(workspaceRootRef.current, selectedPath)) {
        return;
      }
      const { needsGuard, hasDirtyFile, pendingProposalCount } = checkWorkspaceTransitionGuard();
      if (needsGuard) {
        setUnsavedSwitchGuard({
          kind: "workspace-open-folder",
          folderPath: selectedPath,
          targetLabel: formatWorkspaceRoot(selectedPath).name,
          hasDirtyFile,
          pendingProposalCount,
        });
        return;
      }
      await executeOpenFolderPath(selectedPath);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, [checkWorkspaceTransitionGuard, executeOpenFolderPath]);

  const createWorkspace = useCallback(
    async (name: string, parentDir?: string): Promise<CreateWorkspaceOutcome> => {
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }
      const { needsGuard, hasDirtyFile, pendingProposalCount } = checkWorkspaceTransitionGuard();
      if (needsGuard) {
        setUnsavedSwitchGuard({
          kind: "workspace-create",
          name,
          parentDir,
          targetLabel: name,
          hasDirtyFile,
          pendingProposalCount,
        });
        return { ok: false, guarded: true };
      }
      return executeCreateWorkspace(name, parentDir);
    },
    [checkWorkspaceTransitionGuard, executeCreateWorkspace],
  );

  const removeWorkspace = useCallback(
    async (id: string) => {
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }
      const isActive = id === activeWorkspaceIdRef.current;
      if (isActive) {
        const { needsGuard, hasDirtyFile, pendingProposalCount } = checkWorkspaceTransitionGuard();
        if (needsGuard) {
          const target = workspacesRef.current.find((w) => w.id === id);
          setUnsavedSwitchGuard({
            kind: "workspace-remove",
            workspaceId: id,
            targetLabel: target?.name ?? activeWorkspaceName ?? "current workspace",
            hasDirtyFile,
            pendingProposalCount,
          });
          return;
        }
      }
      await executeRemoveWorkspace(id);
    },
    [activeWorkspaceName, checkWorkspaceTransitionGuard, executeRemoveWorkspace],
  );

  const revealWorkspace = useCallback(async (id: string) => {
    const api = window.saphren;
    if (!api) {
      return;
    }
    try {
      const revealed = await api.workspace.reveal(id);
      if (!revealed) {
        setErrorMessage("Workspace folder could not be found on disk.");
      }
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, []);

  const pickFolderLocation = useCallback(async (): Promise<string | null> => {
    const api = window.saphren;
    if (!api) {
      return null;
    }
    try {
      return await api.workspace.pickFolder();
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
      return null;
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
        setUnsavedSwitchGuard({ kind: "file", targetPath });
        return;
      }

      setErrorMessage(null);
      try {
        bufferSyncSeqRef.current += 1;
        const buffer = await api.file.open(targetPath, options);
        setOpenFile(buffer);
        setRecentFiles((prev) => {
          const next = recordRecentFile(prev, buffer.path);
          saveRecentFiles(workspaceRootRef.current, next);
          return next;
        });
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
          setUnsavedSwitchGuard({ kind: "file", targetPath });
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
        setRecentFiles((prev) => {
          const next = recordRecentFile(prev, result.buffer.path);
          saveRecentFiles(workspaceRootRef.current, next);
          return next;
        });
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
        setRecentFiles((prev) => {
          const next = remapRecentFilesOnFileRename(prev, result.oldPath, result.buffer.path);
          saveRecentFiles(workspaceRootRef.current, next);
          return next;
        });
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

  const renameFileAtPath = useCallback(
    async (oldPath: string, rawName: string): Promise<RenameFileOutcome> => {
      const api = window.saphren;
      if (!api) {
        return { ok: false, error: "Workspace API is unavailable." };
      }
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }

      const trimmed = rawName.trim();
      if (trimmed.length === 0) {
        return { ok: false, error: "File name cannot be empty." };
      }

      const stem = trimmed.replace(/\.md$/i, "").trim();
      if (stem.length === 0) {
        return { ok: false, error: "File name cannot be empty." };
      }
      const targetFileName = `${stem}.md`;

      const slashIndex = oldPath.lastIndexOf("/");
      const currentFileName = slashIndex === -1 ? oldPath : oldPath.slice(slashIndex + 1);
      if (targetFileName === currentFileName) {
        return { ok: true };
      }

      inFlightRenameFromRef.current = oldPath;
      try {
        if (pendingBufferSyncRef.current && openFileRef.current?.path === oldPath) {
          await pendingBufferSyncRef.current;
        }
        const result = await api.file.renameAtPath(oldPath, targetFileName);
        filesRef.current = result.files;
        setFiles(result.files);
        setFolders(result.folders);

        if (!result.changed) {
          return { ok: true };
        }

        setRecentFiles((prev) => {
          const next = remapRecentFilesOnFileRename(prev, result.oldPath, result.newPath);
          saveRecentFiles(workspaceRootRef.current, next);
          return next;
        });

        if (result.activeFile && openFileRef.current?.path === result.oldPath) {
          bufferSyncSeqRef.current += 1;
          openFileRef.current = result.activeFile;
          setOpenFile(result.activeFile);
        }
        setExternalConflict((prev) =>
          prev && prev.path === result.oldPath ? { ...prev, path: result.newPath } : prev,
        );
        setStaleConflicts((prev) => {
          let changed = false;
          const next = new Map<string, StaleProposalConflict>();
          for (const [id, conflict] of prev) {
            if (conflict.path === result.oldPath) {
              next.set(id, { ...conflict, path: result.newPath });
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
              p === result.oldPath ? result.newPath : p,
            ),
          };
        });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: getErrorMessage(err) };
      } finally {
        if (inFlightRenameFromRef.current === oldPath) {
          inFlightRenameFromRef.current = null;
        }
      }
    },
    [],
  );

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
        setRecentFiles((prev) => {
          const next = remapRecentFilesOnFolderRename(prev, result.oldPath, result.newPath);
          saveRecentFiles(workspaceRootRef.current, next);
          return next;
        });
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

  const moveFile = useCallback(
    async (oldPath: string, destParentDir: string): Promise<MoveEntryOutcome> => {
      const api = window.saphren;
      if (!api) {
        return { ok: false, error: "Workspace API is unavailable." };
      }
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }

      setErrorMessage(null);
      inFlightRenameFromRef.current = oldPath;
      try {
        if (pendingBufferSyncRef.current && openFileRef.current?.path === oldPath) {
          await pendingBufferSyncRef.current;
        }
        const result = await api.file.move(oldPath, destParentDir);
        filesRef.current = result.files;
        setFiles(result.files);
        setFolders(result.folders);

        if (!result.changed) {
          return { ok: true, newPath: result.newPath, changed: false };
        }

        setRecentFiles((prev) => {
          const next = remapRecentFilesOnFileRename(prev, result.oldPath, result.newPath);
          saveRecentFiles(workspaceRootRef.current, next);
          return next;
        });

        if (result.activeFile && openFileRef.current?.path === result.oldPath) {
          bufferSyncSeqRef.current += 1;
          openFileRef.current = result.activeFile;
          setOpenFile(result.activeFile);
        }
        setExternalConflict((prev) =>
          prev && prev.path === result.oldPath ? { ...prev, path: result.newPath } : prev,
        );
        setStaleConflicts((prev) => {
          let changed = false;
          const next = new Map<string, StaleProposalConflict>();
          for (const [id, conflict] of prev) {
            if (conflict.path === result.oldPath) {
              next.set(id, { ...conflict, path: result.newPath });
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
              p === result.oldPath ? result.newPath : p,
            ),
          };
        });
        return { ok: true, newPath: result.newPath, changed: true };
      } catch (err) {
        const message = getErrorMessage(err);
        setErrorMessage(message);
        return { ok: false, error: message };
      } finally {
        if (inFlightRenameFromRef.current === oldPath) {
          inFlightRenameFromRef.current = null;
        }
      }
    },
    [],
  );

  const moveFolder = useCallback(
    async (oldPath: string, destParentDir: string): Promise<MoveEntryOutcome> => {
      const api = window.saphren;
      if (!api) {
        return { ok: false, error: "Workspace API is unavailable." };
      }
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }

      setErrorMessage(null);
      inFlightFolderRenameFromRef.current = oldPath;
      try {
        if (
          pendingBufferSyncRef.current &&
          openFileRef.current?.path.startsWith(`${oldPath}/`)
        ) {
          await pendingBufferSyncRef.current;
        }
        const result = await api.folder.move(oldPath, destParentDir);
        filesRef.current = result.files;
        setFiles(result.files);
        setFolders(result.folders);

        if (!result.changed) {
          return { ok: true, newPath: result.newPath, changed: false };
        }

        const oldPrefix = `${result.oldPath}/`;
        const remapPath = (targetPath: string): string =>
          targetPath.startsWith(oldPrefix)
            ? `${result.newPath}${targetPath.slice(result.oldPath.length)}`
            : targetPath;

        setRecentFiles((prev) => {
          const next = remapRecentFilesOnFolderRename(prev, result.oldPath, result.newPath);
          saveRecentFiles(workspaceRootRef.current, next);
          return next;
        });

        if (result.activeFile && openFileRef.current?.path.startsWith(oldPrefix)) {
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
        return { ok: true, newPath: result.newPath, changed: true };
      } catch (err) {
        const message = getErrorMessage(err);
        setErrorMessage(message);
        return { ok: false, error: message };
      } finally {
        if (inFlightFolderRenameFromRef.current === oldPath) {
          inFlightFolderRenameFromRef.current = null;
        }
      }
    },
    [],
  );

  const applyDeletedOutcome = useCallback(
    (result: Extract<DeleteEntryResult, { readonly status: "deleted" }>) => {
      filesRef.current = result.files;
      setFiles(result.files);
      setFolders(result.folders);

      if (result.closedActiveFile) {
        bufferSyncSeqRef.current += 1;
        lastSeenProposalIdForActiveRef.current = null;
        openFileRef.current = null;
        setOpenFile(null);
        setDocumentId((id) => id + 1);
        setAutoFocusTitle(false);
        setExternalConflict(null);
        setUnsavedSwitchGuard(null);
      } else {
        setExternalConflict((prev) =>
          prev && matchesDeletedPath(prev.path, result.deletedPath, result.kind) ? null : prev,
        );
      }

      const droppedIds = new Set(result.droppedProposalIds);
      setStaleConflicts((prev) => {
        let changed = false;
        const next = new Map<string, StaleProposalConflict>();
        for (const [id, conflict] of prev) {
          if (
            droppedIds.has(id) ||
            matchesDeletedPath(conflict.path, result.deletedPath, result.kind)
          ) {
            changed = true;
          } else {
            next.set(id, conflict);
          }
        }
        return changed ? next : prev;
      });

      setAcceptAllNotice((prev) => {
        if (!prev) {
          return null;
        }
        const remaining = prev.conflictedPaths.filter(
          (p) => !matchesDeletedPath(p, result.deletedPath, result.kind),
        );
        if (remaining.length === prev.conflictedPaths.length) {
          return prev;
        }
        return remaining.length === 0 ? null : { ...prev, conflictedPaths: remaining };
      });
    },
    [],
  );

  const requestDeleteEntry = useCallback(
    async (relPath: string, kind: DeleteEntryKind) => {
      const api = window.saphren;
      if (!api || deleteBusy) {
        return;
      }
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }
      if (pendingBufferSyncRef.current) {
        await pendingBufferSyncRef.current;
      }

      setErrorMessage(null);
      const shouldConfirmClean = loadConfirmDeletePreference();

      if (shouldConfirmClean) {
        try {
          const impact = await api.entry.inspectDelete(relPath, kind);
          const isClean = !impact.hasUnsavedChanges && impact.affectedProposals.length === 0;
          setDeleteConfirmGuard({ impact, isClean });
        } catch (err) {
          setErrorMessage(getErrorMessage(err));
        }
        return;
      }

      // "Don't ask again" is active: attempt immediate trash for clean targets, while core
      // still enforces confirmation if dirty buffers or pending proposals exist.
      setDeleteBusy(true);
      inFlightDeleteRef.current = { path: relPath, kind };
      try {
        const result = await api.entry.delete(relPath, kind, { allowDirtyOrProposals: false });
        if (result.status === "confirm_required") {
          setDeleteConfirmGuard({ impact: result.impact, isClean: false });
        } else {
          applyDeletedOutcome(result);
        }
      } catch (err) {
        setErrorMessage(getErrorMessage(err));
      } finally {
        if (inFlightDeleteRef.current?.path === relPath && inFlightDeleteRef.current.kind === kind) {
          inFlightDeleteRef.current = null;
        }
        setDeleteBusy(false);
      }
    },
    [deleteBusy, applyDeletedOutcome],
  );

  const cancelDeleteConfirm = useCallback(() => {
    if (deleteBusy) {
      return;
    }
    setDeleteConfirmGuard(null);
  }, [deleteBusy]);

  const confirmDeleteEntry = useCallback(
    async (options?: { dontAskAgain?: boolean }) => {
      const api = window.saphren;
      const guard = deleteConfirmGuard;
      if (!api || !guard || deleteBusy) {
        return;
      }

      if (guard.isClean && options?.dontAskAgain) {
        saveConfirmDeletePreference(false);
      }

      setDeleteBusy(true);
      setErrorMessage(null);
      inFlightDeleteRef.current = { path: guard.impact.path, kind: guard.impact.kind };
      try {
        if (pendingBufferSyncRef.current) {
          await pendingBufferSyncRef.current;
        }
        const result = await api.entry.delete(guard.impact.path, guard.impact.kind, {
          // If the modal opened in clean mode, keep the guard armed so any proposal that
          // arrived while the modal was open upgrades to the warning prompt instead of dropping.
          allowDirtyOrProposals: !guard.isClean,
        });
        if (result.status === "confirm_required") {
          setDeleteConfirmGuard({ impact: result.impact, isClean: false });
          return;
        }
        setDeleteConfirmGuard(null);
        applyDeletedOutcome(result);
      } catch (err) {
        setDeleteConfirmGuard(null);
        setErrorMessage(getErrorMessage(err));
      } finally {
        if (
          inFlightDeleteRef.current?.path === guard.impact.path &&
          inFlightDeleteRef.current.kind === guard.impact.kind
        ) {
          inFlightDeleteRef.current = null;
        }
        setDeleteBusy(false);
      }
    },
    [deleteConfirmGuard, deleteBusy, applyDeletedOutcome],
  );

  const cancelUnsavedSwitch = useCallback(() => {
    setUnsavedSwitchGuard(null);
  }, []);

  const runGuardedTransition = useCallback(
    async (guard: UnsavedSwitchGuard, discardDirtyForFile: boolean) => {
      switch (guard.kind) {
        case "file":
          await selectFile(guard.targetPath, discardDirtyForFile ? { discardDirty: true } : undefined);
          return;
        case "create-file":
          await createFile(guard.parentDir, discardDirtyForFile ? { discardDirty: true } : undefined);
          return;
        case "workspace-switch":
          await executeSwitchWorkspace(guard.workspaceId);
          return;
        case "workspace-open-folder":
          await executeOpenFolderPath(guard.folderPath);
          return;
        case "workspace-create": {
          const outcome = await executeCreateWorkspace(guard.name, guard.parentDir);
          if (!outcome.ok && outcome.error) {
            setErrorMessage(outcome.error);
          }
          return;
        }
        case "workspace-remove":
          await executeRemoveWorkspace(guard.workspaceId);
          return;
      }
    },
    [
      selectFile,
      createFile,
      executeSwitchWorkspace,
      executeOpenFolderPath,
      executeCreateWorkspace,
      executeRemoveWorkspace,
    ],
  );

  const confirmDiscardAndSwitch = useCallback(async () => {
    const guard = unsavedSwitchGuard;
    setUnsavedSwitchGuard(null);
    if (!guard) {
      return;
    }
    await runGuardedTransition(guard, true);
  }, [unsavedSwitchGuard, runGuardedTransition]);

  const confirmSaveAndSwitch = useCallback(async () => {
    const guard = unsavedSwitchGuard;
    setUnsavedSwitchGuard(null);
    if (!guard) {
      return;
    }
    const saved = await saveFile();
    if (saved) {
      await runGuardedTransition(guard, false);
    }
  }, [unsavedSwitchGuard, saveFile, runGuardedTransition]);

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

  const refreshMcpAgents = useCallback(async () => {
    const api = window.saphren;
    if (!api) {
      return;
    }
    setMcpAgentsLoading(true);
    try {
      const snapshot = await api.mcp.getAgents();
      setMcpAgents(snapshot);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setMcpAgentsLoading(false);
    }
  }, []);

  // Re-evaluate agent stale/up-to-date status whenever server coordinates or token change.
  useEffect(() => {
    const api = window.saphren;
    if (!api) {
      return;
    }
    let cancelled = false;
    void api.mcp
      .getAgents()
      .then((snapshot) => {
        if (!cancelled) {
          setMcpAgents(snapshot);
        }
      })
      .catch(() => {
        // Ignore background refresh errors.
      });
    return () => {
      cancelled = true;
    };
  }, [mcpStatus.running, mcpStatus.url, mcpStatus.token, mcpStatus.configuredPort]);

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

  const retryMcp = useCallback(async () => {
    const api = window.saphren;
    if (!api || mcpBusy) {
      return;
    }
    setMcpBusy(true);
    setErrorMessage(null);
    try {
      const next = await api.mcp.start();
      setMcpStatus(next);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setMcpBusy(false);
    }
  }, [mcpBusy]);

  const regenerateMcpToken = useCallback(async () => {
    const api = window.saphren;
    if (!api || mcpBusy) {
      return;
    }
    setMcpBusy(true);
    setErrorMessage(null);
    try {
      const next = await api.mcp.regenerateToken();
      setMcpStatus(next);
      const agents = await api.mcp.getAgents();
      setMcpAgents(agents);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setMcpBusy(false);
    }
  }, [mcpBusy]);

  const installMcpAgent = useCallback(
    async (agentId: McpInstallableAgentId): Promise<InstallMcpAgentOutcome> => {
      const api = window.saphren;
      if (!api) {
        return { ok: false, error: "MCP agent installer API is unavailable." };
      }
      setInstallingAgentId(agentId);
      try {
        const result = await api.mcp.installAgent(agentId);
        setMcpAgents(result.agents);
        return { ok: true, result };
      } catch (err) {
        return { ok: false, error: getErrorMessage(err) };
      } finally {
        setInstallingAgentId((current) => (current === agentId ? null : current));
      }
    },
    [],
  );

  const dismissAcceptAllNotice = useCallback(() => {
    setAcceptAllNotice(null);
  }, []);

  const dismissWorkspaceNotice = useCallback(() => {
    setWorkspaceNotice(null);
  }, []);

  const clearError = useCallback(() => {
    setErrorMessage(null);
  }, []);

  return {
    appInfo,
    bootstrapping,
    workspaceRoot,
    activeWorkspaceId,
    activeWorkspaceName,
    workspaces,
    defaultWorkspacesDir,
    workspaceNotice,
    dismissWorkspaceNotice,
    files,
    folders,
    recentFiles,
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
    deleteConfirmGuard,
    deleteBusy,
    cancelDeleteConfirm,
    confirmDeleteEntry,
    mcpStatus,
    mcpBusy,
    mcpAgents,
    mcpAgentsLoading,
    installingAgentId,
    proposalBusy,
    errorMessage,
    clearError,
    refreshWorkspaces,
    switchWorkspace,
    createWorkspace,
    removeWorkspace,
    revealWorkspace,
    pickFolderLocation,
    openFolder,
    selectFile,
    createFile,
    createFolder,
    updateContent,
    saveFile,
    reloadFileFromDisk,
    closeFile,
    renameFile,
    renameFileAtPath,
    renameFolder,
    moveFile,
    moveFolder,
    requestDeleteEntry,
    acceptProposal,
    rejectProposal,
    acceptAllProposals,
    jumpToNextPending,
    toggleMcp,
    retryMcp,
    regenerateMcpToken,
    refreshMcpAgents,
    installMcpAgent,
  };
}
