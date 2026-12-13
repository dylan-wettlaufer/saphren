import { useEffect } from "react";
import type { ConflictedRevertHistoryResult } from "@shared/ipc";
import { Tooltip } from "./Tooltip";

interface RevertConflictDialogProps {
  conflict: ConflictedRevertHistoryResult;
  busy: boolean;
  onCancel: () => void;
  onConfirmForce: () => void;
}

function describeConflict(conflict: ConflictedRevertHistoryResult): {
  readonly title: string;
  readonly description: string;
  readonly callout: string | null;
  readonly confirmLabel: string;
  readonly isDestructiveConfirm: boolean;
} {
  const { entry, conflictReason, currentHash, folderSummary } = conflict;

  switch (conflictReason) {
    case "hash_mismatch": {
      if (entry.kind === "create_file" && !entry.forceOverwritten) {
        return {
          title: "File changed since it was created",
          description: `“${entry.path}” was edited after it was created. Moving it to Trash will discard those changes.`,
          callout: "The file will be moved to your system Trash.",
          confirmLabel: "Move to trash anyway",
          isDestructiveConfirm: true,
        };
      }
      if (currentHash === null) {
        return {
          title: "File was removed from disk",
          description: `“${entry.path}” no longer exists at this path. Recreate it with the content from before this edit was applied?`,
          callout: null,
          confirmLabel: "Restore previous file",
          isDestructiveConfirm: false,
        };
      }
      return {
        title: "File changed since edit was applied",
        description: `“${entry.path}” has been modified after this change was applied. Reverting now will overwrite those newer edits.`,
        callout: "Your current edits in this file will be replaced.",
        confirmLabel: "Overwrite with previous version",
        isDestructiveConfirm: false,
      };
    }

    case "folder_not_empty": {
      const files = folderSummary?.fileCount ?? 0;
      const folders = folderSummary?.folderCount ?? 0;
      const filePart = `${files} ${files === 1 ? "file" : "files"}`;
      const folderPart =
        folders > 0 ? ` and ${folders} ${folders === 1 ? "subfolder" : "subfolders"}` : "";
      return {
        title: "Folder is not empty",
        description: `“${entry.path}/” now contains ${filePart}${folderPart}.`,
        callout: "Moving it to your system Trash will remove all contents inside.",
        confirmLabel: "Move to trash anyway",
        isDestructiveConfirm: true,
      };
    }

    case "already_exists":
      return conflict.canForceRevert
        ? {
            title: "File already exists at path",
            description: `A file already exists at “${entry.path}”. Restoring this deleted file will overwrite its current contents.`,
            callout: "Existing contents at this path will be replaced.",
            confirmLabel: "Overwrite file",
            isDestructiveConfirm: false,
          }
        : {
            title: "Cannot revert move",
            description: `An entry already exists at the original path “${entry.previousPath ?? entry.path}”. Move or remove it first to restore the original location.`,
            callout: null,
            confirmLabel: "Close",
            isDestructiveConfirm: false,
          };

    case "source_missing":
      return {
        title: "Entry no longer exists",
        description: `“${entry.path}” is no longer at this path, so this change cannot be reverted automatically.`,
        callout: null,
        confirmLabel: "Close",
        isDestructiveConfirm: false,
      };

    case "type_mismatch":
      return {
        title: "Incompatible entry at path",
        description: `A file or folder of a different type exists along “${entry.path}”, so this change cannot be reverted safely.`,
        callout: null,
        confirmLabel: "Close",
        isDestructiveConfirm: false,
      };

    case "external_conflict":
      return {
        title: "Resolve external file conflict first",
        description: `“${entry.path}” has an unresolved external disk conflict in the editor. Resolve it before reverting this change.`,
        callout: null,
        confirmLabel: "Close",
        isDestructiveConfirm: false,
      };

    case "already_reverted":
      return {
        title: "Change already reverted",
        description: `This edit for “${entry.path}” has already been reverted.`,
        callout: null,
        confirmLabel: "Close",
        isDestructiveConfirm: false,
      };

    case "unsupported":
      return {
        title: "Cannot revert automatically",
        description:
          entry.kind === "delete"
            ? `Deleted folder “${entry.path}/” must be restored from your system Trash.`
            : `This change for “${entry.path}” cannot be reverted automatically.`,
        callout: null,
        confirmLabel: "Close",
        isDestructiveConfirm: false,
      };
  }
}

export function RevertConflictDialog({
  conflict,
  busy,
  onCancel,
  onConfirmForce,
}: RevertConflictDialogProps) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [busy, onCancel]);

  const details = describeConflict(conflict);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="revert-conflict-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-surface-scrim px-4"
    >
      <div className="w-full max-w-[520px] rounded-xl border border-border-control bg-surface-elevated p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <h2
            id="revert-conflict-dialog-title"
            className="text-base/6 font-medium text-text-primary"
          >
            {details.title}
          </h2>
          <Tooltip label="Close" shortcut="Esc" disabled={busy}>
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              aria-label="Close"
              className="-mt-1 -mr-1.5 flex size-7 items-center justify-center rounded-md text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden="true"
              >
                <path
                  d="M4 4l8 8M12 4l-8 8"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </Tooltip>
        </div>

        <div className="mt-4 flex flex-col gap-3 text-sm/6 text-text-body">
          <p>{details.description}</p>

          {details.callout && (
            <p
              className={
                details.isDestructiveConfirm
                  ? "rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-[13px]/5 text-danger-text"
                  : "rounded-md border border-border bg-conflict-bg px-3 py-2 text-[13px]/5 text-conflict-text"
              }
            >
              {details.callout}
            </p>
          )}
        </div>

        <div className="mt-7 flex items-center justify-end gap-2.5">
          {conflict.canForceRevert ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={onCancel}
                className="h-8.5 rounded-md border border-border-control bg-surface-sidebar px-4 text-sm font-medium text-text-body transition-colors duration-150 hover:bg-surface-sidebar-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onConfirmForce}
                className={
                  details.isDestructiveConfirm
                    ? "h-8.5 rounded-md bg-danger px-4 text-sm font-medium text-white transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                    : "h-8.5 rounded-md bg-conflict px-4 text-sm font-medium text-conflict-ink transition-colors duration-150 hover:bg-conflict-hover disabled:cursor-not-allowed disabled:opacity-50"
                }
              >
                {busy ? "Reverting…" : details.confirmLabel}
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="h-8.5 rounded-md border border-border-control bg-surface-sidebar px-4 text-sm font-medium text-text-body transition-colors duration-150 hover:bg-surface-sidebar-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
