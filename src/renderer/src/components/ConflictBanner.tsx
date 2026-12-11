import type { ExternalConflictState } from "../types";

interface ExternalConflictBannerProps {
  conflict: ExternalConflictState;
  onReloadFromDisk: () => void;
  onKeepLocal: () => void;
  onCloseAndDiscard: () => void;
}

export function ExternalConflictBanner({
  conflict,
  onReloadFromDisk,
  onKeepLocal,
  onCloseAndDiscard,
}: ExternalConflictBannerProps) {
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-conflict-bg py-2.5 pr-4 pl-4 sm:pr-5 sm:pl-6"
    >
      <div className="h-5 w-0.5 shrink-0 rounded-[1px] bg-conflict" />

      <div className="min-w-0 grow">
        <div className="text-[13px]/4 font-medium text-conflict-title">
          {conflict.deletedOnDisk ? "File deleted on disk" : "External file conflict"}
        </div>
        <p className="mt-0.5 text-xs/4 text-conflict-text">
          {conflict.deletedOnDisk
            ? "This file was deleted outside Saphren while you have unsaved edits."
            : "This file changed on disk while you have unsaved local edits."}
        </p>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {conflict.deletedOnDisk ? (
          <button
            type="button"
            onClick={onCloseAndDiscard}
            className="h-7 rounded-[5px] border border-border-control bg-surface/60 px-2.5 text-xs/4 font-medium text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-sidebar hover:text-text-primary"
          >
            Close &amp; discard
          </button>
        ) : (
          <button
            type="button"
            onClick={onReloadFromDisk}
            className="h-7 rounded-[5px] border border-border-control bg-surface/60 px-2.5 text-xs/4 font-medium text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-sidebar hover:text-text-primary"
          >
            Reload from disk
          </button>
        )}
        <button
          type="button"
          onClick={onKeepLocal}
          className="h-7 rounded-[5px] bg-conflict px-2.5 text-xs/4 font-medium text-conflict-ink transition-colors duration-150 hover:bg-conflict-hover"
        >
          {conflict.deletedOnDisk ? "Recreate with local edits" : "Keep local edits"}
        </button>
      </div>
    </div>
  );
}
