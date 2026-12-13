import Undo03Icon from "@hugeicons/core-free-icons/Undo03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { AgentEditAppliedEvent } from "@shared/ipc";
import { splitRelativePath } from "@shared/quick-switcher";
import { Tooltip } from "./Tooltip";

interface AgentEditToastProps {
  toasts: readonly AgentEditAppliedEvent[];
  revertingHistoryId: string | null;
  onUndo: (entryId: string) => void;
  onDismiss: (entryId: string) => void;
}

function formatToastActor(actorName: string): string {
  const trimmed = actorName.trim();
  if (trimmed.length === 0 || trimmed.toLowerCase() === "unknown") {
    return "AI";
  }
  return trimmed;
}

function formatToastMessage(event: AgentEditAppliedEvent): string {
  const actor = formatToastActor(event.actor.name);
  const { fileName, parentDir } = splitRelativePath(event.path);
  const displayName = event.entryKind === "folder" ? `${fileName}/` : fileName;

  switch (event.operation) {
    case "edit":
      return `${actor} updated ${fileName}`;
    case "create_file":
      return `${actor} created ${fileName}`;
    case "create_folder":
      return `${actor} created ${fileName}/`;
    case "move": {
      if (event.previousPath) {
        const prev = splitRelativePath(event.previousPath);
        const prevName = event.entryKind === "folder" ? `${prev.fileName}/` : prev.fileName;
        if (prev.parentDir === parentDir) {
          return `${actor} renamed ${prevName} to ${displayName}`;
        }
        return `${actor} moved ${prevName} to ${displayName}`;
      }
      return `${actor} moved ${displayName}`;
    }
    case "delete":
      return `${actor} moved ${displayName} to trash`;
  }
}

export function AgentEditToast({
  toasts,
  revertingHistoryId,
  onUndo,
  onDismiss,
}: AgentEditToastProps) {
  if (toasts.length === 0) {
    return null;
  }

  return (
    <div
      aria-label="Agent edit notifications"
      className="pointer-events-none fixed right-4 bottom-10 z-30 flex max-w-[calc(100vw-2rem)] flex-col items-end gap-2 sm:max-w-sm"
    >
      {toasts.map((toast) => {
        const isUndoing = revertingHistoryId === toast.entryId;
        const message = formatToastMessage(toast);

        return (
          <div
            key={toast.entryId}
            role="status"
            aria-live="polite"
            className="pointer-events-auto flex max-w-full items-center gap-2.5 rounded-lg border border-border-control bg-surface-elevated py-2 pr-2 pl-3 text-xs/4 text-text-primary shadow-xl transition-opacity duration-150"
          >
            <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
            <span title={toast.path} className="min-w-0 truncate text-text-body">
              {message}
            </span>

            <div className="flex shrink-0 items-center gap-1">
              {toast.canRevert && (
                <button
                  type="button"
                  disabled={revertingHistoryId !== null}
                  onClick={() => onUndo(toast.entryId)}
                  className="flex h-6 items-center gap-1 rounded-[5px] border border-border-control px-2 text-xs/4 font-medium text-text-primary transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <HugeiconsIcon icon={Undo03Icon} size={12} strokeWidth={1.7} />
                  <span>{isUndoing ? "Undoing…" : "Undo"}</span>
                </button>
              )}

              <Tooltip label="Dismiss" side="top" disabled={isUndoing}>
                <button
                  type="button"
                  disabled={isUndoing}
                  onClick={() => onDismiss(toast.entryId)}
                  aria-label="Dismiss notification"
                  className="flex size-6 items-center justify-center rounded-[5px] text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  ×
                </button>
              </Tooltip>
            </div>
          </div>
        );
      })}
    </div>
  );
}
