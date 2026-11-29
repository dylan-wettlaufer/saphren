import { useEffect, useMemo, useState } from "react";
import { buildFileTree, getWorkspaceName, type FileTreeNode } from "@renderer/lib/file-tree";

interface SidebarProps {
  readonly workspaceRoot: string;
  readonly files: readonly string[];
  readonly activeFilePath: string | null;
  readonly onSelectFile: (relPath: string) => void;
  readonly onOpenFolder: () => void;
}

interface TreeNodesProps {
  readonly nodes: readonly FileTreeNode[];
  readonly depth: number;
  readonly expandedFolders: ReadonlySet<string>;
  readonly activeFilePath: string | null;
  readonly onToggleFolder: (folderPath: string) => void;
  readonly onSelectFile: (relPath: string) => void;
}

function TreeNodes({
  nodes,
  depth,
  expandedFolders,
  activeFilePath,
  onToggleFolder,
  onSelectFile,
}: TreeNodesProps) {
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === "folder") {
          const isExpanded = expandedFolders.has(node.path);
          return (
            <div key={node.path} className="flex flex-col gap-[1px]">
              <button
                type="button"
                onClick={() => onToggleFolder(node.path)}
                style={{ paddingLeft: `${8 + depth * 12}px` }}
                className="flex h-7 w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-[5px] pr-2 text-left text-[13px] leading-4 text-text-secondary transition-colors hover:bg-row-hover hover:text-text-primary focus:outline-none"
                aria-expanded={isExpanded}
              >
                <span className="flex w-3 shrink-0 items-center justify-center">
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    className="text-text-muted"
                    aria-hidden="true"
                  >
                    {isExpanded ? <path d="M4 6l4 4 4-4" /> : <path d="M6 4l4 4-4 4" />}
                  </svg>
                </span>
                <span className="min-w-0 flex-1 truncate">{node.name}</span>
                <span className="w-4 shrink-0" aria-hidden="true" />
              </button>

              {isExpanded && node.children.length > 0 && (
                <TreeNodes
                  nodes={node.children}
                  depth={depth + 1}
                  expandedFolders={expandedFolders}
                  activeFilePath={activeFilePath}
                  onToggleFolder={onToggleFolder}
                  onSelectFile={onSelectFile}
                />
              )}
            </div>
          );
        }

        const isActive = activeFilePath === node.path;
        return (
          <button
            key={node.path}
            type="button"
            onClick={() => onSelectFile(node.path)}
            style={{ paddingLeft: `${26 + depth * 12}px` }}
            title={node.path}
            className={`flex h-7 w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-[5px] pr-2 text-left text-[13px] leading-4 transition-colors focus:outline-none ${
              isActive
                ? "bg-row-active font-medium text-text-primary"
                : "text-text-secondary hover:bg-row-hover hover:text-text-primary"
            }`}
          >
            <span className="min-w-0 flex-1 truncate">{node.name}</span>
            {/* Reserved 16px trailing slot for blue proposal dots (PR 7b). */}
            <span className="flex w-4 shrink-0 items-center justify-center" aria-hidden="true" />
          </button>
        );
      })}
    </>
  );
}

export function Sidebar({
  workspaceRoot,
  files,
  activeFilePath,
  onSelectFile,
  onOpenFolder,
}: SidebarProps) {
  const [expandedFolders, setExpandedFolders] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    setExpandedFolders(new Set());
  }, [workspaceRoot]);

  const tree = useMemo(() => buildFileTree(files), [files]);
  const workspaceName = useMemo(() => getWorkspaceName(workspaceRoot), [workspaceRoot]);
  const initial = workspaceName.slice(0, 1).toUpperCase() || "S";

  const handleToggleFolder = (folderPath: string) => {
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

  return (
    <aside className="flex w-[248px] shrink-0 select-none flex-col border-r border-border-subtle bg-sidebar">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-border-subtle pl-4 pr-3">
        <span className="text-[12px] font-medium text-text-muted">Files</span>
        <button
          type="button"
          onClick={onOpenFolder}
          title="Open Folder"
          aria-label="Open Folder"
          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-text-secondary transition-colors hover:bg-row-hover hover:text-text-primary focus:outline-none"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            aria-hidden="true"
          >
            <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3H6l1.5 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
          </svg>
        </button>
      </div>

      <nav
        aria-label="Workspace files"
        className="flex flex-1 flex-col gap-[1px] overflow-y-auto px-2 pb-2 pt-[10px]"
      >
        {tree.length === 0 ? (
          <p className="px-2 py-2 text-[12px] text-text-muted">No Markdown files</p>
        ) : (
          <TreeNodes
            nodes={tree}
            depth={0}
            expandedFolders={expandedFolders}
            activeFilePath={activeFilePath}
            onToggleFolder={handleToggleFolder}
            onSelectFile={onSelectFile}
          />
        )}
      </nav>

      <button
        type="button"
        onClick={onOpenFolder}
        title={`Switch workspace (${workspaceRoot})`}
        className="flex shrink-0 cursor-pointer items-center gap-2.5 border-t border-border-sidebar px-4 py-3 text-left transition-colors hover:bg-row-hover focus:outline-none"
      >
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] border border-border-control text-[11px] font-semibold leading-3 text-text-primary">
          {initial}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-[1px]">
          <span className="truncate text-[13px] font-medium leading-4 text-text-primary">
            {workspaceName}
          </span>
          <span className="truncate font-mono text-[11px] leading-[14px] text-text-muted">
            {workspaceRoot}
          </span>
        </span>
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          className="shrink-0 text-text-muted"
          aria-hidden="true"
        >
          <path d="M5 6l3-3 3 3M5 10l3 3 3-3" />
        </svg>
      </button>
    </aside>
  );
}
