import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getWorkspaceFileKind,
  type AgentEditAppliedEvent,
  type ConflictedRevertHistoryResult,
  type DeleteEntryKind,
  type DeleteEntryResult,
  type McpAgentsSnapshot,
  type McpInstallAgentResult,
  type McpInstallableAgentId,
  type McpStatus,
  type OpenFileBuffer,
  type ProposalHistoryEntry,
  type ProposalHistorySummary,
  type RestoreTrashEntryOptions,
  type RestoreTrashEntryResult,
  type TrashEntry,
  type WorkspaceFileKind,
  type WorkspaceFileNode,
  type WorkspaceListItem,
  type WorkspaceSearchMatchRange,
  type WorkspaceSnapshot,
} from "@shared/ipc";
import {
  MAX_RECENT_FILES,
  recordRecentFile,
  remapRecentFilesOnFileRename,
  remapRecentFilesOnFolderRename,
  splitRelativePath,
} from "@shared/quick-switcher";
import type { CreateWorkspaceOutcome } from "../components/NewWorkspaceModal";
import type {
  DeleteConfirmGuard,
  ExternalConflictState,
  SaveErrorState,
  SearchRevealTarget,
  UnsavedBlockReason,
  UnsavedSwitchGuard,
} from "../types";
import { formatWorkspaceRoot } from "../utils/file-tree";

const CONFIRM_DELETE_STORAGE_KEY = "saphren:confirmDelete";
const AGENT_TOAST_TIMEOUT_MS = 8000;
const MAX_VISIBLE_AGENT_TOASTS = 3;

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

function normalizeRenameTargetFileName(
  oldPath: string,
  rawName: string,
): { readonly ok: true; readonly fileName: string } | { readonly ok: false; readonly error: string } {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "File name cannot be empty." };
  }
  const ext = getWorkspaceFileKind(oldPath) === "board" ? ".excalidraw" : ".md";
  const stem = trimmed.toLowerCase().endsWith(ext) ? trimmed.slice(0, -ext.length).trim() : trimmed;
  if (stem.length === 0) {
    return { ok: false, error: "File name cannot be empty." };
  }
  return { ok: true, fileName: `${stem}${ext}` };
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

export type RestoreTrashItemOutcome =
  | { readonly ok: true; readonly result: RestoreTrashEntryResult }
  | { readonly ok: false; readonly error: string };

export interface UseWorkspaceResult {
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
  fileNodes: readonly WorkspaceFileNode[];
  recentFiles: readonly string[];
  openFile: OpenFileBuffer | null;
  documentId: number;
  reloadVersion: number;
  autoFocusTitle: boolean;
  searchRevealTarget: SearchRevealTarget | null;
  proposalHistory: readonly ProposalHistorySummary[];
  selectedHistoryId: string | null;
  selectedHistoryEntry: ProposalHistoryEntry | null;
  historyLoading: boolean;
  revertingHistoryId: string | null;
  revertConflictGuard: ConflictedRevertHistoryResult | null;
  trashItems: readonly TrashEntry[];
  trashLoading: boolean;
  agentEditToasts: readonly AgentEditAppliedEvent[];
  dismissAgentEditToast: (entryId: string) => void;
  undoAgentEditToast: (entryId: string) => Promise<void>;
  externalConflict: ExternalConflictState | null;
  activeSaveError: string | null;
  unsavedSwitchGuard: UnsavedSwitchGuard | null;
  cancelUnsavedSwitch: () => void;
  confirmDiscardAndSwitch: () => Promise<void>;
  deleteConfirmGuard: DeleteConfirmGuard | null;
  deleteBusy: boolean;
  cancelDeleteConfirm: () => void;
  confirmDeleteEntry: (options?: { dontAskAgain?: boolean }) => Promise<void>;
  mcpStatus: McpStatus;
  mcpBusy: boolean;
  mcpAgents: McpAgentsSnapshot | null;
  mcpAgentsLoading: boolean;
  installingAgentId: McpInstallableAgentId | null;
  errorMessage: string | null;
  clearError: () => void;
  reportError: (err: unknown) => void;
  refreshWorkspaces: () => Promise<void>;
  switchWorkspace: (id: string) => Promise<void>;
  createWorkspace: (name: string, parentDir?: string) => Promise<CreateWorkspaceOutcome>;
  removeWorkspace: (id: string) => Promise<void>;
  revealWorkspace: (id: string) => Promise<void>;
  pickFolderLocation: () => Promise<string | null>;
  openFolder: () => Promise<void>;
  selectFile: (relPath: string, options?: { discardDirty?: boolean }) => Promise<void>;
  selectHistoryEntry: (id: string) => Promise<void>;
  closeHistoryEntry: () => void;
  revertHistoryEntry: (id: string, force?: boolean) => Promise<void>;
  cancelRevertConflict: () => void;
  confirmForceRevert: () => Promise<void>;
  clearProposalHistory: () => Promise<void>;
  refreshTrash: () => Promise<void>;
  restoreTrashItem: (
    id: string,
    options?: RestoreTrashEntryOptions,
  ) => Promise<RestoreTrashItemOutcome>;
  deleteTrashItemPermanently: (id: string) => Promise<void>;
  emptyTrash: () => Promise<void>;
  openFileAtMatch: (
    relPath: string,
    line: number,
    range?: WorkspaceSearchMatchRange,
  ) => Promise<void>;
  createFile: (
    parentDir?: string,
    options?: { kind?: WorkspaceFileKind; discardDirty?: boolean },
  ) => Promise<string | null>;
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
  const [bootstrapping, setBootstrapping] = useState(true);
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [activeWorkspaceName, setActiveWorkspaceName] = useState<string | null>(null);
  const [workspaces, setWorkspaces] = useState<readonly WorkspaceListItem[]>([]);
  const [defaultWorkspacesDir, setDefaultWorkspacesDir] = useState("");
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  const [files, setFiles] = useState<readonly string[]>([]);
  const [folders, setFolders] = useState<readonly string[]>([]);
  const [fileNodes, setFileNodes] = useState<readonly WorkspaceFileNode[]>([]);
  const [recentFiles, setRecentFiles] = useState<readonly string[]>([]);
  const [openFile, setOpenFile] = useState<OpenFileBuffer | null>(null);
  const [documentId, setDocumentId] = useState(0);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [autoFocusTitle, setAutoFocusTitle] = useState(false);
  const [searchRevealTarget, setSearchRevealTarget] = useState<SearchRevealTarget | null>(null);
  const revealSeqRef = useRef(0);
  const [proposalHistory, setProposalHistory] = useState<readonly ProposalHistorySummary[]>([]);
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null);
  const [selectedHistoryEntry, setSelectedHistoryEntry] = useState<ProposalHistoryEntry | null>(
    null,
  );
  const [historyLoading, setHistoryLoading] = useState(false);
  const [revertingHistoryId, setRevertingHistoryId] = useState<string | null>(null);
  const [revertConflictGuard, setRevertConflictGuard] =
    useState<ConflictedRevertHistoryResult | null>(null);
  const [trashItems, setTrashItems] = useState<readonly TrashEntry[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [agentEditToasts, setAgentEditToasts] = useState<readonly AgentEditAppliedEvent[]>([]);
  const [externalConflict, setExternalConflict] = useState<ExternalConflictState | null>(null);
  const [saveError, setSaveError] = useState<SaveErrorState | null>(null);
  const [unsavedSwitchGuard, setUnsavedSwitchGuard] = useState<UnsavedSwitchGuard | null>(null);
  const [deleteConfirmGuard, setDeleteConfirmGuard] = useState<DeleteConfirmGuard | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [mcpStatus, setMcpStatus] = useState<McpStatus>(INITIAL_MCP_STATUS);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpAgents, setMcpAgents] = useState<McpAgentsSnapshot | null>(null);
  const [mcpAgentsLoading, setMcpAgentsLoading] = useState(false);
  const [installingAgentId, setInstallingAgentId] = useState<McpInstallableAgentId | null>(null);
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

  const foldersRef = useRef<readonly string[]>([]);
  foldersRef.current = folders;

  const proposalHistoryRef = useRef<readonly ProposalHistorySummary[]>([]);
  proposalHistoryRef.current = proposalHistory;

  const revertingHistoryIdRef = useRef<string | null>(null);
  revertingHistoryIdRef.current = revertingHistoryId;

  const selectedHistoryIdRef = useRef<string | null>(null);
  selectedHistoryIdRef.current = selectedHistoryId;
  const historyRequestSeqRef = useRef(0);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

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

  const activeSaveError = useMemo(() => {
    if (!openFile || !saveError || saveError.path !== openFile.path) {
      return null;
    }
    return saveError.message;
  }, [openFile, saveError]);

  const dismissAgentEditToast = useCallback((entryId: string) => {
    const timer = toastTimersRef.current.get(entryId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(entryId);
    }
    setAgentEditToasts((prev) =>
      prev.some((toast) => toast.entryId === entryId)
        ? prev.filter((toast) => toast.entryId !== entryId)
        : prev,
    );
  }, []);

  const clearAllAgentEditToasts = useCallback(() => {
    for (const timer of toastTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    toastTimersRef.current.clear();
    setAgentEditToasts([]);
  }, []);

  const enqueueAgentEditToast = useCallback(
    (event: AgentEditAppliedEvent) => {
      const existingTimer = toastTimersRef.current.get(event.entryId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }

      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(event.entryId);
        if (revertingHistoryIdRef.current === event.entryId) {
          return;
        }
        setAgentEditToasts((prev) => prev.filter((toast) => toast.entryId !== event.entryId));
      }, AGENT_TOAST_TIMEOUT_MS);
      toastTimersRef.current.set(event.entryId, timer);

      setAgentEditToasts((prev) => {
        const next = [...prev.filter((toast) => toast.entryId !== event.entryId), event];
        while (next.length > MAX_VISIBLE_AGENT_TOASTS) {
          const evicted = next.shift();
          if (evicted) {
            const evictedTimer = toastTimersRef.current.get(evicted.entryId);
            if (evictedTimer !== undefined) {
              window.clearTimeout(evictedTimer);
              toastTimersRef.current.delete(evicted.entryId);
            }
          }
        }
        return next;
      });
    },
    [],
  );

  const clearSelectedHistory = useCallback(() => {
    historyRequestSeqRef.current += 1;
    selectedHistoryIdRef.current = null;
    setSelectedHistoryId(null);
    setSelectedHistoryEntry(null);
    setHistoryLoading(false);
  }, []);

  const applyWorkspaceSnapshot = useCallback(
    (snapshot: WorkspaceSnapshot | null, initialOpenFile: OpenFileBuffer | null = null) => {
      bufferSyncSeqRef.current += 1;
      setWorkspaceRoot(snapshot?.root ?? null);
      setActiveWorkspaceId(snapshot?.id ?? null);
      setActiveWorkspaceName(
        snapshot ? (snapshot.name ?? formatWorkspaceRoot(snapshot.root).name) : null,
      );
      setFiles(snapshot?.files ?? []);
      setFolders(snapshot?.folders ?? []);
      setFileNodes(snapshot?.fileNodes ?? []);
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
      openFileRef.current = initialOpenFile;
      setOpenFile(initialOpenFile);
      setDocumentId((id) => id + 1);
      setAutoFocusTitle(false);
      setSearchRevealTarget(null);
      setReloadVersion((v) => v + 1);
      setExternalConflict(null);
      setSaveError(null);
      setUnsavedSwitchGuard(null);
      setDeleteConfirmGuard(null);
      clearSelectedHistory();
      clearAllAgentEditToasts();
      setRevertConflictGuard(null);
      setRevertingHistoryId(null);
      revertingHistoryIdRef.current = null;
      if (!snapshot) {
        setProposalHistory([]);
        setTrashItems([]);
      }
    },
    [clearSelectedHistory, clearAllAgentEditToasts],
  );

  useEffect(() => {
    const api = window.saphren;
    let cancelled = false;
    void api.mcp
      .getStatus()
      .then((status) => {
        if (!cancelled) {
          setMcpStatus(status);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(getErrorMessage(err));
        }
      });
    void api.mcp
      .getAgents()
      .then((agents) => {
        if (!cancelled) {
          setMcpAgents(agents);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(getErrorMessage(err));
        }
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
          const [currentHistory, currentTrash] = await Promise.all([
            api.history.list(),
            api.trash.list(),
          ]);
          if (!cancelled) {
            setProposalHistory(currentHistory);
            setTrashItems(currentTrash);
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
      setFileNodes(event.fileNodes);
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
          openFileRef.current = null;
          setOpenFile(null);
          setExternalConflict(null);
          setSaveError(null);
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

    const unsubAutoSaved = api.onFileAutoSaved((buffer) => {
      setSaveError((prev) => (prev && prev.path === buffer.path ? null : prev));
      setOpenFile((prev) => {
        if (!prev || prev.path !== buffer.path) {
          return prev;
        }
        // Preserve newer keystrokes typed while the auto-save IPC event was in flight.
        const next =
          prev.content !== buffer.content
            ? {
                ...prev,
                diskHash: buffer.diskHash,
                hasExternalConflict: false,
              }
            : buffer;
        openFileRef.current = next;
        return next;
      });
      setExternalConflict((prev) => (prev && prev.path === buffer.path ? null : prev));
    });

    const unsubAutoSaveError = api.onFileAutoSaveError((error) => {
      setSaveError(error);
      setErrorMessage(`Could not auto-save ${error.path}: ${error.message}`);
    });

    const unsubReloaded = api.onFileReloaded((buffer) => {
      bufferSyncSeqRef.current += 1;
      openFileRef.current = buffer;
      setOpenFile(buffer);
      setReloadVersion((v) => v + 1);
      setExternalConflict(null);
      setSaveError((prev) => (prev && prev.path === buffer.path ? null : prev));
    });

    const unsubExternalConflict = api.onExternalConflict((buffer) => {
      openFileRef.current = buffer;
      setOpenFile(buffer);
      setSaveError((prev) => (prev && prev.path === buffer.path ? null : prev));
      const deletedOnDisk = !filesRef.current.includes(buffer.path);
      setExternalConflict({ path: buffer.path, deletedOnDisk });
    });

    const unsubAgentEditApplied = api.onAgentEditApplied((event) => {
      if (event.operation === "edit" && event.openFile) {
        bufferSyncSeqRef.current += 1;
        openFileRef.current = event.openFile;
        setOpenFile(event.openFile);
        setReloadVersion((v) => v + 1);
        setExternalConflict(null);
        setSaveError((prev) => (prev && prev.path === event.openFile!.path ? null : prev));
      } else if (event.operation === "move" && event.previousPath) {
        const movedFrom = event.previousPath;
        const movedTo = event.path;
        const isFolder = event.entryKind === "folder";
        const matchesMoved = (target: string): boolean =>
          isFolder ? target.startsWith(`${movedFrom}/`) : target === movedFrom;
        const remapMoved = (target: string): string =>
          isFolder && target.startsWith(`${movedFrom}/`)
            ? `${movedTo}${target.slice(movedFrom.length)}`
            : target === movedFrom
              ? movedTo
              : target;

        setRecentFiles((prev) => {
          const next = isFolder
            ? remapRecentFilesOnFolderRename(prev, movedFrom, movedTo)
            : remapRecentFilesOnFileRename(prev, movedFrom, movedTo);
          saveRecentFiles(workspaceRootRef.current, next);
          return next;
        });
        setExternalConflict((prev) =>
          prev && matchesMoved(prev.path) ? { ...prev, path: remapMoved(prev.path) } : prev,
        );
        setSaveError((prev) =>
          prev && matchesMoved(prev.path) ? { ...prev, path: remapMoved(prev.path) } : prev,
        );

        if (event.openFile) {
          bufferSyncSeqRef.current += 1;
          openFileRef.current = event.openFile;
          setOpenFile(event.openFile);
          setAutoFocusTitle(false);
        }
      } else if (event.operation === "delete") {
        const deleteKind = event.entryKind ?? "file";
        setRecentFiles((prev) => {
          const next = prev.filter((entry) => !matchesDeletedPath(entry, event.path, deleteKind));
          if (next.length !== prev.length) {
            saveRecentFiles(workspaceRootRef.current, next);
          }
          return next;
        });

        if (event.closedActiveFile) {
          bufferSyncSeqRef.current += 1;
          openFileRef.current = null;
          setOpenFile(null);
          setDocumentId((id) => id + 1);
          setAutoFocusTitle(false);
          setSearchRevealTarget(null);
          setExternalConflict(null);
          setSaveError(null);
          setUnsavedSwitchGuard(null);
        } else {
          setExternalConflict((prev) =>
            prev && matchesDeletedPath(prev.path, event.path, deleteKind) ? null : prev,
          );
          setSaveError((prev) =>
            prev && matchesDeletedPath(prev.path, event.path, deleteKind) ? null : prev,
          );
        }
      }

      enqueueAgentEditToast(event);
    });

    const unsubProposalHistory = api.onProposalHistoryUpdated((nextEntries) => {
      setProposalHistory(nextEntries);
      const currentSelectedId = selectedHistoryIdRef.current;
      if (!currentSelectedId) {
        return;
      }
      const matchingSummary = nextEntries.find((entry) => entry.id === currentSelectedId);
      if (!matchingSummary) {
        clearSelectedHistory();
        return;
      }
      setSelectedHistoryEntry((prev) =>
        prev && prev.id === currentSelectedId
          ? {
              ...prev,
              revertedAt: matchingSummary.revertedAt,
              canRevert: matchingSummary.canRevert,
            }
          : prev,
      );
    });

    const unsubTrash = api.onTrashUpdated((nextItems) => {
      setTrashItems(nextItems);
    });

    const unsubMcp = api.onMcpStatusChanged((status) => {
      setMcpStatus(status);
    });

    return () => {
      cancelled = true;
      unsubWorkspaces();
      unsubTree();
      unsubAutoSaved();
      unsubAutoSaveError();
      unsubReloaded();
      unsubExternalConflict();
      unsubAgentEditApplied();
      unsubProposalHistory();
      unsubTrash();
      unsubMcp();
      clearAllAgentEditToasts();
    };
  }, [applyWorkspaceSnapshot, clearSelectedHistory, enqueueAgentEditToast, clearAllAgentEditToasts]);

  const saveFile = useCallback(async (options?: { force?: boolean }): Promise<boolean> => {
    if (inFlightRenamePromiseRef.current) {
      await inFlightRenamePromiseRef.current.promise;
    }
    if (pendingBufferSyncRef.current) {
      await pendingBufferSyncRef.current;
    }
    const current = openFileRef.current;
    if (!current) {
      return false;
    }
    setErrorMessage(null);
    try {
      const result = await window.saphren.file.save(options);
      bufferSyncSeqRef.current += 1;
      openFileRef.current = result.buffer;
      setOpenFile(result.buffer);
      setSaveError((prev) => (prev && prev.path === result.buffer.path ? null : prev));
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
      const message = getErrorMessage(err);
      setSaveError({ path: current.path, message });
      setErrorMessage(message);
      return false;
    }
  }, []);

  const flushBeforeTransition = useCallback(async (): Promise<
    { readonly ok: true } | { readonly ok: false; readonly reason: UnsavedBlockReason }
  > => {
    if (pendingBufferSyncRef.current) {
      await pendingBufferSyncRef.current;
    }
    const current = openFileRef.current;
    if (!current || !current.isDirty) {
      return { ok: true };
    }
    if (current.hasExternalConflict) {
      return { ok: false, reason: "conflict" };
    }
    const saved = await saveFile();
    if (saved) {
      return { ok: true };
    }
    return {
      ok: false,
      reason: openFileRef.current?.hasExternalConflict ? "conflict" : "save-error",
    };
  }, [saveFile]);

  const prepareWorkspaceTransition = useCallback(async () => {
    const flush = await flushBeforeTransition();
    return flush.ok
      ? ({ needsGuard: false, unsavedReason: null } as const)
      : ({ needsGuard: true, unsavedReason: flush.reason } as const);
  }, [flushBeforeTransition]);

  const refreshWorkspaces = useCallback(async () => {
    try {
      const snapshot = await window.saphren.workspace.list();
      setWorkspaces(snapshot.workspaces);
      setDefaultWorkspacesDir(snapshot.defaultWorkspacesDir);
      setActiveWorkspaceId(snapshot.activeWorkspaceId);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, []);

  const executeSwitchWorkspace = useCallback(
    async (id: string) => {
      setErrorMessage(null);
      setWorkspaceNotice(null);
      try {
        const snapshot = await window.saphren.workspace.switch(id);
        applyWorkspaceSnapshot(snapshot, snapshot.openFile ?? null);
        const currentHistory = await window.saphren.history.list();
        setProposalHistory(currentHistory);
      } catch (err) {
        setErrorMessage(getErrorMessage(err));
      }
    },
    [applyWorkspaceSnapshot],
  );

  const executeOpenFolderPath = useCallback(
    async (folderPath: string) => {
      setErrorMessage(null);
      setWorkspaceNotice(null);
      try {
        const snapshot = await window.saphren.workspace.openFolderPath(folderPath);
        applyWorkspaceSnapshot(snapshot, snapshot.openFile ?? null);
        const currentHistory = await window.saphren.history.list();
        setProposalHistory(currentHistory);
      } catch (err) {
        setErrorMessage(getErrorMessage(err));
      }
    },
    [applyWorkspaceSnapshot],
  );

  const executeCreateWorkspace = useCallback(
    async (name: string, parentDir?: string): Promise<CreateWorkspaceOutcome> => {
      setErrorMessage(null);
      setWorkspaceNotice(null);
      try {
        const snapshot = await window.saphren.workspace.create({ name, parentDir });
        applyWorkspaceSnapshot(snapshot);
        const currentHistory = await window.saphren.history.list();
        setProposalHistory(currentHistory);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: getErrorMessage(err) };
      }
    },
    [applyWorkspaceSnapshot],
  );

  const executeRemoveWorkspace = useCallback(
    async (id: string) => {
      setErrorMessage(null);
      try {
        const result = await window.saphren.workspace.remove(id);
        setWorkspaces(result.registry.workspaces);
        setDefaultWorkspacesDir(result.registry.defaultWorkspacesDir);
        setActiveWorkspaceId(result.registry.activeWorkspaceId);
        if (result.wasActive) {
          applyWorkspaceSnapshot(result.activeWorkspace, result.activeWorkspace?.openFile ?? null);
          if (result.activeWorkspace) {
            const currentHistory = await window.saphren.history.list();
            setProposalHistory(currentHistory);
          }
        }
        if (result.notice) {
          setWorkspaceNotice(result.notice);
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
      const transition = await prepareWorkspaceTransition();
      if (transition.needsGuard) {
        setUnsavedSwitchGuard({
          kind: "workspace-switch",
          workspaceId: id,
          targetLabel: target?.name ?? "selected workspace",
          unsavedReason: transition.unsavedReason,
        });
        return;
      }
      await executeSwitchWorkspace(id);
    },
    [prepareWorkspaceTransition, executeSwitchWorkspace],
  );

  const openFolder = useCallback(async () => {
    if (inFlightRenamePromiseRef.current) {
      await inFlightRenamePromiseRef.current.promise;
    }
    setErrorMessage(null);
    try {
      const selectedPath = await window.saphren.workspace.pickFolder();
      if (!selectedPath) {
        return;
      }
      if (isSameDisplayPath(workspaceRootRef.current, selectedPath)) {
        return;
      }
      const transition = await prepareWorkspaceTransition();
      if (transition.needsGuard) {
        setUnsavedSwitchGuard({
          kind: "workspace-open-folder",
          folderPath: selectedPath,
          targetLabel: formatWorkspaceRoot(selectedPath).name,
          unsavedReason: transition.unsavedReason,
        });
        return;
      }
      await executeOpenFolderPath(selectedPath);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, [prepareWorkspaceTransition, executeOpenFolderPath]);

  const createWorkspace = useCallback(
    async (name: string, parentDir?: string): Promise<CreateWorkspaceOutcome> => {
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }
      const transition = await prepareWorkspaceTransition();
      if (transition.needsGuard) {
        setUnsavedSwitchGuard({
          kind: "workspace-create",
          name,
          parentDir,
          targetLabel: name,
          unsavedReason: transition.unsavedReason,
        });
        return { ok: false, guarded: true };
      }
      return executeCreateWorkspace(name, parentDir);
    },
    [prepareWorkspaceTransition, executeCreateWorkspace],
  );

  const removeWorkspace = useCallback(
    async (id: string) => {
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }
      const isActive = id === activeWorkspaceIdRef.current;
      if (isActive) {
        const transition = await prepareWorkspaceTransition();
        if (transition.needsGuard) {
          const target = workspacesRef.current.find((w) => w.id === id);
          setUnsavedSwitchGuard({
            kind: "workspace-remove",
            workspaceId: id,
            targetLabel: target?.name ?? activeWorkspaceName ?? "current workspace",
            unsavedReason: transition.unsavedReason,
          });
          return;
        }
      }
      await executeRemoveWorkspace(id);
    },
    [activeWorkspaceName, prepareWorkspaceTransition, executeRemoveWorkspace],
  );

  const revealWorkspace = useCallback(async (id: string) => {
    try {
      const revealed = await window.saphren.workspace.reveal(id);
      if (!revealed) {
        setErrorMessage("Workspace folder could not be found on disk.");
      }
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, []);

  const pickFolderLocation = useCallback(async (): Promise<string | null> => {
    try {
      return await window.saphren.workspace.pickFolder();
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
      return null;
    }
  }, []);

  const selectFileInternal = useCallback(
    async (
      relPath: string,
      options?: {
        discardDirty?: boolean;
        revealTarget?: SearchRevealTarget;
      },
    ) => {
      let targetPath = relPath;
      let revealTarget = options?.revealTarget;
      if (inFlightRenamePromiseRef.current) {
        const { fromPath, promise } = inFlightRenamePromiseRef.current;
        const outcome = await promise;
        if (targetPath === fromPath && outcome.ok && outcome.newPath) {
          targetPath = outcome.newPath;
          if (revealTarget) {
            revealTarget = { ...revealTarget, path: targetPath };
          }
        }
      }
      const current = openFileRef.current;
      if (current && current.path === targetPath) {
        clearSelectedHistory();
        if (revealTarget) {
          setSearchRevealTarget(revealTarget);
        }
        return;
      }
      if (!options?.discardDirty) {
        const flush = await flushBeforeTransition();
        if (!flush.ok) {
          setUnsavedSwitchGuard({
            kind: "file",
            targetPath,
            reason: flush.reason,
            revealTarget,
          });
          return;
        }
      }

      setErrorMessage(null);
      try {
        bufferSyncSeqRef.current += 1;
        const buffer = await window.saphren.file.open(
          targetPath,
          options?.discardDirty ? { discardDirty: true } : undefined,
        );
        clearSelectedHistory();
        openFileRef.current = buffer;
        setOpenFile(buffer);
        setRecentFiles((prev) => {
          const next = recordRecentFile(prev, buffer.path);
          saveRecentFiles(workspaceRootRef.current, next);
          return next;
        });
        setDocumentId((id) => id + 1);
        setAutoFocusTitle(false);
        setUnsavedSwitchGuard(null);
        setSaveError(null);
        setExternalConflict(
          buffer.hasExternalConflict
            ? { path: buffer.path, deletedOnDisk: !filesRef.current.includes(buffer.path) }
            : null,
        );
        setSearchRevealTarget(revealTarget ? { ...revealTarget, path: buffer.path } : null);
      } catch (err) {
        if (isUnsavedChangesError(err)) {
          setUnsavedSwitchGuard({
            kind: "file",
            targetPath,
            reason: openFileRef.current?.hasExternalConflict ? "conflict" : "save-error",
            revealTarget,
          });
          return;
        }
        setErrorMessage(getErrorMessage(err));
      }
    },
    [flushBeforeTransition, clearSelectedHistory],
  );

  const selectFile = useCallback(
    async (relPath: string, options?: { discardDirty?: boolean }) => {
      await selectFileInternal(relPath, options);
    },
    [selectFileInternal],
  );

  const openFileAtMatch = useCallback(
    async (relPath: string, line: number, range?: WorkspaceSearchMatchRange) => {
      const revealTarget: SearchRevealTarget = {
        id: ++revealSeqRef.current,
        path: relPath,
        line,
        startCol: range?.start,
        endCol: range?.end,
      };
      await selectFileInternal(relPath, {
        revealTarget,
      });
    },
    [selectFileInternal],
  );

  const createFile = useCallback(
    async (
      parentDir?: string,
      options?: { kind?: WorkspaceFileKind; discardDirty?: boolean },
    ): Promise<string | null> => {
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }
      if (!options?.discardDirty) {
        const flush = await flushBeforeTransition();
        if (!flush.ok) {
          setUnsavedSwitchGuard({
            kind: "create-file",
            fileKind: options?.kind,
            parentDir,
            reason: flush.reason,
          });
          return null;
        }
      }

      setErrorMessage(null);
      try {
        bufferSyncSeqRef.current += 1;
        const result = await window.saphren.file.create({
          kind: options?.kind,
          parentDir,
          discardDirty: options?.discardDirty,
        });
        openFileRef.current = result.buffer;
        filesRef.current = result.files;
        clearSelectedHistory();
        setFiles(result.files);
        setFolders(result.folders);
        setFileNodes(result.fileNodes);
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
        setSaveError(null);
        return result.path;
      } catch (err) {
        if (isUnsavedChangesError(err)) {
          setUnsavedSwitchGuard({
            kind: "create-file",
            fileKind: options?.kind,
            parentDir,
            reason: openFileRef.current?.hasExternalConflict ? "conflict" : "save-error",
          });
          return null;
        }
        setErrorMessage(getErrorMessage(err));
        return null;
      }
    },
    [flushBeforeTransition, clearSelectedHistory],
  );

  const createFolder = useCallback(async (parentDir?: string): Promise<string | null> => {
    if (inFlightRenamePromiseRef.current) {
      await inFlightRenamePromiseRef.current.promise;
    }
    setErrorMessage(null);
    try {
      const result = await window.saphren.folder.create(parentDir);
      filesRef.current = result.files;
      setFiles(result.files);
      setFolders(result.folders);
      setFileNodes(result.fileNodes);
      return result.path;
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
      return null;
    }
  }, []);

  const updateContent = useCallback((content: string) => {
    const current = openFileRef.current;
    if (!current) {
      return;
    }

    // Update visible text immediately so typing stays lag-free while core recomputes hash/dirty.
    setOpenFile((prev) => (prev && prev.path === current.path ? { ...prev, content } : prev));
    const seq = ++bufferSyncSeqRef.current;

    const syncTask = window.saphren.file
      .updateBuffer(content)
      .then((updated) => {
        if (seq !== bufferSyncSeqRef.current) {
          return;
        }
        openFileRef.current = updated;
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

  const reloadFileFromDisk = useCallback(async () => {
    if (inFlightRenamePromiseRef.current) {
      await inFlightRenamePromiseRef.current.promise;
    }
    const current = openFileRef.current;
    if (!current) {
      return;
    }
    setErrorMessage(null);
    try {
      const buffer = await window.saphren.file.reloadFromDisk();
      bufferSyncSeqRef.current += 1;
      openFileRef.current = buffer;
      setOpenFile(buffer);
      setReloadVersion((v) => v + 1);
      setExternalConflict(null);
      setSaveError(null);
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
    if (inFlightRenamePromiseRef.current) {
      await inFlightRenamePromiseRef.current.promise;
    }
    if (!openFileRef.current) {
      return;
    }
    setErrorMessage(null);
    try {
      await window.saphren.file.close(options);
      bufferSyncSeqRef.current += 1;
      openFileRef.current = null;
      setOpenFile(null);
      setDocumentId((id) => id + 1);
      setAutoFocusTitle(false);
      setExternalConflict(null);
      setSaveError(null);
      setUnsavedSwitchGuard(null);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, []);

  const renameFile = useCallback(async (rawName: string): Promise<RenameFileOutcome> => {
    const current = openFileRef.current;
    if (!current) {
      return { ok: false, error: "No file is currently open." };
    }

    const normalized = normalizeRenameTargetFileName(current.path, rawName);
    if (!normalized.ok) {
      return normalized;
    }
    const targetFileName = normalized.fileName;

    if (targetFileName === splitRelativePath(current.path).fileName) {
      return { ok: true };
    }

    const fromPath = current.path;
    const runRename = async (): Promise<RenameFileOutcome & { readonly newPath?: string }> => {
      inFlightRenameFromRef.current = fromPath;
      try {
        if (pendingBufferSyncRef.current) {
          await pendingBufferSyncRef.current;
        }
        const result = await window.saphren.file.rename(targetFileName);
        bufferSyncSeqRef.current += 1;
        openFileRef.current = result.buffer;
        filesRef.current = result.files;
        setOpenFile(result.buffer);
        setAutoFocusTitle(false);
        setFiles(result.files);
        setFolders(result.folders);
        setFileNodes(result.fileNodes);
        setRecentFiles((prev) => {
          const next = remapRecentFilesOnFileRename(prev, result.oldPath, result.buffer.path);
          saveRecentFiles(workspaceRootRef.current, next);
          return next;
        });
        setExternalConflict((prev) =>
          prev && prev.path === result.oldPath ? { ...prev, path: result.buffer.path } : prev,
        );
        setSaveError((prev) =>
          prev && prev.path === result.oldPath ? { ...prev, path: result.buffer.path } : prev,
        );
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
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }

      const normalized = normalizeRenameTargetFileName(oldPath, rawName);
      if (!normalized.ok) {
        return normalized;
      }
      const targetFileName = normalized.fileName;

      if (targetFileName === splitRelativePath(oldPath).fileName) {
        return { ok: true };
      }

      inFlightRenameFromRef.current = oldPath;
      try {
        if (pendingBufferSyncRef.current && openFileRef.current?.path === oldPath) {
          await pendingBufferSyncRef.current;
        }
        const result = await window.saphren.file.renameAtPath(oldPath, targetFileName);
        filesRef.current = result.files;
        setFiles(result.files);
        setFolders(result.folders);
        setFileNodes(result.fileNodes);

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
          setAutoFocusTitle(false);
        }
        setExternalConflict((prev) =>
          prev && prev.path === result.oldPath ? { ...prev, path: result.newPath } : prev,
        );
        setSaveError((prev) =>
          prev && prev.path === result.oldPath ? { ...prev, path: result.newPath } : prev,
        );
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
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }

      const trimmed = rawName.trim();
      if (trimmed.length === 0) {
        return { ok: false, error: "Folder name cannot be empty." };
      }

      if (trimmed === splitRelativePath(oldPath).fileName) {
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
        const result = await window.saphren.folder.rename(oldPath, trimmed);
        const oldPrefix = `${result.oldPath}/`;
        const remapPath = (targetPath: string): string =>
          targetPath.startsWith(oldPrefix)
            ? `${result.newPath}${targetPath.slice(result.oldPath.length)}`
            : targetPath;

        filesRef.current = result.files;
        setFiles(result.files);
        setFolders(result.folders);
        setFileNodes(result.fileNodes);
        setRecentFiles((prev) => {
          const next = remapRecentFilesOnFolderRename(prev, result.oldPath, result.newPath);
          saveRecentFiles(workspaceRootRef.current, next);
          return next;
        });
        if (result.activeFile) {
          bufferSyncSeqRef.current += 1;
          openFileRef.current = result.activeFile;
          setOpenFile(result.activeFile);
          setAutoFocusTitle(false);
        }
        setExternalConflict((prev) => {
          if (!prev || !prev.path.startsWith(oldPrefix)) {
            return prev;
          }
          return { ...prev, path: remapPath(prev.path) };
        });
        setSaveError((prev) => {
          if (!prev || !prev.path.startsWith(oldPrefix)) {
            return prev;
          }
          return { ...prev, path: remapPath(prev.path) };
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
      if (inFlightRenamePromiseRef.current) {
        await inFlightRenamePromiseRef.current.promise;
      }

      setErrorMessage(null);
      inFlightRenameFromRef.current = oldPath;
      try {
        if (pendingBufferSyncRef.current && openFileRef.current?.path === oldPath) {
          await pendingBufferSyncRef.current;
        }
        const result = await window.saphren.file.move(oldPath, destParentDir);
        filesRef.current = result.files;
        setFiles(result.files);
        setFolders(result.folders);
        setFileNodes(result.fileNodes);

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
          setAutoFocusTitle(false);
        }
        setExternalConflict((prev) =>
          prev && prev.path === result.oldPath ? { ...prev, path: result.newPath } : prev,
        );
        setSaveError((prev) =>
          prev && prev.path === result.oldPath ? { ...prev, path: result.newPath } : prev,
        );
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
        const result = await window.saphren.folder.move(oldPath, destParentDir);
        filesRef.current = result.files;
        setFiles(result.files);
        setFolders(result.folders);
        setFileNodes(result.fileNodes);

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
          setAutoFocusTitle(false);
        }
        setExternalConflict((prev) => {
          if (!prev || !prev.path.startsWith(oldPrefix)) {
            return prev;
          }
          return { ...prev, path: remapPath(prev.path) };
        });
        setSaveError((prev) => {
          if (!prev || !prev.path.startsWith(oldPrefix)) {
            return prev;
          }
          return { ...prev, path: remapPath(prev.path) };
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
      setFileNodes(result.fileNodes);

      if (result.closedActiveFile) {
        bufferSyncSeqRef.current += 1;
        openFileRef.current = null;
        setOpenFile(null);
        setDocumentId((id) => id + 1);
        setAutoFocusTitle(false);
        setExternalConflict(null);
        setSaveError(null);
        setUnsavedSwitchGuard(null);
      } else {
        setExternalConflict((prev) =>
          prev && matchesDeletedPath(prev.path, result.deletedPath, result.kind) ? null : prev,
        );
        setSaveError((prev) =>
          prev && matchesDeletedPath(prev.path, result.deletedPath, result.kind) ? null : prev,
        );
      }
    },
    [],
  );

  const requestDeleteEntry = useCallback(
    async (relPath: string, kind: DeleteEntryKind) => {
      if (deleteBusy) {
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
          const impact = await window.saphren.entry.inspectDelete(relPath, kind);
          const isClean = !impact.hasUnsavedChanges;
          setDeleteConfirmGuard({ impact, isClean });
        } catch (err) {
          setErrorMessage(getErrorMessage(err));
        }
        return;
      }

      // "Don't ask again" is active: attempt immediate trash for clean targets, while core
      // still enforces confirmation if dirty buffers exist.
      setDeleteBusy(true);
      inFlightDeleteRef.current = { path: relPath, kind };
      try {
        const result = await window.saphren.entry.delete(relPath, kind, {
          allowDirty: false,
        });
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
      const guard = deleteConfirmGuard;
      if (!guard || deleteBusy) {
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
        const result = await window.saphren.entry.delete(guard.impact.path, guard.impact.kind, {
          allowDirty: !guard.isClean,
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
    async (guard: UnsavedSwitchGuard) => {
      switch (guard.kind) {
        case "file":
          await selectFileInternal(guard.targetPath, {
            discardDirty: true,
            revealTarget: guard.revealTarget,
          });
          return;
        case "create-file":
          await createFile(guard.parentDir, { kind: guard.fileKind, discardDirty: true });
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
      selectFileInternal,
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
    await runGuardedTransition(guard);
  }, [unsavedSwitchGuard, runGuardedTransition]);

  const selectHistoryEntry = useCallback(async (id: string) => {
    const seq = ++historyRequestSeqRef.current;
    selectedHistoryIdRef.current = id;
    setSelectedHistoryId(id);
    setHistoryLoading(true);
    setErrorMessage(null);
    try {
      const entry = await window.saphren.history.get(id);
      if (seq !== historyRequestSeqRef.current) {
        return;
      }
      if (!entry) {
        selectedHistoryIdRef.current = null;
        setSelectedHistoryId(null);
        setSelectedHistoryEntry(null);
        return;
      }
      setSelectedHistoryEntry(entry);
    } catch (err) {
      if (seq !== historyRequestSeqRef.current) {
        return;
      }
      setErrorMessage(getErrorMessage(err));
    } finally {
      if (seq === historyRequestSeqRef.current) {
        setHistoryLoading(false);
      }
    }
  }, []);

  const clearProposalHistory = useCallback(async () => {
    setErrorMessage(null);
    try {
      await window.saphren.history.clear();
      setProposalHistory([]);
      clearSelectedHistory();
      clearAllAgentEditToasts();
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, [clearSelectedHistory, clearAllAgentEditToasts]);

  const revertHistoryEntry = useCallback(
    async (id: string, force = false) => {
      if (revertingHistoryIdRef.current !== null) {
        return;
      }

      const summary = proposalHistoryRef.current.find((entry) => entry.id === id) ?? null;
      let setFileRenameGuard = false;
      let setFolderRenameGuard = false;
      let setDeleteGuard = false;

      if (summary?.kind === "move") {
        const isFolderMove =
          summary.entryKind === "folder" ||
          (summary.entryKind === undefined && foldersRef.current.includes(summary.path));
        if (isFolderMove) {
          inFlightFolderRenameFromRef.current = summary.path;
          setFolderRenameGuard = true;
        } else {
          inFlightRenameFromRef.current = summary.path;
          setFileRenameGuard = true;
        }
      } else if (summary?.kind === "create_file" || summary?.kind === "create_folder") {
        inFlightDeleteRef.current = {
          path: summary.path,
          kind: summary.kind === "create_folder" ? "folder" : "file",
        };
        setDeleteGuard = true;
      }

      revertingHistoryIdRef.current = id;
      setRevertingHistoryId(id);
      setErrorMessage(null);

      try {
        if (pendingBufferSyncRef.current) {
          await pendingBufferSyncRef.current;
        }
        const result = await window.saphren.history.revert(id, force ? { force: true } : undefined);
        dismissAgentEditToast(id);
        if (result.status === "conflict") {
          setRevertConflictGuard(result);
          return;
        }

        setRevertConflictGuard(null);

        if (result.kind === "move" && result.restoredPath) {
          const movedFrom = result.path;
          const movedTo = result.restoredPath;
          const isFolder = result.entryKind === "folder";
          const matchesMoved = (target: string): boolean =>
            isFolder ? target.startsWith(`${movedFrom}/`) : target === movedFrom;
          const remapMoved = (target: string): string =>
            isFolder && target.startsWith(`${movedFrom}/`)
              ? `${movedTo}${target.slice(movedFrom.length)}`
              : target === movedFrom
                ? movedTo
                : target;

          setRecentFiles((prev) => {
            const next = isFolder
              ? remapRecentFilesOnFolderRename(prev, movedFrom, movedTo)
              : remapRecentFilesOnFileRename(prev, movedFrom, movedTo);
            saveRecentFiles(workspaceRootRef.current, next);
            return next;
          });
          setExternalConflict((prev) =>
            prev && matchesMoved(prev.path) ? { ...prev, path: remapMoved(prev.path) } : prev,
          );
          setSaveError((prev) =>
            prev && matchesMoved(prev.path) ? { ...prev, path: remapMoved(prev.path) } : prev,
          );
        }

        if (result.closedActiveFile) {
          const deleteKind = result.entryKind ?? "file";
          setRecentFiles((prev) => {
            const next = prev.filter(
              (entry) => !matchesDeletedPath(entry, result.path, deleteKind),
            );
            if (next.length !== prev.length) {
              saveRecentFiles(workspaceRootRef.current, next);
            }
            return next;
          });
          bufferSyncSeqRef.current += 1;
          openFileRef.current = null;
          setOpenFile(null);
          setExternalConflict(null);
          setSaveError(null);
          setAutoFocusTitle(false);
          setSearchRevealTarget(null);
        } else if (result.openFile) {
          bufferSyncSeqRef.current += 1;
          openFileRef.current = result.openFile;
          setOpenFile(result.openFile);
          setReloadVersion((v) => v + 1);
          setExternalConflict(null);
          setSaveError(null);
        }
      } catch (err) {
        dismissAgentEditToast(id);
        setErrorMessage(getErrorMessage(err));
      } finally {
        if (setFileRenameGuard && inFlightRenameFromRef.current === summary?.path) {
          inFlightRenameFromRef.current = null;
        }
        if (setFolderRenameGuard && inFlightFolderRenameFromRef.current === summary?.path) {
          inFlightFolderRenameFromRef.current = null;
        }
        if (setDeleteGuard && inFlightDeleteRef.current?.path === summary?.path) {
          inFlightDeleteRef.current = null;
        }
        revertingHistoryIdRef.current = null;
        setRevertingHistoryId(null);
      }
    },
    [dismissAgentEditToast],
  );

  const undoAgentEditToast = useCallback(
    async (entryId: string) => {
      const timer = toastTimersRef.current.get(entryId);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        toastTimersRef.current.delete(entryId);
      }
      await revertHistoryEntry(entryId);
    },
    [revertHistoryEntry],
  );

  const cancelRevertConflict = useCallback(() => {
    if (revertingHistoryIdRef.current !== null) {
      return;
    }
    setRevertConflictGuard(null);
  }, []);

  const confirmForceRevert = useCallback(async () => {
    const guard = revertConflictGuard;
    if (!guard || !guard.canForceRevert || revertingHistoryIdRef.current !== null) {
      return;
    }
    await revertHistoryEntry(guard.entry.id, true);
  }, [revertConflictGuard, revertHistoryEntry]);

  const refreshMcpAgents = useCallback(async () => {
    setMcpAgentsLoading(true);
    try {
      const snapshot = await window.saphren.mcp.getAgents();
      setMcpAgents(snapshot);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setMcpAgentsLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void window.saphren.mcp
      .getAgents()
      .then((snapshot) => {
        if (!cancelled) {
          setMcpAgents(snapshot);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(getErrorMessage(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mcpStatus.running, mcpStatus.url, mcpStatus.token, mcpStatus.configuredPort]);

  const toggleMcp = useCallback(async () => {
    if (mcpBusy) {
      return;
    }
    setMcpBusy(true);
    setErrorMessage(null);
    try {
      const next = mcpStatus.running
        ? await window.saphren.mcp.stop()
        : await window.saphren.mcp.start();
      setMcpStatus(next);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setMcpBusy(false);
    }
  }, [mcpBusy, mcpStatus.running]);

  const retryMcp = useCallback(async () => {
    if (mcpBusy) {
      return;
    }
    setMcpBusy(true);
    setErrorMessage(null);
    try {
      const next = await window.saphren.mcp.start();
      setMcpStatus(next);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setMcpBusy(false);
    }
  }, [mcpBusy]);

  const regenerateMcpToken = useCallback(async () => {
    if (mcpBusy) {
      return;
    }
    setMcpBusy(true);
    setErrorMessage(null);
    try {
      const next = await window.saphren.mcp.regenerateToken();
      setMcpStatus(next);
      const agents = await window.saphren.mcp.getAgents();
      setMcpAgents(agents);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setMcpBusy(false);
    }
  }, [mcpBusy]);

  const installMcpAgent = useCallback(
    async (agentId: McpInstallableAgentId): Promise<InstallMcpAgentOutcome> => {
      setInstallingAgentId(agentId);
      try {
        const result = await window.saphren.mcp.installAgent(agentId);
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

  const refreshTrash = useCallback(async () => {
    setTrashLoading(true);
    try {
      const items = await window.saphren.trash.list();
      setTrashItems(items);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    } finally {
      setTrashLoading(false);
    }
  }, []);

  const restoreTrashItem = useCallback(
    async (
      id: string,
      options?: RestoreTrashEntryOptions,
    ): Promise<RestoreTrashItemOutcome> => {
      try {
        const result = await window.saphren.trash.restore(id, options);
        if (result.status === "restored") {
          filesRef.current = result.files;
          foldersRef.current = result.folders;
          setFiles(result.files);
          setFolders(result.folders);
          setFileNodes(result.fileNodes);
          setTrashItems(result.items);
        }
        return { ok: true, result };
      } catch (err) {
        return { ok: false, error: getErrorMessage(err) };
      }
    },
    [],
  );

  const deleteTrashItemPermanently = useCallback(async (id: string) => {
    setErrorMessage(null);
    try {
      const items = await window.saphren.trash.deletePermanently(id);
      setTrashItems(items);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, []);

  const emptyTrash = useCallback(async () => {
    setErrorMessage(null);
    try {
      await window.saphren.trash.empty();
      setTrashItems([]);
    } catch (err) {
      setErrorMessage(getErrorMessage(err));
    }
  }, []);

  const dismissWorkspaceNotice = useCallback(() => {
    setWorkspaceNotice(null);
  }, []);

  const clearError = useCallback(() => {
    setErrorMessage(null);
  }, []);

  const reportError = useCallback((err: unknown) => {
    setErrorMessage(getErrorMessage(err));
  }, []);

  return {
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
    fileNodes,
    recentFiles,
    openFile,
    documentId,
    reloadVersion,
    autoFocusTitle,
    searchRevealTarget,
    proposalHistory,
    selectedHistoryId,
    selectedHistoryEntry,
    historyLoading,
    revertingHistoryId,
    revertConflictGuard,
    trashItems,
    trashLoading,
    agentEditToasts,
    dismissAgentEditToast,
    undoAgentEditToast,
    externalConflict,
    activeSaveError,
    unsavedSwitchGuard,
    cancelUnsavedSwitch,
    confirmDiscardAndSwitch,
    deleteConfirmGuard,
    deleteBusy,
    cancelDeleteConfirm,
    confirmDeleteEntry,
    mcpStatus,
    mcpBusy,
    mcpAgents,
    mcpAgentsLoading,
    installingAgentId,
    errorMessage,
    clearError,
    reportError,
    refreshWorkspaces,
    switchWorkspace,
    createWorkspace,
    removeWorkspace,
    revealWorkspace,
    pickFolderLocation,
    openFolder,
    selectFile,
    selectHistoryEntry,
    closeHistoryEntry: clearSelectedHistory,
    revertHistoryEntry,
    cancelRevertConflict,
    confirmForceRevert,
    clearProposalHistory,
    refreshTrash,
    restoreTrashItem,
    deleteTrashItemPermanently,
    emptyTrash,
    openFileAtMatch,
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
    toggleMcp,
    retryMcp,
    regenerateMcpToken,
    refreshMcpAgents,
    installMcpAgent,
  };
}
