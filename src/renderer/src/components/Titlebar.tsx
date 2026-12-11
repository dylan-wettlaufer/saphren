import { Fragment, useEffect, useRef, useState } from "react";
import type { OpenFileBuffer } from "@shared/ipc";
import type { EditorMode, UtilityPanelMode } from "../types";
import { formatWorkspaceRoot, isMacPlatform, stripMdExtension } from "../utils/file-tree";
import {
  HistoryClockSvg,
  MoreHorizontalSvg,
  PlusSvg,
  SearchSvg,
  SidebarToggleSvg,
} from "./Icons";

interface TitlebarProps {
  workspaceRoot: string | null;
  workspaceName?: string | null;
  openFile: OpenFileBuffer | null;
  historyPreviewPath?: string | null;
  saveError: string | null;
  sidebarOpen: boolean;
  editorMode: EditorMode;
  activeUtilityPanel: UtilityPanelMode;
  onToggleSidebar: () => void;
  onCreateFile: () => void;
  onToggleUtilityPanel: (panel: Exclude<UtilityPanelMode, null>) => void;
  onToggleEditorMode: () => void;
  onOpenQuickSwitcher: () => void;
}

export function Titlebar({
  workspaceRoot,
  workspaceName: explicitWorkspaceName,
  openFile,
  historyPreviewPath = null,
  saveError,
  sidebarOpen,
  editorMode,
  activeUtilityPanel,
  onToggleSidebar,
  onCreateFile,
  onToggleUtilityPanel,
  onToggleEditorMode,
  onOpenQuickSwitcher,
}: TitlebarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  const isMac = isMacPlatform();
  const workspaceName =
    explicitWorkspaceName ?? (workspaceRoot ? formatWorkspaceRoot(workspaceRoot).name : null);
  const displayPath = historyPreviewPath ?? openFile?.path ?? null;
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
          <button
            type="button"
            onClick={onToggleSidebar}
            title="Expand sidebar"
            aria-label="Expand sidebar"
            className="flex size-7 shrink-0 items-center justify-center rounded-[6px] text-text-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
          >
            <SidebarToggleSvg size={16} strokeWidth={1.6} />
          </button>
        )}

        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden text-[13px]/[18px]">
          {workspaceName && displayPath && (
            <>
              <span className="hidden shrink-0 text-text-muted sm:inline">{workspaceName}</span>
              {pathSegments.map((segment, index) => {
                const isLast = index === pathSegments.length - 1;
                const label = isLast ? stripMdExtension(segment) : segment;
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
                      {label}
                    </span>
                  </Fragment>
                );
              })}
              {historyPreviewPath ? (
                <span className="ml-1 shrink-0 rounded bg-surface-selected px-1.5 py-0.5 text-[10px]/3 font-medium text-text-secondary">
                  History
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
      </div>

      {/* Right: New Note (+), Search, History, Overflow (...) */}
      {hasWorkspace && (
        <div className="titlebar-no-drag flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onCreateFile}
            title={`New note (${isMac ? "⌘N" : "Ctrl+N"})`}
            aria-label="New note"
            className="flex size-7 items-center justify-center rounded-[6px] text-text-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
          >
            <PlusSvg size={16} strokeWidth={1.7} />
          </button>

          <button
            type="button"
            onClick={() => onToggleUtilityPanel("search")}
            aria-pressed={activeUtilityPanel === "search"}
            title={`Search in notes (${isMac ? "⌘⇧F" : "Ctrl+Shift+F"})`}
            aria-label="Search in notes"
            className={
              activeUtilityPanel === "search"
                ? "flex size-7 items-center justify-center rounded-[6px] bg-surface-selected text-text-primary transition-colors duration-150"
                : "flex size-7 items-center justify-center rounded-[6px] text-text-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
            }
          >
            <SearchSvg size={15} strokeWidth={1.7} />
          </button>

          <button
            type="button"
            onClick={() => onToggleUtilityPanel("history")}
            aria-pressed={activeUtilityPanel === "history"}
            title={`Edit history (${isMac ? "⌘⇧H" : "Ctrl+Shift+H"})`}
            aria-label="Edit history"
            className={
              activeUtilityPanel === "history"
                ? "flex size-7 items-center justify-center rounded-[6px] bg-surface-selected text-text-primary transition-colors duration-150"
                : "flex size-7 items-center justify-center rounded-[6px] text-text-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
            }
          >
            <HistoryClockSvg size={15} strokeWidth={1.7} />
          </button>

          <div ref={menuContainerRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              title="More options"
              aria-label="More options"
              className={
                menuOpen
                  ? "flex size-7 items-center justify-center rounded-[6px] bg-surface-selected text-text-primary transition-colors duration-150"
                  : "flex size-7 items-center justify-center rounded-[6px] text-text-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
              }
            >
              <MoreHorizontalSvg size={16} strokeWidth={1.8} />
            </button>

            {menuOpen && (
              <div
                role="menu"
                aria-label="Editor options"
                className="absolute top-full right-0 z-30 mt-1.5 flex w-56 flex-col gap-0.5 rounded-lg border border-border-control bg-surface-elevated p-1 shadow-xl"
              >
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

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenQuickSwitcher();
                  }}
                  className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-left text-[13px]/[18px] text-text-primary transition-colors duration-150 hover:bg-surface-hover"
                >
                  <span className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="grow">Quick switcher…</span>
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
