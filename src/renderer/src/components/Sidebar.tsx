import { useEffect, useMemo, useRef, useState } from "react";
import FolderPlusIcon from "@hugeicons/core-free-icons/FolderPlusIcon";
import PencilEdit02Icon from "@hugeicons/core-free-icons/PencilEdit02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type {
  DeleteEntryKind,
  McpStatus,
  PendingChange,
  WorkspaceListItem,
  WorkspaceSearchMatchRange,
} from "@shared/ipc";
import { splitRelativePath } from "@shared/quick-switcher";
import type { SidebarResizeState } from "../hooks/useSidebarWidth";
import type {
  MoveEntryOutcome,
  RenameFileOutcome,
  RenameFolderOutcome,
} from "../hooks/useWorkspace";
import type { FileTreeNode, SidebarMode, StaleProposalConflict } from "../types";
import { buildFileTree, getAncestorFolderPaths, isMacPlatform } from "../utils/file-tree";
import { WorkspaceSearchPanel } from "./WorkspaceSearchPanel";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

const TREE_ITEM_MIME = "application/x-saphren-tree-item";
const HOVER_EXPAND_DELAY_MS = 500;

interface DraggedTreeItem {
  readonly kind: DeleteEntryKind;
  readonly path: string;
}

interface RenamingTreeEntry {
  readonly kind: DeleteEntryKind;
  readonly path: string;
}

interface SidebarProps {
  workspaceRoot: string | null;
  activeWorkspaceId: string | null;
  activeWorkspaceName: string | null;
  workspaces: readonly WorkspaceListItem[];
  files: readonly string[];
  folders: readonly string[];
  proposals: readonly PendingChange[];
  activePath: string | null;
  selectedProposalId: string | null;
  activeContentHash: string | null;
  selectedFolderPath: string | null;
  lastAcceptedFolder: { readonly path: string; readonly seq: number } | null;
  sidebarMode: SidebarMode;
  searchFocusRequestId: number;
  proposalsByPath: ReadonlyMap<string, PendingChange>;
  staleConflicts: ReadonlyMap<string, StaleProposalConflict>;
  sidebarResize: SidebarResizeState;
  mcpStatus: McpStatus;
  onOpenConnectAgent: () => void;
  onSelectFile: (relPath: string) => void;
  onSelectProposal: (proposalId: string) => void;
  onSelectSearchMatch: (relPath: string, line: number, range?: WorkspaceSearchMatchRange) => void;
  onSelectFolder: (folderPath: string | null) => void;
  onCreateFile: (parentDir?: string) => Promise<string | null>;
  onCreateFolder: (parentDir?: string) => Promise<string | null>;
  onRenameFileAtPath: (oldPath: string, newName: string) => Promise<RenameFileOutcome>;
  onRenameFolder: (oldPath: string, newName: string) => Promise<RenameFolderOutcome>;
  onMoveFile: (oldPath: string, destParentDir: string) => Promise<MoveEntryOutcome>;
  onMoveFolder: (oldPath: string, destParentDir: string) => Promise<MoveEntryOutcome>;
  onDeleteEntry: (relPath: string, kind: DeleteEntryKind) => Promise<void>;
  onRefreshWorkspaces: () => void;
  onSwitchWorkspace: (id: string) => void;
  onNewWorkspace: () => void;
  onOpenFolder: () => void;
  onRevealWorkspace: (id: string) => void;
  onRemoveWorkspace: (id: string) => void;
  onError: (err: unknown) => void;
}

function collectAllFolderPaths(nodes: readonly FileTreeNode[], out: Set<string>): void {
  for (const node of nodes) {
    if (node.kind === "folder") {
      out.add(node.path);
      collectAllFolderPaths(node.children, out);
    }
  }
}

function hasEntryCollision(
  destParentDir: string,
  entryName: string,
  files: readonly string[],
  folders: readonly string[],
): boolean {
  const needleLower = entryName.toLowerCase();
  for (const filePath of files) {
    const { fileName, parentDir } = splitRelativePath(filePath);
    if (parentDir === destParentDir && fileName.toLowerCase() === needleLower) {
      return true;
    }
  }
  for (const folderPath of folders) {
    const { fileName, parentDir } = splitRelativePath(folderPath);
    if (parentDir === destParentDir && fileName.toLowerCase() === needleLower) {
      return true;
    }
  }
  return false;
}

function canDropTreeItem(
  dragged: DraggedTreeItem,
  destParentDir: string,
  files: readonly string[],
  folders: readonly string[],
): boolean {
  const { fileName, parentDir } = splitRelativePath(dragged.path);
  if (parentDir === destParentDir) {
    return false;
  }
  if (
    dragged.kind === "folder" &&
    (destParentDir === dragged.path || destParentDir.startsWith(`${dragged.path}/`))
  ) {
    return false;
  }
  if (hasEntryCollision(destParentDir, fileName, files, folders)) {
    return false;
  }
  return true;
}

function remapFolderPrefix(targetPath: string, oldPrefix: string, newPrefix: string): string {
  if (targetPath === oldPrefix) {
    return newPrefix;
  }
  if (targetPath.startsWith(`${oldPrefix}/`)) {
    return `${newPrefix}${targetPath.slice(oldPrefix.length)}`;
  }
  return targetPath;
}

export function Sidebar({
  workspaceRoot,
  activeWorkspaceId,
  activeWorkspaceName,
  workspaces,
  files,
  folders,
  proposals,
  activePath,
  selectedProposalId,
  activeContentHash,
  selectedFolderPath,
  lastAcceptedFolder,
  sidebarMode,
  searchFocusRequestId,
  proposalsByPath,
  staleConflicts,
  sidebarResize,
  mcpStatus,
  onOpenConnectAgent,
  onSelectFile,
  onSelectProposal,
  onSelectSearchMatch,
  onSelectFolder,
  onCreateFile,
  onCreateFolder,
  onRenameFileAtPath,
  onRenameFolder,
  onMoveFile,
  onMoveFolder,
  onDeleteEntry,
  onRefreshWorkspaces,
  onSwitchWorkspace,
  onNewWorkspace,
  onOpenFolder,
  onRevealWorkspace,
  onRemoveWorkspace,
  onError,
}: SidebarProps) {
  const isMac = isMacPlatform();
  const tree = useMemo(() => buildFileTree(files, folders, proposals), [files, folders, proposals]);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    collectAllFolderPaths(tree, initial);
    return initial;
  });
  const [renamingEntry, setRenamingEntry] = useState<RenamingTreeEntry | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameSubmitting, setRenameSubmitting] = useState(false);
  const [contextMenuTargetPath, setContextMenuTargetPath] = useState<string | null>(null);
  const [draggedItem, setDraggedItem] = useState<DraggedTreeItem | null>(null);
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);

  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const committingRenameRef = useRef(false);
  const skipNextBlurRef = useRef(false);
  const draggedItemRef = useRef<DraggedTreeItem | null>(null);
  const seenProposalIdsRef = useRef<Set<string>>(new Set());
  const hoverExpandTimerRef = useRef<{
    readonly folderPath: string;
    readonly timerId: number;
  } | null>(null);

  const clearHoverExpandTimer = () => {
    if (hoverExpandTimerRef.current !== null) {
      window.clearTimeout(hoverExpandTimerRef.current.timerId);
      hoverExpandTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearHoverExpandTimer();
    };
  }, []);

  // Clear selected or renaming entry if it disappears from the tree.
  useEffect(() => {
    const folderSet = new Set(folders);
    const fileSet = new Set(files);
    if (selectedFolderPath && !folderSet.has(selectedFolderPath)) {
      onSelectFolder(null);
    }
    if (renamingEntry) {
      const stillExists =
        renamingEntry.kind === "folder"
          ? folderSet.has(renamingEntry.path)
          : fileSet.has(renamingEntry.path);
      if (!stillExists) {
        setRenamingEntry(null);
        setRenameError(null);
      }
    }
  }, [files, folders, selectedFolderPath, renamingEntry, onSelectFolder]);

  // Auto-expand ancestor folders when a file is selected or when any new proposal
  // (edit, create_file, or create_folder) arrives inside a collapsed or virtual folder.
  useEffect(() => {
    const ancestorsToOpen = new Set<string>();
    if (activePath) {
      for (const ancestor of getAncestorFolderPaths(activePath)) {
        ancestorsToOpen.add(ancestor);
      }
    }

    const activeProposalIds = new Set<string>();
    for (const proposal of proposals) {
      activeProposalIds.add(proposal.id);
      if (!seenProposalIdsRef.current.has(proposal.id)) {
        seenProposalIdsRef.current.add(proposal.id);
        for (const ancestor of getAncestorFolderPaths(proposal.path)) {
          ancestorsToOpen.add(ancestor);
        }
      }
    }
    for (const seenId of Array.from(seenProposalIdsRef.current)) {
      if (!activeProposalIds.has(seenId)) {
        seenProposalIdsRef.current.delete(seenId);
      }
    }

    if (ancestorsToOpen.size === 0) {
      return;
    }
    setExpandedFolders((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const folder of ancestorsToOpen) {
        if (!next.has(folder)) {
          next.add(folder);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activePath, proposals]);

  // Expand and select a newly accepted folder proposal.
  useEffect(() => {
    if (!lastAcceptedFolder) {
      return;
    }
    const targetPath = lastAcceptedFolder.path;
    const toOpen = [...getAncestorFolderPaths(targetPath), targetPath];
    setExpandedFolders((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const folder of toOpen) {
        if (!next.has(folder)) {
          next.add(folder);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    onSelectFolder(targetPath);
  }, [lastAcceptedFolder, onSelectFolder]);

  // Focus and select text (stem only for `.md` files) whenever an entry enters inline rename mode.
  useEffect(() => {
    if (!renamingEntry) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (!input) {
        return;
      }
      input.focus();
      if (renamingEntry.kind === "file" && /\.md$/i.test(input.value)) {
        input.setSelectionRange(0, input.value.length - 3);
      } else {
        input.select();
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [renamingEntry]);

  const foldersWithPending = useMemo(() => {
    const set = new Set<string>();
    for (const proposalPath of proposalsByPath.keys()) {
      for (const ancestor of getAncestorFolderPaths(proposalPath)) {
        set.add(ancestor);
      }
    }
    return set;
  }, [proposalsByPath]);

  const conflictedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const conflict of staleConflicts.values()) {
      set.add(conflict.path);
    }
    return set;
  }, [staleConflicts]);

  const expandAncestors = (relPath: string, includeSelf = false) => {
    const toOpen = getAncestorFolderPaths(relPath);
    if (includeSelf) {
      toOpen.push(relPath);
    }
    if (toOpen.length === 0) {
      return;
    }
    setExpandedFolders((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const folder of toOpen) {
        if (!next.has(folder)) {
          next.add(folder);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const toggleFolder = (folderPath: string, select = true) => {
    if (select) {
      onSelectFolder(folderPath);
    }
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) {
        next.delete(folderPath);
      } else {
        next.add(folderPath);
      }
      return next;
    });
  };

  const startEntryRename = (kind: DeleteEntryKind, entryPath: string, currentName: string) => {
    setRenamingEntry({ kind, path: entryPath });
    setRenameDraft(currentName);
    setRenameError(null);
  };

  const cancelEntryRename = () => {
    setRenamingEntry(null);
    setRenameDraft("");
    setRenameError(null);
  };

  const commitEntryRename = async (options: { revertIfBlank: boolean }) => {
    if (committingRenameRef.current || !renamingEntry) {
      return;
    }

    const { kind, path: oldPath } = renamingEntry;
    const currentName = splitRelativePath(oldPath).fileName;
    const trimmed = renameDraft.trim();

    if (trimmed.length === 0) {
      if (options.revertIfBlank) {
        cancelEntryRename();
      } else {
        setRenameError(kind === "folder" ? "Folder name cannot be empty." : "File name cannot be empty.");
      }
      return;
    }

    if (kind === "file") {
      const stem = trimmed.replace(/\.md$/i, "").trim();
      if (stem.length === 0) {
        if (options.revertIfBlank) {
          cancelEntryRename();
        } else {
          setRenameError("File name cannot be empty.");
        }
        return;
      }
      if (`${stem}.md` === currentName) {
        cancelEntryRename();
        return;
      }
    } else if (trimmed === currentName) {
      cancelEntryRename();
      return;
    }

    committingRenameRef.current = true;
    setRenameSubmitting(true);
    try {
      if (kind === "file") {
        const outcome = await onRenameFileAtPath(oldPath, trimmed);
        if (outcome.ok) {
          cancelEntryRename();
        } else {
          setRenameError(outcome.error ?? "Could not rename file.");
        }
        return;
      }

      const outcome = await onRenameFolder(oldPath, trimmed);
      if (outcome.ok) {
        const nextPath = outcome.newPath ?? oldPath;
        if (nextPath !== oldPath) {
          setExpandedFolders((prev) => {
            const next = new Set<string>();
            for (const path of prev) {
              next.add(remapFolderPrefix(path, oldPath, nextPath));
            }
            return next;
          });
          if (selectedFolderPath) {
            const remappedSelected = remapFolderPrefix(selectedFolderPath, oldPath, nextPath);
            if (remappedSelected !== selectedFolderPath) {
              onSelectFolder(remappedSelected);
            }
          }
        }
        cancelEntryRename();
      } else {
        setRenameError(outcome.error ?? "Could not rename folder.");
      }
    } finally {
      committingRenameRef.current = false;
      setRenameSubmitting(false);
    }
  };

  const handleCreateFileInDir = async (parentDir?: string) => {
    const createdPath = await onCreateFile(parentDir);
    if (createdPath) {
      expandAncestors(createdPath);
      onSelectFolder(null);
    }
  };

  const handleCreateFolderInDir = async (parentDir?: string) => {
    const createdPath = await onCreateFolder(parentDir);
    if (createdPath) {
      expandAncestors(createdPath);
      onSelectFolder(createdPath);
      startEntryRename("folder", createdPath, splitRelativePath(createdPath).fileName);
    }
  };

  const handleCreateFileClick = async () => {
    await handleCreateFileInDir(selectedFolderPath ?? undefined);
  };

  const handleCreateFolderClick = async () => {
    await handleCreateFolderInDir(selectedFolderPath ?? undefined);
  };

  const openContextMenu = async (
    event: React.MouseEvent,
    kind: DeleteEntryKind,
    relPath: string,
    name: string,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenuTargetPath(relPath);
    try {
      const action = await window.saphren.entry.showContextMenu(relPath, kind);
      setContextMenuTargetPath(null);
      if (!action) {
        return;
      }
      switch (action) {
        case "new-file":
          void handleCreateFileInDir(relPath);
          break;
        case "new-folder":
          void handleCreateFolderInDir(relPath);
          break;
        case "rename":
          startEntryRename(kind, relPath, name);
          break;
        case "delete":
          void onDeleteEntry(relPath, kind);
          break;
      }
    } catch (err) {
      setContextMenuTargetPath(null);
      onError(err);
    }
  };

  const handleTreeItemKeyDown = (
    event: React.KeyboardEvent,
    kind: DeleteEntryKind,
    relPath: string,
  ) => {
    const isDeleteShortcut = isMac
      ? event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === "Backspace"
      : !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === "Delete";
    if (!isDeleteShortcut) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void onDeleteEntry(relPath, kind);
  };

  const resetDragState = () => {
    clearHoverExpandTimer();
    draggedItemRef.current = null;
    setDraggedItem(null);
    setDropTargetDir(null);
  };

  const handleDragStart = (
    event: React.DragEvent,
    kind: DeleteEntryKind,
    relPath: string,
  ) => {
    if (renamingEntry) {
      event.preventDefault();
      return;
    }
    const payload: DraggedTreeItem = { kind, path: relPath };
    draggedItemRef.current = payload;
    setDraggedItem(payload);
    setDropTargetDir(null);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(TREE_ITEM_MIME, JSON.stringify(payload));
    event.dataTransfer.setData("text/plain", relPath);
  };

  const scheduleFolderAutoExpand = (folderPath: string) => {
    if (expandedFolders.has(folderPath)) {
      clearHoverExpandTimer();
      return;
    }
    if (hoverExpandTimerRef.current?.folderPath === folderPath) {
      return;
    }
    clearHoverExpandTimer();
    const timerId = window.setTimeout(() => {
      hoverExpandTimerRef.current = null;
      setExpandedFolders((prev) => {
        if (prev.has(folderPath)) {
          return prev;
        }
        const next = new Set(prev);
        next.add(folderPath);
        return next;
      });
    }, HOVER_EXPAND_DELAY_MS);
    hoverExpandTimerRef.current = { folderPath, timerId };
  };

  const handleDragOverTarget = (
    event: React.DragEvent,
    destParentDir: string,
    autoExpandFolderPath: string | null,
  ) => {
    const dragged = draggedItemRef.current;
    if (!dragged) {
      return;
    }
    event.stopPropagation();
    if (!canDropTreeItem(dragged, destParentDir, files, folders)) {
      clearHoverExpandTimer();
      event.dataTransfer.dropEffect = "none";
      if (dropTargetDir !== null) {
        setDropTargetDir(null);
      }
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dropTargetDir !== destParentDir) {
      setDropTargetDir(destParentDir);
    }
    if (autoExpandFolderPath) {
      scheduleFolderAutoExpand(autoExpandFolderPath);
    } else {
      clearHoverExpandTimer();
    }
  };

  const handleDropOnTarget = async (event: React.DragEvent, destParentDir: string) => {
    event.preventDefault();
    event.stopPropagation();
    const dragged = draggedItemRef.current;
    resetDragState();
    if (!dragged) {
      return;
    }
    if (splitRelativePath(dragged.path).parentDir === destParentDir) {
      return;
    }
    if (
      dragged.kind === "folder" &&
      (destParentDir === dragged.path || destParentDir.startsWith(`${dragged.path}/`))
    ) {
      return;
    }

    if (dragged.kind === "file") {
      const outcome = await onMoveFile(dragged.path, destParentDir);
      if (outcome.ok && outcome.changed && destParentDir) {
        expandAncestors(destParentDir, true);
      }
      return;
    }

    const outcome = await onMoveFolder(dragged.path, destParentDir);
    if (outcome.ok && outcome.changed) {
      const nextPath = outcome.newPath ?? dragged.path;
      setExpandedFolders((prev) => {
        const next = new Set<string>();
        for (const folder of prev) {
          next.add(remapFolderPrefix(folder, dragged.path, nextPath));
        }
        if (destParentDir) {
          for (const ancestor of getAncestorFolderPaths(destParentDir)) {
            next.add(ancestor);
          }
          next.add(destParentDir);
        }
        return next;
      });
      if (selectedFolderPath) {
        const remappedSelected = remapFolderPrefix(selectedFolderPath, dragged.path, nextPath);
        if (remappedSelected !== selectedFolderPath) {
          onSelectFolder(remappedSelected);
        }
      }
    }
  };

  const renderNodes = (nodes: readonly FileTreeNode[], depth: number) =>
    nodes.map((node) => {
      if (node.kind === "folder") {
        const isExpanded = expandedFolders.has(node.path);
        const folderProposal = !node.isVirtual ? proposalsByPath.get(node.path) : undefined;
        const selfProposalId = node.pendingProposalId ?? folderProposal?.id;
        const hasPendingSelf = selfProposalId !== undefined;
        const isReviewingSelf =
          hasPendingSelf && selectedProposalId === selfProposalId;
        const isPendingFolderMove = folderProposal?.kind === "move";
        const isPendingFolderDelete = folderProposal?.kind === "delete";
        const isSelected =
          !node.isVirtual && selectedProposalId === null && selectedFolderPath === node.path;
        const isRenaming =
          !node.isVirtual && renamingEntry?.kind === "folder" && renamingEntry.path === node.path;
        const isContextTarget = !node.isVirtual && contextMenuTargetPath === node.path;
        const isDraggingSelf =
          !node.isVirtual && draggedItem?.kind === "folder" && draggedItem.path === node.path;
        const isDropTarget = !node.isVirtual && dropTargetDir === node.path;
        const hasHiddenPending = !isExpanded && foldersWithPending.has(node.path);
        const hasConflictSelf = hasPendingSelf && conflictedPaths.has(node.path);
        const paddingLeft = 8 + depth * 12;

        if (node.isVirtual) {
          return (
            <div key={node.path} className="flex flex-col gap-px">
              <button
                type="button"
                draggable={false}
                onClick={() => {
                  if (node.pendingProposalId) {
                    onSelectFolder(null);
                    onSelectProposal(node.pendingProposalId);
                  } else {
                    toggleFolder(node.path, false);
                  }
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onDragOver={(event) => {
                  event.stopPropagation();
                  clearHoverExpandTimer();
                  event.dataTransfer.dropEffect = "none";
                  if (dropTargetDir !== null) {
                    setDropTargetDir(null);
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  resetDragState();
                }}
                style={{ paddingLeft }}
                className={
                  isReviewingSelf
                    ? "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] bg-surface-selected pr-2 text-left text-[13px]/4 font-medium text-text-primary"
                    : "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] pr-2 text-left text-[13px]/4 text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-secondary"
                }
              >
                <span
                  onClick={
                    node.pendingProposalId && node.children.length > 0
                      ? (event) => {
                          event.stopPropagation();
                          toggleFolder(node.path, false);
                        }
                      : undefined
                  }
                  className="flex w-3 shrink-0 justify-center text-text-muted"
                >
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 16 16"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                    aria-hidden="true"
                  >
                    {isExpanded ? (
                      <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.8" />
                    ) : (
                      <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.8" />
                    )}
                  </svg>
                </span>
                <span className="min-w-0 grow truncate italic">{node.name}</span>
                <span className="flex shrink-0 items-center justify-end gap-1">
                  <span
                    title={
                      hasPendingSelf
                        ? "Proposed new folder"
                        : "Parent folder created on approval"
                    }
                    className="font-mono text-[11px]/4 font-medium text-diff-add"
                  >
                    +
                  </span>
                  {hasConflictSelf && (
                    <span
                      title="Proposal conflict"
                      className="size-1.5 shrink-0 rounded-full bg-conflict"
                    />
                  )}
                  {(hasPendingSelf || hasHiddenPending) && (
                    <span
                      title={
                        hasConflictSelf
                          ? "Pending folder proposal (conflict)"
                          : hasPendingSelf
                            ? "Pending new folder proposal"
                            : "Contains pending proposals"
                      }
                      className={`size-1.5 shrink-0 rounded-full ${
                        hasPendingSelf ? "bg-accent" : "bg-accent/70"
                      }`}
                    />
                  )}
                </span>
              </button>
              {isExpanded && renderNodes(node.children, depth + 1)}
            </div>
          );
        }

        return (
          <div key={node.path} className="flex flex-col gap-px">
            {isRenaming ? (
              <div className="flex flex-col">
                <div
                  style={{ paddingLeft }}
                  className={`flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] bg-surface-selected pr-2 ring-1 ${
                    renameError ? "ring-danger-border" : "ring-border-control-hover"
                  }`}
                >
                  <span className="flex w-3 shrink-0 justify-center text-text-muted">
                    <svg
                      width="10"
                      height="10"
                      viewBox="0 0 16 16"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                      aria-hidden="true"
                    >
                      {isExpanded ? (
                        <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.8" />
                      ) : (
                        <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.8" />
                      )}
                    </svg>
                  </span>
                  <input
                    ref={renameInputRef}
                    type="text"
                    value={renameDraft}
                    readOnly={renameSubmitting}
                    aria-label="Folder name"
                    aria-invalid={renameError !== null}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => {
                      setRenameDraft(event.target.value);
                      if (renameError) {
                        setRenameError(null);
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        skipNextBlurRef.current = true;
                        void commitEntryRename({ revertIfBlank: false }).finally(() => {
                          skipNextBlurRef.current = false;
                        });
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        skipNextBlurRef.current = true;
                        cancelEntryRename();
                      }
                    }}
                    onBlur={() => {
                      if (skipNextBlurRef.current) {
                        skipNextBlurRef.current = false;
                        return;
                      }
                      void commitEntryRename({ revertIfBlank: true });
                    }}
                    className="min-w-0 grow bg-transparent text-[13px]/4 text-text-primary focus:outline-none"
                  />
                </div>
                {renameError && (
                  <p
                    role="alert"
                    style={{ paddingLeft: paddingLeft + 18 }}
                    className="py-1 pr-2 text-[11px]/3.5 text-danger-text"
                  >
                    {renameError}
                  </p>
                )}
              </div>
            ) : (
              <button
                type="button"
                draggable={!renamingEntry}
                onClick={() => {
                  if (selfProposalId) {
                    onSelectFolder(null);
                    onSelectProposal(selfProposalId);
                  } else {
                    toggleFolder(node.path);
                  }
                }}
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  startEntryRename("folder", node.path, node.name);
                }}
                onContextMenu={(event) => void openContextMenu(event, "folder", node.path, node.name)}
                onKeyDown={(event) => handleTreeItemKeyDown(event, "folder", node.path)}
                onDragStart={(event) => handleDragStart(event, "folder", node.path)}
                onDragEnd={resetDragState}
                onDragOver={(event) => handleDragOverTarget(event, node.path, node.path)}
                onDrop={(event) => void handleDropOnTarget(event, node.path)}
                style={{ paddingLeft }}
                className={`${
                  isDropTarget
                    ? "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] bg-accent/15 pr-2 text-left text-[13px]/4 font-medium text-text-primary ring-1 ring-inset ring-accent/70"
                    : isContextTarget
                      ? "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] bg-surface-selected pr-2 text-left text-[13px]/4 font-medium text-text-primary ring-1 ring-inset ring-border-control-hover"
                      : isSelected || isReviewingSelf
                        ? "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] bg-surface-selected pr-2 text-left text-[13px]/4 font-medium text-text-primary"
                        : "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] pr-2 text-left text-[13px]/4 text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
                }${isDraggingSelf ? " opacity-45" : ""}`}
              >
                <span
                  onClick={
                    selfProposalId
                      ? (event) => {
                          event.stopPropagation();
                          toggleFolder(node.path, false);
                        }
                      : undefined
                  }
                  className="flex w-3 shrink-0 justify-center text-text-muted"
                >
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 16 16"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                    aria-hidden="true"
                  >
                    {isExpanded ? (
                      <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.8" />
                    ) : (
                      <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.8" />
                    )}
                  </svg>
                </span>
                <span
                  className={
                    isPendingFolderDelete
                      ? "min-w-0 grow truncate text-text-muted line-through"
                      : "min-w-0 grow truncate"
                  }
                >
                  {node.name}
                </span>
                <span className="flex shrink-0 items-center justify-end gap-1">
                  {isPendingFolderMove && (
                    <span
                      title={`Proposed move to ${folderProposal?.targetPath ?? ""}`}
                      className="font-mono text-[11px]/4 font-medium text-accent"
                    >
                      →
                    </span>
                  )}
                  {hasConflictSelf && (
                    <span
                      title="Proposal conflict"
                      className="size-1.5 shrink-0 rounded-full bg-conflict"
                    />
                  )}
                  {(hasPendingSelf || hasHiddenPending) && (
                    <span
                      title={
                        isPendingFolderDelete
                          ? "Pending folder delete proposal"
                          : isPendingFolderMove
                            ? `Pending move to ${folderProposal?.targetPath ?? ""}`
                            : hasPendingSelf
                              ? "Pending folder proposal"
                              : "Contains pending proposals"
                      }
                      className={`size-1.5 shrink-0 rounded-full ${
                        isPendingFolderDelete
                          ? "bg-danger"
                          : hasPendingSelf
                            ? "bg-accent"
                            : "bg-accent/70"
                      }`}
                    />
                  )}
                </span>
              </button>
            )}
            {isExpanded && renderNodes(node.children, depth + 1)}
          </div>
        );
      }

      if (node.isVirtual) {
        const isReviewingSelf =
          node.pendingProposalId !== undefined && selectedProposalId === node.pendingProposalId;
        const hasConflict = conflictedPaths.has(node.path);
        const paddingLeft = 26 + depth * 12;

        return (
          <button
            key={node.path}
            type="button"
            draggable={false}
            onClick={() => {
              onSelectFolder(null);
              if (node.pendingProposalId) {
                onSelectProposal(node.pendingProposalId);
              }
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onDragOver={(event) => {
              event.stopPropagation();
              clearHoverExpandTimer();
              event.dataTransfer.dropEffect = "none";
              if (dropTargetDir !== null) {
                setDropTargetDir(null);
              }
            }}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              resetDragState();
            }}
            style={{ paddingLeft }}
            className={
              isReviewingSelf
                ? "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] bg-surface-selected pr-2 text-left text-[13px]/4 font-medium text-text-primary"
                : "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] pr-2 text-left text-[13px]/4 text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-secondary"
            }
          >
            <span className="min-w-0 grow truncate italic">{node.name}</span>
            <span className="flex shrink-0 items-center justify-end gap-1">
              <span
                title="Proposed new file"
                className="font-mono text-[11px]/4 font-medium text-diff-add"
              >
                +
              </span>
              {hasConflict && (
                <span
                  title="Proposal conflict"
                  className="size-1.5 shrink-0 rounded-full bg-conflict"
                />
              )}
              <span
                title={hasConflict ? "Pending new file (conflict)" : "Pending new file proposal"}
                className="size-1.5 shrink-0 rounded-full bg-accent"
              />
            </span>
          </button>
        );
      }

      const fileProposal = proposalsByPath.get(node.path);
      const isReviewingFileProposal =
        fileProposal !== undefined && selectedProposalId === fileProposal.id;
      const isSelected =
        isReviewingFileProposal || (selectedProposalId === null && activePath === node.path);
      const isRenamingFile = renamingEntry?.kind === "file" && renamingEntry.path === node.path;
      const isContextTarget = contextMenuTargetPath === node.path;
      const isDraggingSelf = draggedItem?.kind === "file" && draggedItem.path === node.path;
      const hasPending = fileProposal !== undefined;
      const isPendingFileMove = fileProposal?.kind === "move";
      const isPendingFileDelete = fileProposal?.kind === "delete";
      const hasConflict = conflictedPaths.has(node.path);
      const paddingLeft = 26 + depth * 12;
      const fileParentDir = splitRelativePath(node.path).parentDir;

      if (isRenamingFile) {
        return (
          <div key={node.path} className="flex flex-col">
            <div
              style={{ paddingLeft }}
              className={`flex h-7 shrink-0 items-center rounded-[5px] bg-surface-selected pr-2 ring-1 ${
                renameError ? "ring-danger-border" : "ring-border-control-hover"
              }`}
            >
              <input
                ref={renameInputRef}
                type="text"
                value={renameDraft}
                readOnly={renameSubmitting}
                aria-label="File name"
                aria-invalid={renameError !== null}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setRenameDraft(event.target.value);
                  if (renameError) {
                    setRenameError(null);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    skipNextBlurRef.current = true;
                    void commitEntryRename({ revertIfBlank: false }).finally(() => {
                      skipNextBlurRef.current = false;
                    });
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    skipNextBlurRef.current = true;
                    cancelEntryRename();
                  }
                }}
                onBlur={() => {
                  if (skipNextBlurRef.current) {
                    skipNextBlurRef.current = false;
                    return;
                  }
                  void commitEntryRename({ revertIfBlank: true });
                }}
                className="min-w-0 grow bg-transparent text-[13px]/4 text-text-primary focus:outline-none"
              />
            </div>
            {renameError && (
              <p
                role="alert"
                style={{ paddingLeft }}
                className="py-1 pr-2 text-[11px]/3.5 text-danger-text"
              >
                {renameError}
              </p>
            )}
          </div>
        );
      }

      return (
        <button
          key={node.path}
          type="button"
          draggable={!renamingEntry}
          onClick={() => {
            onSelectFolder(null);
            if (fileProposal && (fileProposal.kind === "move" || fileProposal.kind === "delete")) {
              onSelectProposal(fileProposal.id);
              return;
            }
            onSelectFile(node.path);
          }}
          onContextMenu={(event) => void openContextMenu(event, "file", node.path, node.name)}
          onKeyDown={(event) => handleTreeItemKeyDown(event, "file", node.path)}
          onDragStart={(event) => handleDragStart(event, "file", node.path)}
          onDragEnd={resetDragState}
          onDragOver={(event) => handleDragOverTarget(event, fileParentDir, null)}
          onDrop={(event) => void handleDropOnTarget(event, fileParentDir)}
          style={{ paddingLeft }}
          className={`${
            isContextTarget
              ? "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] bg-surface-selected pr-2 text-left text-[13px]/4 font-medium text-text-primary ring-1 ring-inset ring-border-control-hover"
              : isSelected
                ? "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] bg-surface-selected pr-2 text-left text-[13px]/4 font-medium text-text-primary"
                : "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] pr-2 text-left text-[13px]/4 text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
          }${isDraggingSelf ? " opacity-45" : ""}`}
        >
          <span
            className={
              isPendingFileDelete
                ? "min-w-0 grow truncate text-text-muted line-through"
                : "min-w-0 grow truncate"
            }
          >
            {node.name}
          </span>
          <span className="flex shrink-0 items-center justify-end gap-1">
            {isPendingFileMove && (
              <span
                title={`Proposed move to ${fileProposal?.targetPath ?? ""}`}
                className="font-mono text-[11px]/4 font-medium text-accent"
              >
                →
              </span>
            )}
            {hasConflict && (
              <span
                title="Proposal conflict"
                className="size-1.5 shrink-0 rounded-full bg-conflict"
              />
            )}
            {hasPending && (
              <span
                title={
                  isPendingFileDelete
                    ? "Pending delete proposal"
                    : isPendingFileMove
                      ? `Pending move to ${fileProposal?.targetPath ?? ""}`
                      : hasConflict
                        ? "Pending proposal (conflict)"
                        : "Pending proposal"
                }
                className={`size-1.5 shrink-0 rounded-full ${
                  isPendingFileDelete ? "bg-danger" : "bg-accent"
                }`}
              />
            )}
          </span>
        </button>
      );
    });

  const mcpDotClass = mcpStatus.running
    ? "bg-diff-add"
    : mcpStatus.error
      ? "bg-conflict"
      : "bg-text-faint";

  const mcpSummaryLabel = mcpStatus.running
    ? mcpStatus.connectedClients > 0
      ? `${mcpStatus.connectedClients} connected`
      : "Running"
    : mcpStatus.error?.code === "PortInUse"
      ? `Port ${mcpStatus.error.port ?? mcpStatus.configuredPort} busy`
      : mcpStatus.error
        ? "Error"
        : "Off";

  return (
    <aside className="relative flex w-(--sidebar-width) shrink-0 flex-col border-r border-border bg-surface-sidebar select-none max-sm:absolute max-sm:inset-y-10 max-sm:left-0 max-sm:z-20 max-sm:max-w-[calc(100vw-2rem)] max-sm:shadow-xl">
      {workspaceRoot && sidebarMode === "files" && (
        <div
          role="toolbar"
          aria-label="Workspace actions"
          className="flex shrink-0 items-center justify-center gap-1.5 px-2 pt-2.5 pb-1.5"
        >
          <button
            type="button"
            onClick={() => void handleCreateFileClick()}
            title={
              selectedFolderPath
                ? `New file in ${selectedFolderPath} (${isMac ? "⌘N" : "Ctrl+N"})`
                : `New file (${isMac ? "⌘N" : "Ctrl+N"})`
            }
            aria-label="New file"
            className="flex size-7 items-center justify-center rounded-[5px] text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
          >
            <HugeiconsIcon icon={PencilEdit02Icon} size={17} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            onClick={() => void handleCreateFolderClick()}
            title={selectedFolderPath ? `New folder in ${selectedFolderPath}` : "New folder"}
            aria-label="New folder"
            className="flex size-7 items-center justify-center rounded-[5px] text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
          >
            <HugeiconsIcon icon={FolderPlusIcon} size={17} strokeWidth={1.6} />
          </button>
        </div>
      )}

      {workspaceRoot && sidebarMode === "search" ? (
        <WorkspaceSearchPanel
          query={searchQuery}
          caseSensitive={searchCaseSensitive}
          focusRequestId={searchFocusRequestId}
          files={files}
          activePath={activePath}
          activeContentHash={activeContentHash}
          proposalsByPath={proposalsByPath}
          staleConflicts={staleConflicts}
          onQueryChange={setSearchQuery}
          onCaseSensitiveChange={setSearchCaseSensitive}
          onSelectMatch={onSelectSearchMatch}
          onError={onError}
        />
      ) : (
        <div
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onSelectFolder(null);
            }
          }}
          onDragOver={(event) => handleDragOverTarget(event, "", null)}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              clearHoverExpandTimer();
              setDropTargetDir(null);
            }
          }}
          onDrop={(event) => void handleDropOnTarget(event, "")}
          className={`flex min-h-0 grow flex-col gap-px overflow-y-auto px-2 pt-1 pb-2 transition-colors duration-150 ${
            dropTargetDir === "" ? "bg-accent/5 ring-1 ring-inset ring-accent/40" : ""
          }`}
        >
          {!workspaceRoot ? (
            <div className="flex grow flex-col items-center justify-center px-4 text-center">
              <p className="text-xs/5 text-text-muted">No folder open.</p>
            </div>
          ) : tree.length === 0 ? (
            <div className="px-3 py-6 text-xs/5 text-text-muted">
              No <code className="font-mono text-text-secondary">.md</code> files yet. Create a new
              file or folder above.
            </div>
          ) : (
            <>
              {renderNodes(tree, 0)}
              {draggedItem && draggedItem.path.includes("/") && (
                <div
                  onDragOver={(event) => handleDragOverTarget(event, "", null)}
                  onDrop={(event) => void handleDropOnTarget(event, "")}
                  className={`mt-2 flex min-h-9 shrink-0 items-center justify-center rounded-[5px] border border-dashed px-2 text-[11px]/4 transition-colors duration-150 ${
                    dropTargetDir === ""
                      ? "border-accent/80 bg-accent/12 text-text-primary"
                      : "border-border-control text-text-muted"
                  }`}
                >
                  Drop to move to workspace root
                </div>
              )}
            </>
          )}
        </div>
      )}

      <div className="border-t border-border-subtle px-2 py-2">
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="text-[11px]/4 font-medium text-text-muted">MCP</span>
          <span className="flex items-center gap-1.5 text-[11px]/4 text-text-muted">
            <span className={`size-1.5 shrink-0 rounded-full ${mcpDotClass}`} />
            <span className={mcpStatus.error && !mcpStatus.running ? "text-conflict-title" : ""}>
              {mcpSummaryLabel}
            </span>
          </span>
        </div>
        <button
          type="button"
          onClick={onOpenConnectAgent}
          aria-haspopup="dialog"
          className="flex h-7 w-full items-center gap-2 rounded-[5px] border border-border-control bg-surface-elevated/70 px-2.5 text-left text-xs/4 font-medium text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-sidebar-hover hover:text-text-primary"
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 16 16"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="shrink-0 text-text-secondary"
            aria-hidden="true"
          >
            <path
              d="M6.5 3.5v2.75M9.5 3.5v2.75M4.5 6.25h7v1.75a3.5 3.5 0 0 1-7 0V6.25ZM8 11.5v2"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="grow truncate">Connect agent</span>
        </button>
      </div>

      <WorkspaceSwitcher
        workspaceRoot={workspaceRoot}
        activeWorkspaceId={activeWorkspaceId}
        activeWorkspaceName={activeWorkspaceName}
        workspaces={workspaces}
        onRefreshWorkspaces={onRefreshWorkspaces}
        onSwitchWorkspace={onSwitchWorkspace}
        onNewWorkspace={onNewWorkspace}
        onOpenFolder={onOpenFolder}
        onRevealWorkspace={onRevealWorkspace}
        onRemoveWorkspace={onRemoveWorkspace}
      />

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuemin={sidebarResize.minWidth}
        aria-valuemax={sidebarResize.maxWidth}
        aria-valuenow={sidebarResize.width}
        tabIndex={0}
        title="Drag to resize sidebar (double-click to reset)"
        onPointerDown={sidebarResize.onResizePointerDown}
        onDoubleClick={sidebarResize.onResizeDoubleClick}
        onKeyDown={sidebarResize.onResizeKeyDown}
        onPointerEnter={() => sidebarResize.onHandleHoverChange(true)}
        onPointerLeave={() => sidebarResize.onHandleHoverChange(false)}
        className="group absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize focus:outline-none"
      >
        <span
          className={
            sidebarResize.isResizing
              ? "pointer-events-none absolute inset-y-0 right-[3px] w-[2px] bg-accent/80"
              : sidebarResize.isHandleHovered
                ? "pointer-events-none absolute inset-y-0 right-[3px] w-[2px] bg-border-control-hover transition-colors duration-150 group-focus-visible:bg-accent/80"
                : "pointer-events-none absolute inset-y-0 right-[3px] w-[2px] bg-transparent transition-colors duration-150 group-focus-visible:bg-accent/80"
          }
        />
      </div>
    </aside>
  );
}
