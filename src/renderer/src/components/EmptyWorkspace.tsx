import type { WorkspaceListItem } from "@shared/ipc";
import { formatWorkspaceRoot, isMacPlatform } from "../utils/file-tree";
import { Tooltip } from "./Tooltip";

interface EmptyWorkspaceProps {
  readonly workspaces: readonly WorkspaceListItem[];
  readonly onNewWorkspace: () => void;
  readonly onOpenFolder: () => void;
  readonly onSwitchWorkspace: (id: string) => void;
  readonly onRemoveWorkspace: (id: string) => void;
}

export function EmptyWorkspace({
  workspaces,
  onNewWorkspace,
  onOpenFolder,
  onSwitchWorkspace,
  onRemoveWorkspace,
}: EmptyWorkspaceProps) {
  const isMac = isMacPlatform();
  const shortcut = isMac ? "⌘O" : "Ctrl+O";

  return (
    <div className="flex min-h-0 grow flex-col items-center justify-center bg-surface px-6 select-none">
      <div className="flex w-full max-w-sm flex-col items-center text-center">
        <div className="flex size-9 items-center justify-center rounded-[6px] border border-border-control bg-surface-sidebar text-sm font-medium text-text-primary">
          S
        </div>
        <h1 className="mt-4 text-base font-medium tracking-tight text-text-primary">Saphren</h1>
        <p className="mt-1.5 max-w-xs text-[13px]/5 text-text-muted">
          Create a dedicated Saphren workspace or open a local folder to write Markdown alongside AI
          agents.
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={onNewWorkspace}
            className="inline-flex h-8 items-center gap-1.5 rounded-[5px] bg-accent px-3.5 text-[13px]/4 font-medium text-accent-ink transition-colors duration-150 hover:bg-accent-hover"
          >
            <span>New workspace</span>
          </button>
          <button
            type="button"
            onClick={onOpenFolder}
            className="inline-flex h-8 items-center gap-2 rounded-[5px] border border-border-control bg-surface-sidebar px-3.5 text-[13px]/4 font-medium text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-sidebar-hover hover:text-text-primary"
          >
            <span>Open folder</span>
            <kbd className="font-mono text-[11px] font-medium text-text-muted">{shortcut}</kbd>
          </button>
        </div>

        {workspaces.length > 0 && (
          <div className="mt-7 w-full border-t border-border-subtle pt-4 text-left">
            <div className="px-2 py-1 text-[11px]/4 font-medium text-text-muted">
              Saved workspaces
            </div>
            <div className="mt-1 flex max-h-48 flex-col gap-0.5 overflow-y-auto">
              {workspaces.map((item) => {
                const formatted = formatWorkspaceRoot(item.path);
                const isMissing = !item.exists;

                return (
                  <div
                    key={item.id}
                    className="group flex items-center gap-1 rounded-[5px] pr-1 transition-colors duration-150 hover:bg-surface-sidebar-hover"
                  >
                    <button
                      type="button"
                      disabled={isMissing}
                      onClick={() => onSwitchWorkspace(item.id)}
                      title={isMissing ? `Missing on disk (${item.path})` : item.path}
                      className={
                        isMissing
                          ? "flex min-w-0 grow cursor-not-allowed flex-col gap-px px-2 py-1.5 text-left opacity-60"
                          : "flex min-w-0 grow flex-col gap-px px-2 py-1.5 text-left"
                      }
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs/4 font-medium text-text-primary">
                          {item.name}
                        </span>
                        {isMissing && (
                          <span className="shrink-0 text-[11px]/3.5 font-medium text-conflict-title">
                            Missing
                          </span>
                        )}
                      </div>
                      <span className="truncate font-mono text-[10px]/3.5 text-text-muted">
                        {formatted.displayPath}
                      </span>
                    </button>
                    <Tooltip label="Remove from Saphren" side="top">
                      <button
                        type="button"
                        onClick={() => onRemoveWorkspace(item.id)}
                        aria-label={`Remove ${item.name} from Saphren`}
                        className="flex size-6 shrink-0 items-center justify-center rounded-[4px] text-text-muted transition-colors duration-150 hover:bg-danger-bg hover:text-danger"
                      >
                        <svg
                          width="12"
                          height="12"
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
                    </Tooltip>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
