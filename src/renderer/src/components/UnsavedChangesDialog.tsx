import { useEffect } from "react";
import type { UnsavedSwitchGuard } from "../types";

interface UnsavedChangesDialogProps {
  guard: UnsavedSwitchGuard;
  activePath: string | null;
  onCancel: () => void;
  onDiscard: () => void;
}

export function UnsavedChangesDialog({
  guard,
  activePath,
  onCancel,
  onDiscard,
}: UnsavedChangesDialogProps) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onCancel]);

  const isFileTransition = guard.kind === "file" || guard.kind === "create-file";
  const unsavedReason = isFileTransition ? guard.reason : guard.unsavedReason;
  const proposalCount = isFileTransition ? 0 : guard.pendingProposalCount;
  const isRemove = guard.kind === "workspace-remove";
  const proposalLabel =
    proposalCount === 1 ? "1 pending proposal" : `${proposalCount} pending proposals`;

  const fileName = activePath ?? "active file";
  const title =
    unsavedReason === "conflict"
      ? `External conflict in ${fileName}`
      : unsavedReason === "save-error"
        ? `Could not save ${fileName}`
        : `Discard ${proposalLabel}?`;

  const targetAction =
    guard.kind === "create-file" ? (
      <>creating a new file</>
    ) : guard.kind === "file" ? (
      <>
        opening <span className="font-mono text-text-primary">{guard.targetPath}</span>
      </>
    ) : isRemove ? (
      <>removing &ldquo;{guard.targetLabel}&rdquo;</>
    ) : guard.kind === "workspace-create" ? (
      <>creating &ldquo;{guard.targetLabel}&rdquo;</>
    ) : (
      <>switching to &ldquo;{guard.targetLabel}&rdquo;</>
    );

  const discardLabel =
    unsavedReason === null
      ? isRemove
        ? "Discard proposals & remove"
        : "Discard proposals & switch"
      : isRemove
        ? "Discard & remove"
        : "Discard & switch";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="unsaved-dialog-title"
      className="fixed inset-0 z-40 flex items-center justify-center bg-surface-scrim px-4"
    >
      <div className="w-full max-w-md rounded-lg border border-border-control bg-surface-elevated p-5 shadow-2xl">
        <h2 id="unsaved-dialog-title" className="text-sm font-medium text-text-primary">
          {title}
        </h2>
        <p className="mt-2 text-xs/5 text-text-secondary">
          {unsavedReason === "conflict" ? (
            <>
              This file changed or was deleted on disk and could not be auto-saved. Cancel to
              resolve the conflict, or discard your local edits before {targetAction}.
            </>
          ) : unsavedReason === "save-error" ? (
            <>
              Your changes could not be auto-saved to disk. Cancel to stay on this file, or discard
              your unsaved edits before {targetAction}.
            </>
          ) : (
            <>
              You have {proposalLabel} in the current workspace. Continuing with {targetAction} will
              clear them without applying changes.
            </>
          )}
        </p>
        {unsavedReason !== null && proposalCount > 0 && (
          <p className="mt-2 rounded-[5px] border border-border bg-conflict-bg px-2.5 py-1.5 text-xs/5 text-conflict-text">
            {proposalLabel} in the current workspace will also be cleared.
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-7 rounded-[5px] border border-border-control px-3 text-xs font-medium text-text-body transition-colors duration-150 hover:bg-surface-sidebar-hover"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onDiscard}
            className="h-7 rounded-[5px] border border-danger-border bg-danger-bg px-3 text-xs font-medium text-danger transition-colors duration-150 hover:bg-danger-bg-hover"
          >
            {discardLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
