import { useEffect, useMemo, useState } from "react";
import type { PendingChange } from "@shared/ipc";
import type { FileTreeNode, StaleProposalConflict } from "../types";
import {
  buildFileTree,
  formatWorkspaceRoot,
  getAncestorFolderPaths,
} from "../utils/file-tree";

interface SidebarProps {
  workspaceRoot: string | null;
  files: readonly string[];
  activePath: string | null;
  proposalsByPath: ReadonlyMap<string, PendingChange>;
  staleConflicts: ReadonlyMap<string, StaleProposalConflict>;
  onSelectFile: (relPath: string) => void;
  onOpenFolder: () => void;
}

function collectAllFolderPaths(nodes: readonly FileTreeNode[], out: Set<string>): void {
  for (const node of nodes) {
    if (node.kind === "folder") {
      out.add(node.path);
      collectAllFolderPaths(node.children, out);
    }
  }
}

export function Sidebar({
  workspaceRoot,
  files,
  activePath,
  proposalsByPath,
  staleConflicts,
  onSelectFile,
  onOpenFolder,
}: SidebarProps) {
  const tree = useMemo(() => buildFileTree(files), [files]);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());

  // Expand all folders when switching workspaces.
  useEffect(() => {
    const next = new Set<string>();
    collectAllFolderPaths(tree, next);
    setExpandedFolders(next);
  }, [workspaceRoot]);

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

  const toggleFolder = (folderPath: string) => {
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

  const renderNodes = (nodes: readonly FileTreeNode[], depth: number) =>
    nodes.map((node) => {
      if (node.kind === "folder") {
        const isExpanded = expandedFolders.has(node.path);
        const hasHiddenPending = !isExpanded && foldersWithPending.has(node.path);
        const paddingLeft = 8 + depth * 12;

        return (
          <div key={node.path} className="flex flex-col gap-px">
            <button
              type="button"
              onClick={() => toggleFolder(node.path)}
              style={{ paddingLeft }}
              className="flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] pr-2 text-left text-[13px]/4 text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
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
          onClick={() => onSelectFile(node.path)}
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

  const workspaceMeta = workspaceRoot ? formatWorkspaceRoot(workspaceRoot) : null;

  return (
    <aside className="flex w-62 shrink-0 flex-col border-r border-border bg-surface-sidebar select-none max-sm:absolute max-sm:inset-y-10 max-sm:left-0 max-sm:z-20 max-sm:shadow-xl">
      <div className="flex min-h-0 grow flex-col gap-px overflow-y-auto px-2 pt-2.5 pb-2">
        {!workspaceRoot ? (
          <div className="flex grow flex-col items-center justify-center px-4 text-center">
            <p className="text-xs/5 text-text-muted">No folder open.</p>
          </div>
        ) : tree.length === 0 ? (
          <div className="px-3 py-6 text-xs/5 text-text-muted">
            No <code className="font-mono text-text-secondary">.md</code> files found in this
            folder.
          </div>
        ) : (
          renderNodes(tree, 0)
        )}
      </div>

      <button
        type="button"
        onClick={onOpenFolder}
        title={workspaceRoot ? `Switch workspace (${workspaceRoot})` : "Open workspace folder"}
        className="flex items-center gap-2.5 border-t border-border-subtle px-4 py-3 text-left transition-colors duration-150 hover:bg-surface-sidebar-hover"
      >
        <div className="flex size-6 shrink-0 items-center justify-center rounded-[5px] border border-border-control text-[11px]/3 font-medium text-text-primary">
          {workspaceMeta ? workspaceMeta.name.charAt(0).toUpperCase() : "S"}
        </div>
        <div className="flex min-w-0 grow flex-col gap-px">
          <span className="truncate text-[13px]/4 font-medium text-text-primary">
            {workspaceMeta ? workspaceMeta.name : "Open workspace"}
          </span>
          <span className="truncate font-mono text-[11px]/3.5 text-text-muted">
            {workspaceMeta ? workspaceMeta.displayPath : "Choose local folder"}
          </span>
        </div>
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="shrink-0 text-text-muted"
          aria-hidden="true"
        >
          <path d="M5 6l3-3 3 3M5 10l3 3 3-3" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
    </aside>
  );
}
