import { Fragment, useMemo } from "react";
import type { OpenFileBuffer } from "@shared/ipc";
import type { EditorMode } from "../types";
import { formatWorkspaceRoot, isMacPlatform } from "../utils/file-tree";

interface TitlebarProps {
  workspaceRoot: string | null;
  openFile: OpenFileBuffer | null;
  pendingCount: number;
  conflictCount: number;
  proposalBusy: boolean;
  sidebarOpen: boolean;
  editorMode: EditorMode;
  showModeToggle: boolean;
  onToggleSidebar: () => void;
  onToggleEditorMode: () => void;
  onJumpToNextPending: () => void;
  onAcceptAll: () => void;
}

export function Titlebar({
  workspaceRoot,
  openFile,
  pendingCount,
  conflictCount,
  proposalBusy,
  sidebarOpen,
  editorMode,
  showModeToggle,
  onToggleSidebar,
  onToggleEditorMode,
  onJumpToNextPending,
  onAcceptAll,
}: TitlebarProps) {
  const isMac = useMemo(() => isMacPlatform(), []);
  const workspaceName = workspaceRoot ? formatWorkspaceRoot(workspaceRoot).name : null;
  const pathSegments = openFile ? openFile.path.split("/").filter(Boolean) : [];
  const modeShortcut = isMac ? "⌘E" : "Ctrl+E";
  const nextModeTitle =
    editorMode === "live-preview"
      ? `Switch to source mode (${modeShortcut})`
      : `Switch to live preview (${modeShortcut})`;

  const hasWorkspace = workspaceRoot !== null;

  return (
    <header className="titlebar-drag flex h-10 shrink-0 items-center border-b border-border bg-surface select-none">
      {/* Left titlebar zone aligned with w-62 sidebar when a workspace is open */}
      {hasWorkspace ? (
        <div
          className={
            sidebarOpen
              ? `flex h-full w-62 shrink-0 items-center justify-end border-r border-border bg-surface-sidebar pr-3 ${
                  isMac ? "pl-20" : "pl-3"
                } max-sm:w-auto`
              : `flex h-full shrink-0 items-center bg-surface pr-2 ${isMac ? "pl-20" : "pl-3"}`
          }
        >
          <button
            type="button"
            onClick={onToggleSidebar}
            title={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            className="titlebar-no-drag flex size-6 items-center justify-center rounded-sm text-text-secondary transition-colors duration-150 hover:bg-surface-selected hover:text-text-primary"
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
        </div>
      ) : (
        <div className={isMac ? "h-full w-20 shrink-0" : "h-full w-3 shrink-0"} />
      )}

      {/* Center breadcrumb (shown only when a file is open) */}
      <div className="flex min-w-0 grow items-center gap-1.5 overflow-hidden px-4 text-[13px]/4 sm:px-5">
        {workspaceName && openFile && (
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
            {openFile.isDirty && (
              <span
                title={openFile.hasExternalConflict ? "External conflict" : "Unsaved changes"}
                className={
                  openFile.hasExternalConflict
                    ? "ml-1 size-1.5 shrink-0 rounded-full bg-conflict"
                    : "ml-1 size-1.5 shrink-0 rounded-full bg-text-secondary"
                }
              />
            )}
          </>
        )}
      </div>

      {/* Right controls */}
      {(showModeToggle || pendingCount > 0) && (
        <div className="titlebar-no-drag flex shrink-0 items-center gap-2 px-3 sm:gap-2.5 sm:px-4">
          {showModeToggle && (
            <button
              type="button"
              onClick={onToggleEditorMode}
              title={nextModeTitle}
              aria-label={nextModeTitle}
              aria-pressed={editorMode === "source"}
              className="flex h-6 items-center gap-1.5 rounded-sm px-2 text-xs/4 text-text-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
            >
              {editorMode === "live-preview" ? (
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 16 16"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                  aria-hidden="true"
                >
                  <path
                    d="M2.5 8s2.2-3.5 5.5-3.5S13.5 8 13.5 8s-2.2 3.5-5.5 3.5S2.5 8 2.5 8Z"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinejoin="round"
                  />
                  <circle cx="8" cy="8" r="1.5" stroke="currentColor" strokeWidth="1.3" />
                </svg>
              ) : (
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 16 16"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                  aria-hidden="true"
                >
                  <path
                    d="M5.5 4.5 2.5 8l3 3.5M10.5 4.5l3 3.5-3 3.5M9 3.5l-2 9"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
              <span className="hidden sm:inline">
                {editorMode === "live-preview" ? "Live preview" : "Source"}
              </span>
            </button>
          )}

          {pendingCount > 0 && (
            <>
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
              <button
                type="button"
                onClick={onAcceptAll}
                disabled={proposalBusy}
                title="Accept all non-conflicting proposals"
                className="flex h-6 items-center rounded-[5px] border border-border-control px-2.5 text-xs/4 font-medium text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
              >
                Accept all
              </button>
            </>
          )}
        </div>
      )}
    </header>
  );
}
