import { useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceListItem } from "@shared/ipc";
import { formatWorkspaceRoot, isMacPlatform } from "../utils/file-tree";

interface WorkspaceSwitcherProps {
  workspaceRoot: string | null;
  activeWorkspaceId: string | null;
  activeWorkspaceName: string | null;
  workspaces: readonly WorkspaceListItem[];
  onRefreshWorkspaces: () => void;
  onSwitchWorkspace: (id: string) => void;
  onNewWorkspace: () => void;
  onOpenFolder: () => void;
  onRevealWorkspace: (id: string) => void;
  onRemoveWorkspace: (id: string) => void;
}

export function WorkspaceSwitcher({
  workspaceRoot,
  activeWorkspaceId,
  activeWorkspaceName,
  workspaces,
  onRefreshWorkspaces,
  onSwitchWorkspace,
  onNewWorkspace,
  onOpenFolder,
  onRevealWorkspace,
  onRemoveWorkspace,
}: WorkspaceSwitcherProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isMac = useMemo(() => isMacPlatform(), []);
  const openFolderShortcut = isMac ? "⌘O" : "Ctrl+O";
  const revealLabel = isMac ? "Reveal in Finder" : "Reveal in file manager";

  const workspaceMeta = workspaceRoot ? formatWorkspaceRoot(workspaceRoot) : null;
  const displayName = activeWorkspaceName ?? workspaceMeta?.name ?? "Open workspace";

  const { managedWorkspaces, localFolders } = useMemo(() => {
    const sortByName = (a: WorkspaceListItem, b: WorkspaceListItem) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
      a.path.localeCompare(b.path);

    const managed = workspaces.filter((w) => w.kind === "managed").sort(sortByName);
    const folders = workspaces.filter((w) => w.kind === "folder").sort(sortByName);
    return { managedWorkspaces: managed, localFolders: folders };
  }, [workspaces]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const handleToggle = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        onRefreshWorkspaces();
      }
      return next;
    });
  };

  const renderRows = (items: readonly WorkspaceListItem[]) =>
    items.map((item) => {
      const isActive = item.id === activeWorkspaceId;
      const isMissing = !item.exists;

      return (
        <div
          key={item.id}
          className="group flex h-6.5 items-center gap-1 rounded-[5px] pr-1 transition-colors duration-150 hover:bg-surface-sidebar-hover"
        >
          <button
            type="button"
            disabled={isMissing}
            onClick={() => {
              setOpen(false);
              if (!isActive) {
                onSwitchWorkspace(item.id);
              }
            }}
            title={isMissing ? `Missing on disk (${item.path})` : item.path}
            className={
              isMissing
                ? "flex h-full min-w-0 grow cursor-not-allowed items-center gap-2 px-2 text-left opacity-60"
                : "flex h-full min-w-0 grow items-center gap-2 px-2 text-left"
            }
          >
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              {isActive ? (
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 16 16"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                  className="text-text-primary"
                  aria-hidden="true"
                >
                  <path
                    d="M3.5 8.5L6.5 11.5L12.5 4.5"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : isMissing ? (
                <span title="Folder missing" className="size-1.5 rounded-full bg-conflict" />
              ) : null}
            </span>
            <span
              className={
                isActive
                  ? "min-w-0 grow truncate text-[13px]/4 font-medium text-text-primary"
                  : "min-w-0 grow truncate text-[13px]/4 text-text-body"
              }
            >
              {item.name}
            </span>
            {isMissing && (
              <span className="shrink-0 text-[11px]/4 text-conflict-title">Missing</span>
            )}
          </button>

          <div
            className={
              isMissing
                ? "flex shrink-0 items-center gap-0.5"
                : "flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100"
            }
          >
            {!isMissing && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onRevealWorkspace(item.id);
                }}
                title={revealLabel}
                aria-label={`${revealLabel}: ${item.name}`}
                className="flex size-5 items-center justify-center rounded-[4px] text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 16 16"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                  aria-hidden="true"
                >
                  <path
                    d="M6.5 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5M9.5 2.5h4v4M13.25 2.75 7.5 8.5"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                if (isActive) {
                  setOpen(false);
                }
                onRemoveWorkspace(item.id);
              }}
              title="Remove from Saphren (keeps files on disk)"
              aria-label={`Remove ${item.name} from Saphren`}
              className="flex size-5 items-center justify-center rounded-[4px] text-text-muted transition-colors duration-150 hover:bg-danger-bg hover:text-danger"
            >
              <svg
                width="11"
                height="11"
                viewBox="0 0 16 16"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden="true"
              >
                <path
                  d="M4.5 4.5l7 7M11.5 4.5l-7 7"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
        </div>
      );
    });

  return (
    <div ref={containerRef} className="relative border-t border-border-subtle px-1.5 py-1">
      {open && (
        <div
          role="menu"
          aria-label="Workspaces"
          className="absolute right-1.5 bottom-full left-1.5 z-30 mb-1 flex max-h-[65vh] flex-col overflow-hidden rounded-lg border border-border-control bg-surface-elevated p-1 shadow-2xl"
        >
          <div className="flex min-h-0 flex-col gap-px overflow-y-auto">
            {managedWorkspaces.length === 0 && localFolders.length === 0 ? (
              <div className="px-2 py-1 text-xs/4 text-text-muted">No workspaces yet.</div>
            ) : (
              <>
                {renderRows(managedWorkspaces)}
                {managedWorkspaces.length > 0 && localFolders.length > 0 && (
                  <div className="mx-1.5 my-1 border-t border-border-subtle" />
                )}
                {renderRows(localFolders)}
              </>
            )}
          </div>

          <div className="mx-1.5 my-1 border-t border-border-subtle" />

          <div className="flex flex-col gap-px">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onNewWorkspace();
              }}
              className="flex h-6.5 items-center gap-2 rounded-[5px] px-2 text-left text-[13px]/4 text-text-body transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
            >
              <span className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="grow">New workspace…</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenFolder();
              }}
              className="flex h-6.5 items-center gap-2 rounded-[5px] px-2 text-left text-[13px]/4 text-text-body transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
            >
              <span className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="grow">Open folder…</span>
              <kbd className="font-mono text-[11px] text-text-muted">{openFolderShortcut}</kbd>
            </button>
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={open}
        aria-haspopup="menu"
        title={workspaceRoot ?? "Open or create workspace"}
        className="flex h-6.5 w-full items-center gap-1.5 rounded-[5px] px-2 text-left transition-colors duration-150 hover:bg-surface-sidebar-hover"
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="shrink-0 text-text-muted"
          aria-hidden="true"
        >
          <path
            d="M5 6l3-3 3 3M5 10l3 3 3-3"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="min-w-0 grow truncate text-[13px]/4 font-medium text-text-primary">
          {displayName}
        </span>
      </button>
    </div>
  );
}
