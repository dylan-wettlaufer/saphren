import type { McpStatus, OpenFileBuffer } from "@shared/ipc";

export interface CursorPosition {
  readonly line: number;
  readonly col: number;
}

interface StatusBarProps {
  readonly mcpStatus: McpStatus;
  readonly openFile: OpenFileBuffer | null;
  readonly cursor: CursorPosition;
  readonly isSaving: boolean;
}

export function StatusBar({ mcpStatus, openFile, cursor, isSaving }: StatusBarProps) {
  return (
    <footer className="flex h-7 shrink-0 select-none items-center justify-between border-t border-border-subtle bg-sidebar px-4 text-[12px] leading-4">
      <div className="flex items-center gap-1.5">
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            mcpStatus.running ? "bg-accent-blue" : "bg-text-faint"
          }`}
          aria-hidden="true"
        />
        <span className={mcpStatus.running ? "text-text-secondary" : "text-text-muted"}>
          {mcpStatus.running ? "MCP Running" : "MCP Off"}
        </span>
      </div>

      {openFile && (
        <div className="flex items-center gap-4 text-text-muted">
          <span>Markdown</span>
          <span>UTF-8</span>
          <span className="tabular-nums">
            Ln {cursor.line}, Col {cursor.col}
          </span>
          <span
            className={
              isSaving
                ? "text-text-secondary"
                : openFile.isDirty
                  ? "text-status-amber"
                  : "text-text-secondary"
            }
          >
            {isSaving ? "Saving…" : openFile.isDirty ? "Unsaved" : "Saved"}
          </span>
        </div>
      )}
    </footer>
  );
}
