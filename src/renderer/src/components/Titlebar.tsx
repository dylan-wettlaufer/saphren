import { Fragment, useEffect, useRef, useState } from "react";
import { stripWorkspaceFileExtension, type OpenFileBuffer } from "@shared/ipc";
import type { EditorMode } from "../types";
import { formatWorkspaceRoot, isMacPlatform } from "../utils/file-tree";
import { BoardSvg, HistoryClockSvg, MoreHorizontalSvg, SearchSvg, SidebarToggleSvg } from "./Icons";
import { Tooltip } from "./Tooltip";

interface TitlebarProps {
  workspaceRoot: string | null;
  workspaceName?: string | null;
  openFile: OpenFileBuffer | null;
  saveError: string | null;
  sidebarOpen: boolean;
  editorMode: EditorMode;
  onToggleSidebar: () => void;
  onOpenSearch: () => void;
  onOpenHistory: () => void;
  onToggleEditorMode: () => void;
}

export function Titlebar({
  workspaceRoot,
  workspaceName: explicitWorkspaceName,
  openFile,
  saveError,
  sidebarOpen,
  editorMode,
  onToggleSidebar,
  onOpenSearch,
  onOpenHistory,
  onToggleEditorMode,
}: TitlebarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  const isMac = isMacPlatform();
  const workspaceName =
    explicitWorkspaceName ?? (workspaceRoot ? formatWorkspaceRoot(workspaceRoot).name : null);
  const displayPath = openFile?.path ?? null;
  const isBoard = openFile?.kind === "board";
  const pathSegments = displayPath ? displayPath.split("/").filter(Boolean) : [];
  const hasWorkspace = workspaceRoot !== null;
  const needsMacTrafficLightPadding = isMac && (!hasWorkspace || !sidebarOpen);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  return (
    <header
      className={`titlebar-drag flex h-[44px] shrink-0 items-center justify-between gap-3 bg-surface pr-[18px] select-none ${
        needsMacTrafficLightPadding ? "pl-[80px]" : "pl-[18px]"
      }`}
    >
      {/* Left: optional sidebar reopen button + borderless breadcrumbs */}
      <div className="titlebar-no-drag flex min-w-0 items-center gap-2 overflow-hidden">
        {hasWorkspace && !sidebarOpen && (
          <Tooltip label="Expand sidebar">
            <button
              type="button"
              onClick={onToggleSidebar}
              aria-label="Expand sidebar"
              className="flex size-7 shrink-0 items-center justify-center rounded-[6px] text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
            >
              <SidebarToggleSvg size={16} strokeWidth={1.6} />
            </button>
          </Tooltip>
        )}

        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden text-[13px]/[18px]">
          {workspaceName && displayPath && (
            <>
              <span className="hidden shrink-0 text-text-muted sm:inline">{workspaceName}</span>
              {pathSegments.map((segment, index) => {
                const isLast = index === pathSegments.length - 1;
                const label = isLast ? stripWorkspaceFileExtension(segment) : segment;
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
                    {isLast && isBoard ? (
                      <span className="flex min-w-0 items-center gap-1.5 font-medium text-text-primary">
                        <BoardSvg
                          size={14}
                          strokeWidth={1.6}
                          className="shrink-0 text-text-muted"
                        />
                        <span className="truncate">{label}</span>
                      </span>
                    ) : (
                      <span
                        className={
                          isLast
                            ? "truncate font-medium text-text-primary"
                            : "shrink-0 text-text-muted"
                        }
                      >
                        {label}
                      </span>
                    )}
                  </Fragment>
                );
              })}
              {openFile?.hasExternalConflict ? (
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
      </div>

      {/* Right: floating Search, History, and Overflow (...) actions */}
      {hasWorkspace && (
        <div className="titlebar-no-drag flex shrink-0 items-center gap-1">
          <Tooltip label="Search notes" shortcut={isMac ? "⌘K" : "Ctrl+K"}>
            <button
              type="button"
              onClick={onOpenSearch}
              aria-label="Search notes"
              className="flex size-7 items-center justify-center rounded-[6px] text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
            >
              <SearchSvg size={15} strokeWidth={1.7} />
            </button>
          </Tooltip>

          <Tooltip label="Edit history" shortcut={isMac ? "⌘⇧H" : "Ctrl+Shift+H"}>
            <button
              type="button"
              onClick={onOpenHistory}
              aria-label="Edit history"
              className="flex size-7 items-center justify-center rounded-[6px] text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
            >
              <HistoryClockSvg size={15} strokeWidth={1.7} />
            </button>
          </Tooltip>

          <div ref={menuContainerRef} className="relative">
            <Tooltip label="More options" disabled={menuOpen}>
              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                aria-label="More options"
                className={
                  menuOpen
                    ? "flex size-7 items-center justify-center rounded-[6px] bg-surface-hover text-text-primary transition-colors duration-150"
                    : "flex size-7 items-center justify-center rounded-[6px] text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
                }
              >
                <MoreHorizontalSvg size={16} strokeWidth={1.8} />
              </button>
            </Tooltip>

            {menuOpen && (
              <div
                role="menu"
                aria-label={isBoard ? "Board options" : "Editor options"}
                className="absolute top-full right-0 z-30 mt-1.5 flex w-56 flex-col gap-0.5 rounded-lg border border-border-control bg-surface-elevated p-1 shadow-xl"
              >
                {!isBoard && (
                  <>
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={editorMode === "live-preview"}
                      disabled={!openFile}
                      onClick={() => {
                        if (editorMode !== "live-preview") {
                          onToggleEditorMode();
                        }
                        setMenuOpen(false);
                      }}
                      className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-left text-[13px]/[18px] text-text-primary transition-colors duration-150 hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span className="flex size-3.5 shrink-0 items-center justify-center">
                        {editorMode === "live-preview" && (
                          <svg
                            width="12"
                            height="12"
                            viewBox="0 0 16 16"
                            fill="none"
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
                        )}
                      </span>
                      <span className="grow">Live Preview</span>
                      <kbd className="font-mono text-[11px] text-text-muted">
                        {isMac ? "⌘E" : "Ctrl+E"}
                      </kbd>
                    </button>

                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={editorMode === "source"}
                      disabled={!openFile}
                      onClick={() => {
                        if (editorMode !== "source") {
                          onToggleEditorMode();
                        }
                        setMenuOpen(false);
                      }}
                      className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-left text-[13px]/[18px] text-text-primary transition-colors duration-150 hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span className="flex size-3.5 shrink-0 items-center justify-center">
                        {editorMode === "source" && (
                          <svg
                            width="12"
                            height="12"
                            viewBox="0 0 16 16"
                            fill="none"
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
                        )}
                      </span>
                      <span className="grow">Source mode</span>
                      <kbd className="font-mono text-[11px] text-text-muted">
                        {isMac ? "⌘E" : "Ctrl+E"}
                      </kbd>
                    </button>

                    <div className="mx-1.5 my-1 border-t border-border-subtle" />
                  </>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenSearch();
                  }}
                  className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-left text-[13px]/[18px] text-text-primary transition-colors duration-150 hover:bg-surface-hover"
                >
                  <span className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="grow">Search notes…</span>
                  <kbd className="font-mono text-[11px] text-text-muted">
                    {isMac ? "⌘K" : "Ctrl+K"}
                  </kbd>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
