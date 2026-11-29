import { useEffect } from "react";
import { getFileName } from "@renderer/lib/file-tree";

interface UnsavedChangesModalProps {
  readonly filePath: string;
  readonly isSaving: boolean;
  readonly onSaveAndSwitch: () => void;
  readonly onDiscard: () => void;
  readonly onCancel: () => void;
}

export function UnsavedChangesModal({
  filePath,
  isSaving,
  onSaveAndSwitch,
  onDiscard,
  onCancel,
}: UnsavedChangesModalProps) {
  const fileName = getFileName(filePath);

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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="unsaved-modal-title"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-[400px] rounded-[8px] border border-border-control bg-sidebar p-5"
        onClick={(event) => event.stopPropagation()}
      >
        <h2
          id="unsaved-modal-title"
          className="text-[14px] font-medium leading-5 text-text-primary"
        >
          Unsaved changes in {fileName}
        </h2>
        <p className="mt-1.5 text-[13px] leading-5 text-text-muted">
          Save your changes before switching, or discard them to continue.
        </p>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={isSaving}
            className="h-7 cursor-pointer rounded-[5px] px-2.5 text-[13px] text-text-secondary transition-colors hover:bg-row-hover hover:text-text-primary disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onDiscard}
            disabled={isSaving}
            className="h-7 cursor-pointer rounded-[5px] border border-border-control px-2.5 text-[13px] text-text-body transition-colors hover:bg-row-hover hover:text-text-primary disabled:opacity-50"
          >
            Discard
          </button>
          <button
            type="button"
            onClick={onSaveAndSwitch}
            disabled={isSaving}
            className="h-7 cursor-pointer rounded-[5px] bg-accent-blue px-3 text-[13px] font-medium text-[#0B0C0D] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {isSaving ? "Saving…" : "Save & Switch"}
          </button>
        </div>
      </div>
    </div>
  );
}
