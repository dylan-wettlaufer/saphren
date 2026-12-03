import type { UnsavedSwitchGuard } from "../types";

interface UnsavedChangesDialogProps {
  activePath: string;
  guard: UnsavedSwitchGuard;
  onCancel: () => void;
  onDiscard: () => void;
  onSaveAndSwitch: () => void;
}

export function UnsavedChangesDialog({
  activePath,
  guard,
  onCancel,
  onDiscard,
  onSaveAndSwitch,
}: UnsavedChangesDialogProps) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="unsaved-dialog-title"
      className="fixed inset-0 z-40 flex items-center justify-center bg-surface-scrim px-4"
    >
      <div className="w-full max-w-md rounded-lg border border-border-control bg-surface-elevated p-5 shadow-2xl">
        <h2 id="unsaved-dialog-title" className="text-sm font-medium text-text-primary">
          Unsaved changes in {activePath}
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
