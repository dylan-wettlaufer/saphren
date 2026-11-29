interface EmptyWorkspaceProps {
  readonly onOpenFolder: () => void;
}

export function EmptyWorkspace({ onOpenFolder }: EmptyWorkspaceProps) {
  const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);
  const shortcut = isMac ? "⌘O" : "Ctrl+O";

  return (
    <div className="flex flex-1 flex-col items-center justify-center bg-canvas px-6 select-none">
      <div className="flex flex-col items-center text-center">
        <div className="flex h-9 w-9 items-center justify-center rounded-[6px] border border-border-control bg-sidebar text-[14px] font-semibold text-text-primary">
          S
        </div>
        <h1 className="mt-4 text-[16px] font-medium tracking-[-0.015em] text-text-primary">
          Saphren
        </h1>
        <p className="mt-1.5 max-w-[300px] text-[13px] leading-5 text-text-muted">
          Open a local folder to write Markdown alongside AI agents.
        </p>
        <button
          type="button"
          onClick={onOpenFolder}
          className="mt-5 inline-flex h-8 cursor-pointer items-center gap-2 rounded-[5px] bg-accent-blue px-3.5 text-[13px] font-medium text-[#0B0C0D] transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-blue"
        >
          <span>Open Folder</span>
          <span className="font-mono text-[11px] font-medium text-[#1E3566]">{shortcut}</span>
        </button>
      </div>
    </div>
  );
}
