import { useEffect, useMemo, useRef, useState } from "react";
import FolderPlusIcon from "@hugeicons/core-free-icons/FolderPlusIcon";
import PencilEdit02Icon from "@hugeicons/core-free-icons/PencilEdit02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { PendingChange, WorkspaceListItem } from "@shared/ipc";
import type { SidebarResizeState } from "../hooks/useSidebarWidth";
import type { RenameFolderOutcome } from "../hooks/useWorkspace";
import type { FileTreeNode, StaleProposalConflict } from "../types";
import { buildFileTree, getAncestorFolderPaths, isMacPlatform } from "../utils/file-tree";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

interface SidebarProps {
  workspaceRoot: string | null;
  activeWorkspaceId: string | null;
  activeWorkspaceName: string | null;
  workspaces: readonly WorkspaceListItem[];
  files: readonly string[];
  folders: readonly string[];
  activePath: string | null;
  selectedFolderPath: string | null;
  proposalsByPath: ReadonlyMap<string, PendingChange>;
  staleConflicts: ReadonlyMap<string, StaleProposalConflict>;
  sidebarResize: SidebarResizeState;
  onSelectFile: (relPath: string) => void;
  onSelectFolder: (folderPath: string | null) => void;
  onCreateFile: (parentDir?: string) => Promise<string | null>;
  onCreateFolder: (parentDir?: string) => Promise<string | null>;
  onRenameFolder: (oldPath: string, newName: string) => Promise<RenameFolderOutcome>;
  onRefreshWorkspaces: () => void;
  onSwitchWorkspace: (id: string) => void;
  onNewWorkspace: () => void;
  onOpenFolder: () => void;
  onRevealWorkspace: (id: string) => void;
  onRemoveWorkspace: (id: string) => void;
}

function collectAllFolderPaths(nodes: readonly FileTreeNode[], out: Set<string>): void {
  for (const node of nodes) {
    if (node.kind === "folder") {
      out.add(node.path);
      collectAllFolderPaths(node.children, out);
    }
  }
}

function getBaseName(relPath: string): string {
  const slashIndex = relPath.lastIndexOf("/");
  return slashIndex === -1 ? relPath : relPath.slice(slashIndex + 1);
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
  activePath,
  selectedFolderPath,
  proposalsByPath,
  staleConflicts,
  sidebarResize,
  onSelectFile,
  onSelectFolder,
  onCreateFile,
  onCreateFolder,
  onRenameFolder,
  onRefreshWorkspaces,
  onSwitchWorkspace,
  onNewWorkspace,
  onOpenFolder,
  onRevealWorkspace,
  onRemoveWorkspace,
}: SidebarProps) {
  const isMac = useMemo(() => isMacPlatform(), []);
  const tree = useMemo(() => buildFileTree(files, folders), [files, folders]);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [renamingFolderPath, setRenamingFolderPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameSubmitting, setRenameSubmitting] = useState(false);

  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const committingRenameRef = useRef(false);
  const skipNextBlurRef = useRef(false);

  // Expand all folders and clear transient rename state when switching workspaces.
  useEffect(() => {
    const next = new Set<string>();
    collectAllFolderPaths(tree, next);
    setExpandedFolders(next);
    setRenamingFolderPath(null);
    setRenameDraft("");
    setRenameError(null);
  }, [workspaceRoot]);

  // Clear selected or renaming folder if it disappears from the tree.
  useEffect(() => {
    const folderSet = new Set(folders);
    if (selectedFolderPath && !folderSet.has(selectedFolderPath)) {
      onSelectFolder(null);
    }
    if (renamingFolderPath && !folderSet.has(renamingFolderPath)) {
      setRenamingFolderPath(null);
      setRenameError(null);
    }
  }, [folders, selectedFolderPath, renamingFolderPath, onSelectFolder]);

  // Auto-expand ancestor folders when a file is selected or receives a proposal.
  useEffect(() => {
    const ancestorsToOpen = new Set<string>();
    if (activePath) {
      for (const ancestor of getAncestorFolderPaths(activePath)) {
        ancestorsToOpen.add(ancestor);
      }
    }
    for (const proposalPath of proposalsByPath.keys()) {
      for (const ancestor of getAncestorFolderPaths(proposalPath)) {
        ancestorsToOpen.add(ancestor);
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
  }, [activePath, proposalsByPath]);

  // Focus and select text whenever a folder enters inline rename mode.
  useEffect(() => {
    if (!renamingFolderPath) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [renamingFolderPath]);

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

  const toggleFolder = (folderPath: string) => {
    onSelectFolder(folderPath);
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

  const startFolderRename = (folderPath: string, currentName: string) => {
    setRenamingFolderPath(folderPath);
    setRenameDraft(currentName);
    setRenameError(null);
  };

  const cancelFolderRename = () => {
    setRenamingFolderPath(null);
    setRenameDraft("");
    setRenameError(null);
  };

  const commitFolderRename = async (options: { revertIfBlank: boolean }) => {
    if (committingRenameRef.current || !renamingFolderPath) {
      return;
    }

    const oldPath = renamingFolderPath;
    const currentName = getBaseName(oldPath);
    const trimmed = renameDraft.trim();

    if (trimmed.length === 0) {
      if (options.revertIfBlank) {
        cancelFolderRename();
      } else {
        setRenameError("Folder name cannot be empty.");
      }
      return;
    }

    if (trimmed === currentName) {
      cancelFolderRename();
      return;
    }

    committingRenameRef.current = true;
    setRenameSubmitting(true);
    try {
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
        cancelFolderRename();
      } else {
        setRenameError(outcome.error ?? "Could not rename folder.");
      }
    } finally {
      committingRenameRef.current = false;
      setRenameSubmitting(false);
    }
  };

  const handleCreateFileClick = async () => {
    const parentDir = selectedFolderPath ?? undefined;
    const createdPath = await onCreateFile(parentDir);
    if (createdPath) {
      expandAncestors(createdPath);
      onSelectFolder(null);
    }
  };

  const handleCreateFolderClick = async () => {
    const parentDir = selectedFolderPath ?? undefined;
    const createdPath = await onCreateFolder(parentDir);
    if (createdPath) {
      expandAncestors(createdPath);
      onSelectFolder(createdPath);
      startFolderRename(createdPath, getBaseName(createdPath));
    }
  };

  const renderNodes = (nodes: readonly FileTreeNode[], depth: number) =>
    nodes.map((node) => {
      if (node.kind === "folder") {
        const isExpanded = expandedFolders.has(node.path);
        const isSelected = selectedFolderPath === node.path;
        const isRenaming = renamingFolderPath === node.path;
        const hasHiddenPending = !isExpanded && foldersWithPending.has(node.path);
        const paddingLeft = 8 + depth * 12;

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
                        void commitFolderRename({ revertIfBlank: false }).finally(() => {
                          skipNextBlurRef.current = false;
                        });
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        skipNextBlurRef.current = true;
                        cancelFolderRename();
                      }
                    }}
                    onBlur={() => {
                      if (skipNextBlurRef.current) {
                        skipNextBlurRef.current = false;
                        return;
                      }
                      void commitFolderRename({ revertIfBlank: true });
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
                onClick={() => toggleFolder(node.path)}
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  startFolderRename(node.path, node.name);
                }}
                style={{ paddingLeft }}
                className={
                  isSelected
                    ? "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] bg-surface-selected pr-2 text-left text-[13px]/4 font-medium text-text-primary"
                    : "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] pr-2 text-left text-[13px]/4 text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
                }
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
                <span className="min-w-0 grow truncate">{node.name}</span>
                <span className="flex w-4 shrink-0 justify-center">
                  {hasHiddenPending && (
                    <span
                      title="Contains pending proposals"
                      className="size-1.5 rounded-full bg-accent/70"
                    />
                  )}
                </span>
              </button>
            )}
            {isExpanded && renderNodes(node.children, depth + 1)}
          </div>
        );
      }

      const isSelected = activePath === node.path;
      const hasPending = proposalsByPath.has(node.path);
      const hasConflict = conflictedPaths.has(node.path);
      const paddingLeft = 26 + depth * 12;

      return (
        <button
          key={node.path}
          type="button"
          onClick={() => {
            onSelectFolder(null);
            onSelectFile(node.path);
          }}
          style={{ paddingLeft }}
          className={
            isSelected
              ? "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] bg-surface-selected pr-2 text-left text-[13px]/4 font-medium text-text-primary"
              : "flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] pr-2 text-left text-[13px]/4 text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
          }
        >
          <span className="min-w-0 grow truncate">{node.name}</span>
          <span className="flex shrink-0 items-center justify-end gap-1">
            {hasConflict && (
              <span
                title="Proposal conflict"
                className="size-1.5 shrink-0 rounded-full bg-conflict"
              />
            )}
            {hasPending && (
              <span
                title={hasConflict ? "Pending proposal (conflict)" : "Pending proposal"}
                className="size-1.5 shrink-0 rounded-full bg-accent"
              />
            )}
          </span>
        </button>
      );
    });

  return (
    <aside className="relative flex w-(--sidebar-width) shrink-0 flex-col border-r border-border bg-surface-sidebar select-none max-sm:absolute max-sm:inset-y-10 max-sm:left-0 max-sm:z-20 max-sm:max-w-[calc(100vw-2rem)] max-sm:shadow-xl">
      {workspaceRoot && (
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

      <div
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            onSelectFolder(null);
          }
        }}
        className="flex min-h-0 grow flex-col gap-px overflow-y-auto px-2 pt-1 pb-2"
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
          renderNodes(tree, 0)
        )}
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
