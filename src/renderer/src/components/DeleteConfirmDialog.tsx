import { useEffect, useState } from "react";
import type { DeleteConfirmGuard } from "../types";

interface DeleteConfirmDialogProps {
  guard: DeleteConfirmGuard;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (options: { dontAskAgain: boolean }) => void;
}

function getEntryBaseName(relPath: string): string {
  const slashIndex = relPath.lastIndexOf("/");
  return slashIndex === -1 ? relPath : relPath.slice(slashIndex + 1);
}

export function DeleteConfirmDialog({
  guard,
  busy,
  onCancel,
  onConfirm,
}: DeleteConfirmDialogProps) {
  const [dontAskAgain, setDontAskAgain] = useState(false);

  useEffect(() => {
    setDontAskAgain(false);
  }, [guard.impact.path, guard.isClean]);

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

  const { impact, isClean } = guard;
  const entryName = getEntryBaseName(impact.path);
  const isFolder = impact.kind === "folder";
  const proposalCount = impact.affectedProposals.length;
  const proposalLabel =
    proposalCount === 1 ? "1 pending proposal" : `${proposalCount} pending proposals`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-dialog-title"
      className="fixed inset-0 z-40 flex items-center justify-center bg-surface-scrim px-4"
    >
      <div className="w-full max-w-[520px] rounded-xl border border-border-control bg-surface-elevated p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <h2 id="delete-dialog-title" className="text-base/6 font-semibold text-text-primary">
            {isFolder ? "Delete folder" : "Delete file"}
          </h2>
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
        </div>

        <div className="mt-4 flex flex-col gap-3 text-sm/6 text-text-body">
          <p>
            Are you sure you want to delete &ldquo;{entryName}&rdquo;
            {isFolder ? " and its contents" : ""}?
          </p>

          {isClean ? (
            <p className="text-text-secondary">It will be moved to your system trash.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {impact.hasUnsavedChanges && (
                <p className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-[13px]/5 text-danger-text">
                  Unsaved edits in{" "}
                  <span className="font-mono text-text-primary">
                    {impact.activeFilePath ?? impact.path}
                  </span>{" "}
                  will be permanently lost.
                </p>
              )}
              {proposalCount > 0 && (
                <p className="rounded-md border border-border bg-conflict-bg px-3 py-2 text-[13px]/5 text-conflict-text">
                  {proposalLabel} will be discarded.
                </p>
              )}
            </div>
          )}
        </div>

        <div className="mt-7 flex items-center justify-between gap-4">
          {isClean ? (
            <label className="flex cursor-pointer items-center gap-2.5 text-sm/5 text-text-secondary select-none">
              <input
                type="checkbox"
                checked={dontAskAgain}
                disabled={busy}
                onChange={(event) => setDontAskAgain(event.target.checked)}
                className="size-4 rounded border border-border-control bg-surface accent-accent"
              />
              <span>Don&apos;t ask again</span>
            </label>
          ) : (
            <span />
          )}

          <div className="flex shrink-0 items-center gap-2.5">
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
              onClick={() => onConfirm({ dontAskAgain: isClean && dontAskAgain })}
              className="h-8.5 rounded-md bg-danger px-4 text-sm font-medium text-white transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? "Deleting…" : "Delete"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
