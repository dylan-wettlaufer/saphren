import { useEffect, useMemo, useRef, useState } from "react";
import {
  getWorkspaceFileKind,
  type DeleteEntryKind,
  type WorkspaceFileNode,
  type WorkspaceListItem,
} from "@shared/ipc";
import { splitRelativePath } from "@shared/quick-switcher";
import type { SidebarResizeState } from "../hooks/useSidebarWidth";
import type {
  MoveEntryOutcome,
  RenameFileOutcome,
  RenameFolderOutcome,
} from "../hooks/useWorkspace";
import type { FileTreeNode } from "../types";
import {
  buildFileTree,
  getAncestorFolderPaths,
  isMacPlatform,
  stripMdExtension,
} from "../utils/file-tree";
import {
  BoardSvg,
  ChevronDownSvg,
  ChevronRightSvg,
  FileDocSvg,
  FilePlusSvg,
  FolderClosedSvg,
  FolderOpenSvg,
  FolderPlusSvg,
  PlusSvg,
  SettingsGearSvg,
  SidebarToggleSvg,
} from "./Icons";
import { Tooltip } from "./Tooltip";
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
  fileNodes: readonly WorkspaceFileNode[];
  activePath: string | null;
  selectedFolderPath: string | null;
  sidebarResize: SidebarResizeState;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
  onSelectFile: (relPath: string) => void;
  onSelectFolder: (folderPath: string | null) => void;
  onCreateFile: (parentDir?: string) => Promise<string | null>;
  onCreateBoard: (parentDir?: string) => Promise<string | null>;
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
  fileNodes,
  activePath,
  selectedFolderPath,
  sidebarResize,
  onToggleSidebar,
  onOpenSettings,
  onSelectFile,
  onSelectFolder,
  onCreateFile,
  onCreateBoard,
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
  const tree = useMemo(() => buildFileTree(files, folders, fileNodes), [files, folders, fileNodes]);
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
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [draggedItem, setDraggedItem] = useState<DraggedTreeItem | null>(null);
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null);

  const createMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const createMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const createMenuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const committingRenameRef = useRef(false);
  const skipNextBlurRef = useRef(false);
  const draggedItemRef = useRef<DraggedTreeItem | null>(null);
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

  useEffect(() => {
    if (!createMenuOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (
        createMenuContainerRef.current &&
        !createMenuContainerRef.current.contains(event.target as Node)
      ) {
        setCreateMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setCreateMenuOpen(false);
        createMenuButtonRef.current?.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [createMenuOpen]);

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

  // Auto-expand ancestor folders when a file is selected.
  useEffect(() => {
    if (!activePath) {
      return;
    }
    const ancestorsToOpen = getAncestorFolderPaths(activePath);
    if (ancestorsToOpen.length === 0) {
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
  }, [activePath]);

  // Focus and select text (stem only for supported workspace files) whenever an entry enters inline rename mode.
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
      if (renamingEntry.kind === "file") {
        const fileKind = getWorkspaceFileKind(input.value);
        if (fileKind === "markdown") {
          input.setSelectionRange(0, input.value.length - 3);
        } else if (fileKind === "board") {
          input.setSelectionRange(0, input.value.length - 11);
        } else {
          input.select();
        }
      } else {
        input.select();
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [renamingEntry]);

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
      const ext = getWorkspaceFileKind(oldPath) === "board" ? ".excalidraw" : ".md";
      const stem = trimmed.toLowerCase().endsWith(ext)
        ? trimmed.slice(0, -ext.length).trim()
        : trimmed;
      if (stem.length === 0) {
        if (options.revertIfBlank) {
          cancelEntryRename();
        } else {
          setRenameError("File name cannot be empty.");
        }
        return;
      }
      if (`${stem}${ext}` === currentName) {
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

  const handleCreateBoardInDir = async (parentDir?: string) => {
    const createdPath = await onCreateBoard(parentDir);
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
        case "new-board":
          void handleCreateBoardInDir(relPath);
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
        const isSelected = selectedFolderPath === node.path;
        const isRenaming = renamingEntry?.kind === "folder" && renamingEntry.path === node.path;
        const isContextTarget = contextMenuTargetPath === node.path;
        const isDraggingSelf = draggedItem?.kind === "folder" && draggedItem.path === node.path;
        const isDropTarget = dropTargetDir === node.path;
        const paddingLeft = 8 + depth * 18;

        return (
          <div key={node.path} className="flex flex-col gap-0.5">
            {isRenaming ? (
              <div className="flex flex-col">
                <div
                  style={{ paddingLeft }}
                  className={`flex h-[30px] shrink-0 items-center gap-2 rounded-[7px] bg-surface-selected pr-2 ring-1 ${
                    renameError ? "ring-danger-border" : "ring-border-control-hover"
                  }`}
                >
                  <span className="flex size-4 shrink-0 items-center justify-center text-text-muted">
                    {isExpanded ? <FolderOpenSvg size={15} /> : <FolderClosedSvg size={15} />}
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
                    className="min-w-0 grow bg-transparent text-[13px]/[18px] text-text-primary focus:outline-none"
                  />
                </div>
                {renameError && (
                  <p
                    role="alert"
                    style={{ paddingLeft: paddingLeft + 24 }}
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
                onClick={() => toggleFolder(node.path)}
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
                    ? "flex h-[30px] shrink-0 items-center justify-between gap-2 rounded-[7px] bg-accent/15 pr-2 text-left text-[13px]/[18px] font-medium text-text-primary ring-1 ring-inset ring-accent/70"
                    : isContextTarget
                      ? "flex h-[30px] shrink-0 items-center justify-between gap-2 rounded-[7px] bg-surface-selected pr-2 text-left text-[13px]/[18px] font-medium text-text-primary ring-1 ring-inset ring-border-control-hover"
                      : isSelected
                        ? "flex h-[30px] shrink-0 items-center justify-between gap-2 rounded-[7px] bg-surface-selected pr-2 text-left text-[13px]/[18px] font-medium text-text-primary"
                        : "flex h-[30px] shrink-0 items-center justify-between gap-2 rounded-[7px] pr-2 text-left text-[13px]/[18px] text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
                }${isDraggingSelf ? " opacity-45" : ""}`}
              >
                <span className="flex min-w-0 grow items-center gap-2">
                  <span className="flex size-4 shrink-0 items-center justify-center text-text-muted">
                    {isExpanded ? <FolderOpenSvg size={15} /> : <FolderClosedSvg size={15} />}
                  </span>
                  <span className="min-w-0 grow truncate">{node.name}</span>
                </span>
                <span className="flex size-3.5 shrink-0 items-center justify-center text-text-muted">
                  {isExpanded ? (
                    <ChevronDownSvg size={12} strokeWidth={1.8} />
                  ) : (
                    <ChevronRightSvg size={12} strokeWidth={1.8} />
                  )}
                </span>
              </button>
            )}
            {isExpanded && renderNodes(node.children, depth + 1)}
          </div>
        );
      }

      const isSelected = activePath === node.path;
      const isRenamingFile = renamingEntry?.kind === "file" && renamingEntry.path === node.path;
      const isContextTarget = contextMenuTargetPath === node.path;
      const isDraggingSelf = draggedItem?.kind === "file" && draggedItem.path === node.path;
      const paddingLeft = 8 + depth * 18;
      const fileParentDir = splitRelativePath(node.path).parentDir;
      const displayName = stripMdExtension(node.name);

      if (isRenamingFile) {
        return (
          <div key={node.path} className="flex flex-col">
            <div
              style={{ paddingLeft }}
              className={`flex h-[30px] shrink-0 items-center gap-2 rounded-[7px] bg-surface-selected pr-2 ring-1 ${
                renameError ? "ring-danger-border" : "ring-border-control-hover"
              }`}
            >
              <span className="flex size-4 shrink-0 items-center justify-center text-text-primary">
                {node.kind === "board" ? <BoardSvg size={15} /> : <FileDocSvg size={15} />}
              </span>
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
                className="min-w-0 grow bg-transparent text-[13px]/[18px] text-text-primary focus:outline-none"
              />
            </div>
            {renameError && (
              <p
                role="alert"
                style={{ paddingLeft: paddingLeft + 24 }}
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
            onSelectFile(node.path);
          }}
          onDoubleClick={(event) => {
            event.stopPropagation();
            startEntryRename("file", node.path, node.name);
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
              ? "flex h-[30px] shrink-0 items-center gap-2 rounded-[7px] bg-surface-selected pr-2 text-left text-[13px]/[18px] font-medium text-text-primary ring-1 ring-inset ring-border-control-hover"
              : isSelected
                ? "flex h-[30px] shrink-0 items-center gap-2 rounded-[7px] bg-surface-selected pr-2 text-left text-[13px]/[18px] font-medium text-text-primary"
                : "flex h-[30px] shrink-0 items-center gap-2 rounded-[7px] pr-2 text-left text-[13px]/[18px] text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
          }${isDraggingSelf ? " opacity-45" : ""}`}
        >
          <span
            className={
              isSelected || isContextTarget
                ? "flex size-4 shrink-0 items-center justify-center text-text-primary"
                : "flex size-4 shrink-0 items-center justify-center text-text-muted"
            }
          >
            {node.kind === "board" ? <BoardSvg size={15} /> : <FileDocSvg size={15} />}
          </span>
          <span className="min-w-0 grow truncate">{displayName}</span>
        </button>
      );
    });

  return (
    <aside className="relative flex h-full w-(--sidebar-width) shrink-0 flex-col border-r border-border-subtle bg-surface-sidebar px-2.5 pb-3 select-none max-sm:absolute max-sm:inset-y-0 max-sm:left-0 max-sm:z-20 max-sm:max-w-[calc(100vw-2rem)] max-sm:shadow-xl">
      {/* Top window controls row: traffic-light clearance left, create menu & sidebar toggle right */}
      <div
        className={`titlebar-drag flex h-10 shrink-0 items-center justify-end gap-1 pr-0.5 ${
          isMac ? "pl-[72px]" : "pl-1"
        }`}
      >
        <div ref={createMenuContainerRef} className="titlebar-no-drag relative">
          <Tooltip
            label={selectedFolderPath ? `New in ${selectedFolderPath}` : "New"}
            disabled={createMenuOpen}
          >
            <button
              ref={createMenuButtonRef}
              type="button"
              onClick={() => setCreateMenuOpen((prev) => !prev)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setCreateMenuOpen(true);
                  window.requestAnimationFrame(() => {
                    createMenuItemRefs.current[0]?.focus();
                  });
                }
              }}
              aria-expanded={createMenuOpen}
              aria-haspopup="menu"
              aria-label="New"
              className={
                createMenuOpen
                  ? "flex size-7 shrink-0 items-center justify-center rounded-[6px] bg-surface-sidebar-hover text-text-primary transition-colors duration-150"
                  : "flex size-7 shrink-0 items-center justify-center rounded-[6px] text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
              }
            >
              <PlusSvg size={16} strokeWidth={1.6} />
            </button>
          </Tooltip>

          {createMenuOpen && (
            <div
              role="menu"
              aria-label={selectedFolderPath ? `Create in ${selectedFolderPath}` : "Create"}
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
                  return;
                }
                event.preventDefault();
                const items = createMenuItemRefs.current.filter(
                  (el): el is HTMLButtonElement => el !== null,
                );
                if (items.length === 0) {
                  return;
                }
                const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
                const delta = event.key === "ArrowDown" ? 1 : -1;
                const nextIdx =
                  currentIdx === -1
                    ? delta > 0
                      ? 0
                      : items.length - 1
                    : (currentIdx + delta + items.length) % items.length;
                items[nextIdx]?.focus();
              }}
              className="absolute top-full right-0 z-30 mt-1.5 flex w-44 flex-col gap-0.5 rounded-lg border border-border-control bg-surface-elevated p-1 shadow-xl"
            >
              {selectedFolderPath && (
                <div
                  title={selectedFolderPath}
                  className="truncate px-2 py-1 text-[11px]/4 text-text-muted"
                >
                  In {selectedFolderPath}
                </div>
              )}
              <button
                ref={(el) => {
                  createMenuItemRefs.current[0] = el;
                }}
                type="button"
                role="menuitem"
                onClick={() => {
                  setCreateMenuOpen(false);
                  void handleCreateFileInDir(selectedFolderPath ?? undefined);
                }}
                className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-left text-[13px]/[18px] text-text-primary transition-colors duration-150 hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
              >
                <span className="flex size-4 shrink-0 items-center justify-center text-text-muted">
                  <FilePlusSvg size={15} strokeWidth={1.6} />
                </span>
                <span className="grow">New note</span>
                <kbd className="font-mono text-[11px] text-text-muted">
                  {isMac ? "⌘N" : "Ctrl+N"}
                </kbd>
              </button>

              <button
                ref={(el) => {
                  createMenuItemRefs.current[1] = el;
                }}
                type="button"
                role="menuitem"
                onClick={() => {
                  setCreateMenuOpen(false);
                  void handleCreateBoardInDir(selectedFolderPath ?? undefined);
                }}
                className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-left text-[13px]/[18px] text-text-primary transition-colors duration-150 hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
              >
                <span className="flex size-4 shrink-0 items-center justify-center text-text-muted">
                  <BoardSvg size={15} strokeWidth={1.6} />
                </span>
                <span className="grow">New board</span>
              </button>

              <button
                ref={(el) => {
                  createMenuItemRefs.current[2] = el;
                }}
                type="button"
                role="menuitem"
                onClick={() => {
                  setCreateMenuOpen(false);
                  void handleCreateFolderClick();
                }}
                className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-left text-[13px]/[18px] text-text-primary transition-colors duration-150 hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
              >
                <span className="flex size-4 shrink-0 items-center justify-center text-text-muted">
                  <FolderPlusSvg size={15} strokeWidth={1.6} />
                </span>
                <span className="grow">New folder</span>
              </button>
            </div>
          )}
        </div>
        <Tooltip label="Collapse sidebar">
          <button
            type="button"
            onClick={onToggleSidebar}
            aria-label="Collapse sidebar"
            className="titlebar-no-drag flex size-7 shrink-0 items-center justify-center rounded-[6px] text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
          >
            <SidebarToggleSvg size={16} strokeWidth={1.6} />
          </button>
        </Tooltip>
      </div>

      {/* Borderless workspace switcher at top of sidebar */}
      <div className="shrink-0 pt-1.5 pb-2">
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
      </div>

      {/* File tree */}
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
        className={`flex min-h-0 grow flex-col gap-0.5 overflow-y-auto pt-0.5 pb-2 transition-colors duration-150 ${
          dropTargetDir === "" ? "rounded-[7px] bg-accent/5 ring-1 ring-inset ring-accent/40" : ""
        }`}
      >
        {!workspaceRoot ? (
          <div className="flex grow flex-col items-center justify-center px-4 text-center">
            <p className="text-xs/5 text-text-muted">No folder open.</p>
          </div>
        ) : tree.length === 0 ? (
          <div className="px-2 py-6 text-xs/5 text-text-muted">
            No notes or boards yet. Click{" "}
            <span className="font-medium text-text-secondary">+</span> above to create one.
          </div>
        ) : (
          <>
            {renderNodes(tree, 0)}
            {draggedItem && draggedItem.path.includes("/") && (
              <div
                onDragOver={(event) => handleDragOverTarget(event, "", null)}
                onDrop={(event) => void handleDropOnTarget(event, "")}
                className={`mt-2 flex min-h-9 shrink-0 items-center justify-center rounded-[7px] border border-dashed px-2 text-[11px]/4 transition-colors duration-150 ${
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

      {/* Borderless bottom Settings button */}
      <div className="shrink-0 pt-2">
        <button
          type="button"
          onClick={onOpenSettings}
          aria-haspopup="dialog"
          title={`Settings (${isMac ? "⌘," : "Ctrl+,"})`}
          className="group flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-left text-[13px]/[18px] text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
        >
          <span className="flex size-4 shrink-0 items-center justify-center text-text-muted transition-colors duration-150 group-hover:text-text-primary">
            <SettingsGearSvg size={15} strokeWidth={1.6} />
          </span>
          <span>Settings</span>
        </button>
      </div>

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
