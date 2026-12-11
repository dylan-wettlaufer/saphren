import { Fragment } from "react";
import Clock01Icon from "@hugeicons/core-free-icons/Clock01Icon";
import Folder02Icon from "@hugeicons/core-free-icons/Folder02Icon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { OpenFileBuffer, ProposalKind } from "@shared/ipc";
import type { SidebarResizeState } from "../hooks/useSidebarWidth";
import type { SidebarMode } from "../types";
import { formatWorkspaceRoot, isMacPlatform } from "../utils/file-tree";

interface TitlebarProps {
  workspaceRoot: string | null;
  workspaceName?: string | null;
  openFile: OpenFileBuffer | null;
  previewPath?: string | null;
  historyPreviewPath?: string | null;
  previewProposalKind?: ProposalKind | null;
  saveError: string | null;
  pendingCount: number;
  batchAcceptableCount?: number;
  conflictCount: number;
  proposalBusy: boolean;
  sidebarOpen: boolean;
  sidebarMode: SidebarMode;
  sidebarResize: SidebarResizeState;
  onSidebarModeChange: (mode: SidebarMode) => void;
  onToggleSidebar: () => void;
  onJumpToNextPending: () => void;
  onAcceptAll: () => void;
}

export function Titlebar({
  workspaceRoot,
  workspaceName: explicitWorkspaceName,
  openFile,
  previewPath = null,
  historyPreviewPath = null,
  previewProposalKind = null,
  saveError,
  pendingCount,
  batchAcceptableCount = pendingCount,
  conflictCount,
  proposalBusy,
  sidebarOpen,
  sidebarMode,
  sidebarResize,
  onSidebarModeChange,
  onToggleSidebar,
  onJumpToNextPending,
  onAcceptAll,
}: TitlebarProps) {
  const isMac = isMacPlatform();
  const workspaceName =
    explicitWorkspaceName ?? (workspaceRoot ? formatWorkspaceRoot(workspaceRoot).name : null);
  const displayPath = historyPreviewPath ?? previewPath ?? openFile?.path ?? null;
  const pathSegments = displayPath ? displayPath.split("/").filter(Boolean) : [];

  const hasWorkspace = workspaceRoot !== null;

  return (
    <header className="titlebar-drag flex h-10 shrink-0 items-center border-b border-border bg-surface select-none">
      {/* Left titlebar zone aligned with resizable sidebar when a workspace is open */}
      {hasWorkspace ? (
        <div
          className={
            sidebarOpen
              ? `relative flex h-full w-(--sidebar-width) shrink-0 items-center justify-between gap-1 border-r border-border bg-surface-sidebar pr-2.5 ${
                  isMac ? "pl-[92px]" : "pl-2.5"
                } max-sm:w-auto`
              : `flex h-full shrink-0 items-center bg-surface pr-2 ${isMac ? "pl-20" : "pl-3"}`
          }
        >
          {sidebarOpen && (
            <div
              role="tablist"
              aria-label="Sidebar view"
              className="titlebar-no-drag flex items-center gap-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={sidebarMode === "files"}
                onClick={() => onSidebarModeChange("files")}
                title="Files"
                aria-label="Files"
                className={
                  sidebarMode === "files"
                    ? "flex size-[26px] items-center justify-center rounded-[5px] bg-surface-selected text-text-primary transition-colors duration-150"
                    : "flex size-[26px] items-center justify-center rounded-[5px] text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
                }
              >
                <HugeiconsIcon icon={Folder02Icon} size={16} strokeWidth={1.6} />
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarMode === "search"}
                onClick={() => onSidebarModeChange("search")}
                title={`Search in files (${isMac ? "⌘⇧F" : "Ctrl+Shift+F"})`}
                aria-label="Search in files"
                className={
                  sidebarMode === "search"
                    ? "flex size-[26px] items-center justify-center rounded-[5px] bg-surface-selected text-text-primary transition-colors duration-150"
                    : "flex size-[26px] items-center justify-center rounded-[5px] text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
                }
              >
                <HugeiconsIcon icon={Search01Icon} size={15} strokeWidth={1.6} />
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarMode === "history"}
                onClick={() => onSidebarModeChange("history")}
                title={`Proposal history (${isMac ? "⌘⇧H" : "Ctrl+Shift+H"})`}
                aria-label="Proposal history"
                className={
                  sidebarMode === "history"
                    ? "flex size-[26px] items-center justify-center rounded-[5px] bg-surface-selected text-text-primary transition-colors duration-150"
                    : "flex size-[26px] items-center justify-center rounded-[5px] text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
                }
              >
                <HugeiconsIcon icon={Clock01Icon} size={15} strokeWidth={1.6} />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onToggleSidebar}
            title={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            className="titlebar-no-drag flex size-6 shrink-0 items-center justify-center rounded-sm text-text-secondary transition-colors duration-150 hover:bg-surface-selected hover:text-text-primary"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <rect
                x="2"
                y="3"
                width="12"
                height="10"
                rx="1.5"
                stroke="currentColor"
                strokeWidth="1.3"
              />
              <path d="M6 3v10" stroke="currentColor" strokeWidth="1.3" />
            </svg>
          </button>

          {sidebarOpen && (
            <div
              aria-hidden="true"
              onPointerDown={sidebarResize.onResizePointerDown}
              onDoubleClick={sidebarResize.onResizeDoubleClick}
              onPointerEnter={() => sidebarResize.onHandleHoverChange(true)}
              onPointerLeave={() => sidebarResize.onHandleHoverChange(false)}
              className="titlebar-no-drag absolute top-0 -right-1 -bottom-px z-10 w-2 cursor-col-resize max-sm:hidden"
            >
              <span
                className={
                  sidebarResize.isResizing
                    ? "pointer-events-none absolute inset-y-0 right-[3px] w-[2px] bg-accent/80"
                    : sidebarResize.isHandleHovered
                      ? "pointer-events-none absolute inset-y-0 right-[3px] w-[2px] bg-border-control-hover transition-colors duration-150"
                      : "pointer-events-none absolute inset-y-0 right-[3px] w-[2px] bg-transparent transition-colors duration-150"
                }
              />
            </div>
          )}
        </div>
      ) : (
        <div className={isMac ? "h-full w-20 shrink-0" : "h-full w-3 shrink-0"} />
      )}

      {/* Center breadcrumb (shown when a file is open or a creation proposal is being reviewed) */}
      <div className="flex min-w-0 grow items-center gap-1.5 overflow-hidden px-4 text-[13px]/4 sm:px-5">
        {workspaceName && displayPath && (
          <>
            <span className="hidden shrink-0 text-text-muted sm:inline">{workspaceName}</span>
            {pathSegments.map((segment, index) => {
              const isLast = index === pathSegments.length - 1;
              return (
                <Fragment key={`${segment}-${index}`}>
                  <span
                    className={
                      index === 0
                        ? "hidden shrink-0 text-text-faint sm:inline"
                        : "shrink-0 text-text-faint"
                    }
                  >
                    /
                  </span>
                  <span
                    className={
                      isLast
                        ? "truncate font-medium text-text-primary"
                        : "shrink-0 text-text-muted"
                    }
                  >
                    {segment}
                  </span>
                </Fragment>
              );
            })}
            {historyPreviewPath ? (
              <span className="ml-1 shrink-0 rounded bg-surface-selected px-1.5 py-0.5 text-[10px]/3 font-medium text-text-secondary">
                History
              </span>
            ) : previewPath ? (
              <span
                className={
                  previewProposalKind === "delete"
                    ? "ml-1 shrink-0 rounded bg-danger-bg px-1.5 py-0.5 text-[10px]/3 font-medium text-danger-text"
                    : previewProposalKind === "move"
                      ? "ml-1 shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px]/3 font-medium text-accent"
                      : "ml-1 shrink-0 rounded bg-diff-add-bg px-1.5 py-0.5 text-[10px]/3 font-medium text-diff-add"
                }
              >
                {previewProposalKind === "delete"
                  ? "Delete"
                  : previewProposalKind === "move"
                    ? "Move"
                    : "New"}
              </span>
            ) : openFile?.hasExternalConflict ? (
              <span
                title="External conflict"
                className="ml-1 size-1.5 shrink-0 rounded-full bg-conflict"
              />
            ) : saveError ? (
              <span
                title={saveError}
                className="ml-1 size-1.5 shrink-0 rounded-full bg-danger"
              />
            ) : null}
          </>
        )}
      </div>

      {/* Right pending controls */}
      {pendingCount > 0 && (
        <div className="titlebar-no-drag flex shrink-0 items-center gap-2 px-3 sm:gap-2.5 sm:px-4">
          <button
            type="button"
            onClick={onJumpToNextPending}
            title="Jump to next pending proposal"
            className="flex h-6 items-center gap-1.5 rounded-[5px] border border-border-control px-2 text-xs/4 text-text-secondary transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover hover:text-text-primary"
          >
            <span className="size-1.5 shrink-0 rounded-full bg-accent" />
            <span>{pendingCount} pending</span>
            {conflictCount > 0 && (
              <span
                title={`${conflictCount} conflicted`}
                className="size-1.5 shrink-0 rounded-full bg-conflict"
              />
            )}
          </button>
          {batchAcceptableCount > 0 && (
            <button
              type="button"
              onClick={onAcceptAll}
              disabled={proposalBusy}
              title={
                batchAcceptableCount < pendingCount
                  ? "Accept all non-destructive proposals (deletes require individual review)"
                  : "Accept all non-conflicting proposals"
              }
              className="flex h-6 items-center rounded-[5px] border border-border-control px-2.5 text-xs/4 font-medium text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              Accept all
            </button>
          )}
        </div>
      )}
    </header>
  );
}
