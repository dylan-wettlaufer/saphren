import { useEffect } from "react";
import type { UnsavedSwitchGuard } from "../types";

interface UnsavedChangesDialogProps {
  guard: UnsavedSwitchGuard;
  activePath: string | null;
  onCancel: () => void;
  onDiscard: () => void;
  onSaveAndSwitch: () => void;
}

export function UnsavedChangesDialog({
  guard,
  activePath,
  onCancel,
  onDiscard,
  onSaveAndSwitch,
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

  if (guard.kind === "file" || guard.kind === "create-file") {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="unsaved-dialog-title"
        className="fixed inset-0 z-40 flex items-center justify-center bg-surface-scrim px-4"
      >
        <div className="w-full max-w-md rounded-lg border border-border-control bg-surface-elevated p-5 shadow-2xl">
          <h2 id="unsaved-dialog-title" className="text-sm font-medium text-text-primary">
            Unsaved changes in {activePath ?? "active file"}
          </h2>
          <p className="mt-2 text-xs/5 text-text-secondary">
            {guard.kind === "create-file" ? (
              <>Save your changes before creating a new file?</>
            ) : (
              <>
                Save your changes before opening{" "}
                <span className="font-mono text-text-primary">{guard.targetPath}</span>?
              </>
            )}
          </p>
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
              Discard &amp; switch
            </button>
            <button
              type="button"
              onClick={onSaveAndSwitch}
              className="h-7 rounded-[5px] bg-accent px-3 text-xs font-medium text-accent-ink transition-colors duration-150 hover:bg-accent-hover"
            >
              Save &amp; switch
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isRemove = guard.kind === "workspace-remove";
  const isCreate = guard.kind === "workspace-create";
  const proposalCount = guard.pendingProposalCount;
  const proposalLabel = proposalCount === 1 ? "1 pending proposal" : `${proposalCount} pending proposals`;

  const actionPhrase = isRemove
    ? `removing "${guard.targetLabel}"`
    : isCreate
      ? `creating "${guard.targetLabel}"`
      : `switching to "${guard.targetLabel}"`;

  // Proposals-only state: no dirty editor buffer, so omit the Save action.
  if (!guard.hasDirtyFile) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="unsaved-dialog-title"
        className="fixed inset-0 z-40 flex items-center justify-center bg-surface-scrim px-4"
      >
        <div className="w-full max-w-md rounded-lg border border-border-control bg-surface-elevated p-5 shadow-2xl">
          <h2 id="unsaved-dialog-title" className="text-sm font-medium text-text-primary">
            Discard {proposalLabel}?
          </h2>
          <p className="mt-2 text-xs/5 text-text-secondary">
            You have {proposalLabel} in the current workspace. Continuing with {actionPhrase} will
            clear them without applying changes.
          </p>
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
              {isRemove ? "Discard proposals & remove" : "Discard proposals & switch"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="unsaved-dialog-title"
      className="fixed inset-0 z-40 flex items-center justify-center bg-surface-scrim px-4"
    >
      <div className="w-full max-w-md rounded-lg border border-border-control bg-surface-elevated p-5 shadow-2xl">
        <h2 id="unsaved-dialog-title" className="text-sm font-medium text-text-primary">
          Unsaved changes in {activePath ?? "active file"}
        </h2>
        <p className="mt-2 text-xs/5 text-text-secondary">
          Save your changes before {actionPhrase}?
        </p>
        {proposalCount > 0 && (
          <p className="mt-2 rounded-[5px] border border-border bg-conflict-bg px-2.5 py-1.5 text-xs/5 text-conflict-text">
            {proposalLabel} in the current workspace will be cleared either way.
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
            {isRemove ? "Discard & remove" : "Discard & switch"}
          </button>
          <button
            type="button"
            onClick={onSaveAndSwitch}
            className="h-7 rounded-[5px] bg-accent px-3 text-xs font-medium text-accent-ink transition-colors duration-150 hover:bg-accent-hover"
          >
            {isRemove ? "Save & remove" : "Save & switch"}
          </button>
        </div>
      </div>
    </div>
  );
}
