import { Fragment, useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { stripWorkspaceFileExtension, type OpenFileBuffer } from "@shared/ipc";
import { splitRelativePath } from "@shared/quick-switcher";
import type { EditorMode } from "../types";
import { formatWorkspaceRoot, isMacPlatform } from "../utils/file-tree";
import { BoardSvg, HistoryClockSvg, MoreHorizontalSvg, SearchSvg, SidebarToggleSvg } from "./Icons";
import type { BoardUiState } from "./BoardView";
import type { RenameOutcome } from "./InlineFileTitle";
import { Tooltip } from "./Tooltip";

const BOARD_EXTENSION = ".excalidraw";

function MenuCheckSvg() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.5 8.5L6.5 11.5L12.5 4.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function focusBoardCanvas(): void {
  const excalidrawRoot = document.querySelector<HTMLElement>(".saphren-board .excalidraw");
  excalidrawRoot?.focus();
}

interface EditableBoardTitleProps {
  readonly filePath: string;
  readonly autoFocusTitle: boolean;
  readonly disabled: boolean;
  readonly disabledReason?: string;
  readonly onRename: (newName: string) => Promise<RenameOutcome>;
  readonly onErrorChange: (error: string | null) => void;
  readonly revertHandlerRef: RefObject<(() => void) | null>;
}

function EditableBoardTitle({
  filePath,
  autoFocusTitle,
  disabled,
  disabledReason,
  onRename,
  onErrorChange,
  revertHandlerRef,
}: EditableBoardTitleProps) {
  const currentFileName = splitRelativePath(filePath).fileName;
  const currentStem = stripWorkspaceFileExtension(currentFileName);
  const currentExt = currentFileName.slice(currentStem.length);

  const [editing, setEditing] = useState(() => autoFocusTitle && !disabled);
  const [draft, setDraft] = useState(currentStem);
  const [submitting, setSubmitting] = useState(false);
  const [hasError, setHasError] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const committingRef = useRef(false);
  const skipNextBlurRef = useRef(false);

  const revertAndClose = useCallback(
    (focusCanvas: boolean) => {
      setDraft(currentStem);
      setHasError(false);
      onErrorChange(null);
      setEditing(false);
      if (focusCanvas) {
        focusBoardCanvas();
      }
    },
    [currentStem, onErrorChange],
  );

  useEffect(() => {
    revertHandlerRef.current = () => revertAndClose(false);
    return () => {
      revertHandlerRef.current = null;
      onErrorChange(null);
    };
  }, [revertHandlerRef, revertAndClose, onErrorChange]);

  useEffect(() => {
    if (!editing || disabled) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [editing, disabled]);

  const commit = async (options: { focusCanvasOnDone: boolean; revertIfBlank: boolean }) => {
    if (committingRef.current || disabled) {
      return;
    }

    const trimmed = draft.trim();
    const normalizedStem = trimmed.toLowerCase().endsWith(BOARD_EXTENSION)
      ? trimmed.slice(0, -BOARD_EXTENSION.length).trim()
      : trimmed;

    if (normalizedStem.length === 0) {
      if (options.revertIfBlank) {
        revertAndClose(options.focusCanvasOnDone);
      } else {
        setHasError(true);
        onErrorChange("File name cannot be empty.");
      }
      return;
    }

    if (normalizedStem === currentStem && currentExt === BOARD_EXTENSION) {
      if (document.activeElement === inputRef.current) {
        skipNextBlurRef.current = true;
      }
      revertAndClose(options.focusCanvasOnDone);
      return;
    }

    committingRef.current = true;
    setSubmitting(true);
    try {
      const outcome = await onRename(trimmed);
      if (outcome.ok) {
        setHasError(false);
        onErrorChange(null);
        if (document.activeElement === inputRef.current) {
          skipNextBlurRef.current = true;
        }
        setEditing(false);
        if (options.focusCanvasOnDone) {
          focusBoardCanvas();
        }
      } else {
        setHasError(true);
        onErrorChange(outcome.error ?? "Could not rename board.");
      }
    } finally {
      committingRef.current = false;
      setSubmitting(false);
    }
  };

  if (editing && !disabled) {
    return (
      <span className="inline-grid min-w-0 max-w-[320px] items-center">
        <span
          aria-hidden="true"
          className="invisible col-start-1 row-start-1 whitespace-pre px-1.5 py-0.5 text-[13px]/[18px] font-medium"
        >
          {draft || "Untitled"}
        </span>
        <input
          ref={inputRef}
          type="text"
          value={draft}
          readOnly={submitting}
          aria-label="Board title"
          aria-invalid={hasError}
          spellCheck={false}
          autoComplete="off"
          placeholder="Untitled"
          onChange={(event) => {
            setDraft(event.target.value);
            if (hasError) {
              setHasError(false);
              onErrorChange(null);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              void commit({ focusCanvasOnDone: true, revertIfBlank: false });
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              if (document.activeElement === inputRef.current) {
                skipNextBlurRef.current = true;
              }
              revertAndClose(true);
            }
          }}
          onBlur={() => {
            if (skipNextBlurRef.current) {
              skipNextBlurRef.current = false;
              return;
            }
            void commit({ focusCanvasOnDone: false, revertIfBlank: true });
          }}
          className={`col-start-1 row-start-1 w-full min-w-[4ch] rounded-[5px] bg-surface-hover px-1.5 py-0.5 text-[13px]/[18px] font-medium text-text-primary select-text ring-1 ring-inset placeholder:text-text-muted focus:outline-none ${
            hasError ? "ring-danger-border" : "ring-border-control-hover focus:ring-accent"
          }`}
        />
      </span>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      title={disabled ? disabledReason : "Rename board"}
      onClick={() => {
        if (disabled) {
          return;
        }
        setDraft(currentStem);
        setHasError(false);
        onErrorChange(null);
        setEditing(true);
      }}
      className="min-w-0 cursor-text truncate rounded-[5px] px-1.5 py-0.5 text-left font-medium text-text-primary transition-colors duration-150 hover:bg-surface-hover disabled:cursor-default disabled:hover:bg-transparent"
    >
      {currentStem}
    </button>
  );
}

interface TitlebarProps {
  workspaceRoot: string | null;
  workspaceName?: string | null;
  openFile: OpenFileBuffer | null;
  documentId: number;
  autoFocusTitle?: boolean;
  renameDisabled?: boolean;
  saveError: string | null;
  sidebarOpen: boolean;
  editorMode: EditorMode;
  boardState: BoardUiState;
  onRenameBoard: (newName: string) => Promise<RenameOutcome>;
  onExportBoardPng: () => void;
  onExportBoardSvg: () => void;
  onZoomBoardToFit: () => void;
  onToggleBoardGrid: () => void;
  onToggleSidebar: () => void;
  onOpenSearch: () => void;
  onOpenHistory: () => void;
  onToggleEditorMode: () => void;
}

export function Titlebar({
  workspaceRoot,
  workspaceName: explicitWorkspaceName,
  openFile,
  documentId,
  autoFocusTitle = false,
  renameDisabled = false,
  saveError,
  sidebarOpen,
  editorMode,
  boardState,
  onRenameBoard,
  onExportBoardPng,
  onExportBoardSvg,
  onZoomBoardToFit,
  onToggleBoardGrid,
  onToggleSidebar,
  onOpenSearch,
  onOpenHistory,
  onToggleEditorMode,
}: TitlebarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [boardRenameError, setBoardRenameError] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const boardRevertRef = useRef<(() => void) | null>(null);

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
      className={`${
        isBoard
          ? "pointer-events-none absolute inset-x-0 top-0 z-10 bg-transparent"
          : "titlebar-drag relative bg-surface"
      } flex h-[44px] shrink-0 items-center justify-between gap-3 pr-[18px] select-none ${
        needsMacTrafficLightPadding ? "pl-[80px]" : "pl-[18px]"
      }`}
    >
      {/* Left: optional sidebar reopen button + borderless breadcrumbs */}
      <div
        className={`titlebar-no-drag flex min-w-0 items-center gap-2 overflow-hidden ${
          isBoard
            ? "pointer-events-auto -ml-2 rounded-lg bg-surface/75 px-2 py-1 backdrop-blur-md"
            : ""
        }`}
      >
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
                    {isLast && isBoard && openFile ? (
                      <span className="flex min-w-0 items-center gap-1 font-medium text-text-primary">
                        <BoardSvg
                          size={14}
                          strokeWidth={1.6}
                          className="shrink-0 text-text-muted"
                        />
                        <EditableBoardTitle
                          key={`${documentId}:${openFile.path}`}
                          filePath={openFile.path}
                          autoFocusTitle={autoFocusTitle}
                          disabled={renameDisabled}
                          disabledReason="File was deleted on disk. Save local edits first to recreate it."
                          onRename={onRenameBoard}
                          onErrorChange={setBoardRenameError}
                          revertHandlerRef={boardRevertRef}
                        />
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

      {isBoard && (
        <div
          aria-hidden="true"
          className="titlebar-drag pointer-events-auto h-5 min-w-8 flex-1 self-start"
        />
      )}

      {/* Right: floating Search, History, and Overflow (...) actions */}
      {hasWorkspace && (
        <div
          className={`titlebar-no-drag flex shrink-0 items-center gap-1 ${
            isBoard
              ? "pointer-events-auto -mr-1.5 rounded-lg bg-surface/75 px-1.5 py-1 backdrop-blur-md"
              : ""
          }`}
        >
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
                {isBoard ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!boardState.hasElements}
                      onClick={() => {
                        setMenuOpen(false);
                        onExportBoardPng();
                      }}
                      className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-left text-[13px]/[18px] text-text-primary transition-colors duration-150 hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="grow">Export PNG</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      disabled={!boardState.hasElements}
                      onClick={() => {
                        setMenuOpen(false);
                        onExportBoardSvg();
                      }}
                      className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-left text-[13px]/[18px] text-text-primary transition-colors duration-150 hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="grow">Export SVG</span>
                    </button>

                    <div className="mx-1.5 my-1 border-t border-border-subtle" />

                    <button
                      type="button"
                      role="menuitem"
                      disabled={!boardState.hasElements}
                      onClick={() => {
                        setMenuOpen(false);
                        onZoomBoardToFit();
                      }}
                      className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-left text-[13px]/[18px] text-text-primary transition-colors duration-150 hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="grow">Zoom to fit</span>
                      <kbd className="font-mono text-[11px] text-text-muted">
                        {isMac ? "⇧1" : "Shift+1"}
                      </kbd>
                    </button>

                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={boardState.gridModeEnabled}
                      onClick={() => {
                        setMenuOpen(false);
                        onToggleBoardGrid();
                      }}
                      className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-left text-[13px]/[18px] text-text-primary transition-colors duration-150 hover:bg-surface-hover"
                    >
                      <span className="flex size-3.5 shrink-0 items-center justify-center">
                        {boardState.gridModeEnabled && <MenuCheckSvg />}
                      </span>
                      <span className="grow">Toggle grid</span>
                      <kbd className="font-mono text-[11px] text-text-muted">
                        {isMac ? "⌘'" : "Ctrl+'"}
                      </kbd>
                    </button>

                    <div className="mx-1.5 my-1 border-t border-border-subtle" />
                  </>
                ) : (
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
                        {editorMode === "live-preview" && <MenuCheckSvg />}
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
                        {editorMode === "source" && <MenuCheckSvg />}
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
      {boardRenameError && (
        <div
          role="alert"
          className={`titlebar-no-drag pointer-events-auto absolute top-full z-30 mt-1 flex max-w-sm items-center gap-2 rounded-md border border-danger-border bg-surface-elevated px-2.5 py-1.5 text-xs/4 text-danger-text shadow-lg ${
            needsMacTrafficLightPadding ? "left-[80px]" : "left-[18px]"
          }`}
        >
          <span className="min-w-0">{boardRenameError}</span>
          <button
            type="button"
            onClick={() => boardRevertRef.current?.()}
            aria-label="Dismiss rename error"
            className="shrink-0 rounded px-1 py-0.5 text-danger transition-colors duration-150 hover:bg-danger-bg-hover"
          >
            ×
          </button>
        </div>
      )}
    </header>
  );
}
