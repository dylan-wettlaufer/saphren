import type { OpenFileBuffer } from "@shared/ipc";
import type { CursorPosition, EditorMode } from "../types";

interface StatusBarProps {
  openFile: OpenFileBuffer | null;
  saveError: string | null;
  isViewingHistory?: boolean;
  editorMode: EditorMode;
  cursor: CursorPosition;
  onToggleEditorMode: () => void;
}

export function StatusBar({
  openFile,
  saveError,
  isViewingHistory = false,
  editorMode,
  cursor,
  onToggleEditorMode,
}: StatusBarProps) {
  let statusLabel = "";
  let statusColor = "text-text-secondary";
  let statusTitle: string | undefined;
  if (isViewingHistory) {
    statusLabel = "Viewing history";
    statusColor = "text-text-secondary";
  } else if (openFile) {
    if (openFile.hasExternalConflict) {
      statusLabel = "Conflict";
      statusColor = "text-conflict";
    } else if (saveError) {
      statusLabel = "Save error";
      statusColor = "text-danger";
      statusTitle = saveError;
    }
  }

  return (
    <footer className="relative flex h-7 shrink-0 items-center justify-end border-t border-border bg-surface px-4 text-xs/4 select-none">
      {/* Right editor metadata */}
      <div className="flex items-center gap-3 sm:gap-4">
        {isViewingHistory ? (
          <span className={statusColor}>{statusLabel}</span>
        ) : (
          openFile && (
            <>
              <button
                type="button"
                onClick={onToggleEditorMode}
                title="Toggle live preview and source mode"
                className="hidden rounded-sm px-1 py-0.5 text-text-muted transition-colors duration-150 hover:bg-surface-sidebar hover:text-text-primary sm:inline"
              >
                {editorMode === "live-preview" ? "Live preview" : "Source"}
              </button>
              <span className="hidden text-text-muted sm:inline">UTF-8</span>
              <span className="text-text-muted">
                Ln {cursor.line}, Col {cursor.column}
              </span>
              {statusLabel && (
                <span title={statusTitle} className={statusColor}>
                  {statusLabel}
                </span>
              )}
            </>
          )
        )}
      </div>
    </footer>
  );
}
