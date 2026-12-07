import type { AcceptAllNotice, ExternalConflictState, StaleProposalConflict } from "../types";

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
          className="h-7 rounded-[5px] bg-conflict px-2.5 text-xs/4 font-medium text-accent-ink transition-colors duration-150 hover:bg-conflict-hover"
        >
          {conflict.deletedOnDisk ? "Recreate with local edits" : "Keep local edits"}
        </button>
      </div>
    </div>
  );
}

interface StaleProposalConflictBannerProps {
  conflict: StaleProposalConflict;
  busy: boolean;
  onKeepMyEdits: () => void;
  onOverwriteWithProposal: () => void;
}

export function StaleProposalConflictBanner({
  conflict,
  busy,
  onKeepMyEdits,
  onOverwriteWithProposal,
}: StaleProposalConflictBannerProps) {
  const deletedOnDisk =
    conflict.conflictReason === "hash_mismatch" && conflict.currentHash === null;

  let title = "Proposal conflict — file changed since proposal was created";
  let description = deletedOnDisk
    ? "The file was removed on disk after this proposal was staged."
    : "Your current content no longer matches the proposal base hash. Choose whether to keep your edits or overwrite with the proposal.";
  let rejectLabel = "Keep my edits";

  if (conflict.conflictReason === "already_exists") {
    title = "Proposal conflict — destination already exists";
    description = conflict.canForceOverwrite
      ? "A file was created at this path after this proposal was staged. Choose whether to keep the existing file or overwrite it with the proposal."
      : "An entry already exists at the destination path. To avoid overwriting anything, reject this proposal or clear the destination first.";
    rejectLabel = conflict.canForceOverwrite ? "Keep existing file" : "Reject proposal";
  } else if (conflict.conflictReason === "source_missing") {
    title = "Proposal conflict — source no longer exists";
    description =
      "The file or folder targeted by this proposal was moved or deleted before you accepted it.";
    rejectLabel = "Reject proposal";
  } else if (conflict.conflictReason === "external_conflict") {
    title = "Proposal conflict — active file has an unresolved external conflict";
    description =
      "Resolve the external disk conflict on the open file before applying this move or delete proposal.";
    rejectLabel = "Reject proposal";
  } else if (conflict.conflictReason === "type_mismatch") {
    title = "Proposal conflict — incompatible entry exists at this path";
    description =
      "A file or folder of a different type already exists along this path, so this proposal cannot be applied.";
    rejectLabel = "Reject proposal";
  }

  return (
    <div
      role="alert"
      className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-conflict-bg py-2.5 pr-4 pl-4 sm:pr-5 sm:pl-6"
    >
      <div className="h-5 w-0.5 shrink-0 rounded-[1px] bg-conflict" />

      <div className="min-w-0 grow">
        <div className="text-[13px]/4 font-medium text-conflict-title">{title}</div>
        <p className="mt-0.5 text-xs/4 text-conflict-text">{description}</p>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onKeepMyEdits}
          disabled={busy}
          className="h-7 rounded-[5px] border border-border-control bg-surface/60 px-2.5 text-xs/4 font-medium text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-sidebar hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          {rejectLabel}
        </button>
        {conflict.canForceOverwrite && (
          <button
            type="button"
            onClick={onOverwriteWithProposal}
            disabled={busy}
            className="h-7 rounded-[5px] bg-conflict px-2.5 text-xs/4 font-medium text-accent-ink transition-colors duration-150 hover:bg-conflict-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            Overwrite with proposal
          </button>
        )}
      </div>
    </div>
  );
}

interface AcceptAllNoticeBannerProps {
  notice: AcceptAllNotice;
  onSelectFile: (relPath: string) => void;
  onDismiss: () => void;
}

export function AcceptAllNoticeBanner({
  notice,
  onSelectFile,
  onDismiss,
}: AcceptAllNoticeBannerProps) {
  const acceptedText =
    notice.acceptedCount > 0
      ? `Accepted ${notice.acceptedCount} ${notice.acceptedCount === 1 ? "proposal" : "proposals"} · `
      : "";
  const conflictedCount = notice.conflictedPaths.length;
  const skippedDeleteCount = notice.skippedDeletePaths.length;

  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface-elevated py-2 pr-4 pl-4 text-xs/4 text-text-body sm:pl-6"
    >
      <span
        className={`size-1.5 shrink-0 rounded-full ${
          conflictedCount > 0 ? "bg-conflict" : "bg-danger"
        }`}
      />
      <span>
        {acceptedText}
        {conflictedCount > 0 && (
          <>
            {conflictedCount} conflicted {conflictedCount === 1 ? "item requires" : "items require"}{" "}
            review
            {skippedDeleteCount > 0 ? " · " : ":"}
          </>
        )}
        {skippedDeleteCount > 0 && (
          <>
            {skippedDeleteCount} delete{" "}
            {skippedDeleteCount === 1 ? "proposal requires" : "proposals require"} individual
            confirmation:
          </>
        )}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {notice.conflictedPaths.map((relPath) => (
          <button
            key={`conflict:${relPath}`}
            type="button"
            onClick={() => onSelectFile(relPath)}
            className="rounded border border-border-control bg-surface px-1.5 py-0.5 font-mono text-[11px] text-text-primary transition-colors duration-150 hover:border-conflict"
          >
            {relPath}
          </button>
        ))}
        {notice.skippedDeletePaths.map((relPath) => (
          <button
            key={`delete:${relPath}`}
            type="button"
            onClick={() => onSelectFile(relPath)}
            className="rounded border border-danger-border bg-danger-bg px-1.5 py-0.5 font-mono text-[11px] text-danger-text transition-colors duration-150 hover:bg-danger-bg-hover"
          >
            {relPath}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notice"
        className="ml-auto rounded px-1.5 py-0.5 text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
      >
        ×
      </button>
    </div>
  );
}
