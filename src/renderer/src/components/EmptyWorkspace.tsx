import { useMemo } from "react";
import { isMacPlatform } from "../utils/file-tree";

interface EmptyWorkspaceProps {
  readonly onOpenFolder: () => void;
}

export function EmptyWorkspace({ onOpenFolder }: EmptyWorkspaceProps) {
  const isMac = useMemo(() => isMacPlatform(), []);
  const shortcut = isMac ? "⌘O" : "Ctrl+O";

  return (
    <div className="flex min-h-0 grow flex-col items-center justify-center bg-surface px-6 select-none">
      <div className="flex flex-col items-center text-center">
        <div className="flex size-9 items-center justify-center rounded-[6px] border border-border-control bg-surface-sidebar text-sm font-medium text-text-primary">
          S
        </div>
        <h1 className="mt-4 text-base font-medium tracking-tight text-text-primary">Saphren</h1>
        <p className="mt-1.5 max-w-xs text-[13px]/5 text-text-muted">
          Open a local folder to write Markdown alongside AI agents.
        </p>
        <button
          type="button"
          onClick={onOpenFolder}
          className="mt-5 inline-flex h-8 items-center gap-2 rounded-[5px] bg-accent px-3.5 text-[13px]/4 font-medium text-accent-ink transition-colors duration-150 hover:bg-accent-hover"
        >
          <span>Open folder</span>
          <kbd className="font-mono text-[11px] font-medium text-accent-shortcut">{shortcut}</kbd>
        </button>
      </div>
    </div>
  );
}
