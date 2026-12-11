import { useEffect, useMemo, useState } from "react";
import type { PendingChange } from "@shared/ipc";
import { splitRelativePath } from "@shared/quick-switcher";
import type { ProposalViewMode } from "../types";
import {
  countDiffChanges,
  formatProposalOrigin,
  formatRelativeTime,
  isMacPlatform,
} from "../utils/file-tree";

interface ProposalBannerProps {
  proposal: PendingChange;
  viewMode: ProposalViewMode;
  hasStaleConflict: boolean;
  busy: boolean;
  onToggleViewMode: (nextMode: ProposalViewMode) => void;
  onAccept: () => void;
  onReject: () => void;
}

function formatFolderCounts(fileCount: number, folderCount: number): string {
  const parts: string[] = [];
  if (fileCount > 0) {
    parts.push(`${fileCount} ${fileCount === 1 ? "file" : "files"}`);
  }
  if (folderCount > 0) {
    parts.push(`${folderCount} ${folderCount === 1 ? "subfolder" : "subfolders"}`);
  }
  return parts.length > 0 ? parts.join(", ") : "Empty folder";
}

export function ProposalBanner({
  proposal,
  viewMode,
  hasStaleConflict,
  busy,
  onToggleViewMode,
  onAccept,
  onReject,
}: ProposalBannerProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isMac = isMacPlatform();

  useEffect(() => {
    setNowMs(Date.now());
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 5_000);
    return () => {
      window.clearInterval(interval);
    };
  }, [proposal.id]);

  const { added, removed } = useMemo(
    () => countDiffChanges(proposal.diffLines),
    [proposal.diffLines],
  );
  const relativeTime = formatRelativeTime(proposal.createdAt, nowMs);
  const origin = formatProposalOrigin(proposal.source, proposal.actor);
  const isEdit = proposal.kind === "edit";
  const isNewFile = proposal.kind === "create_file";
  const isMove = proposal.kind === "move";
  const isDelete = proposal.kind === "delete";
  const isFolderTarget = proposal.entryKind === "folder";

  const isSameDirRename =
    isMove &&
    proposal.targetPath !== undefined &&
    splitRelativePath(proposal.path).parentDir ===
      splitRelativePath(proposal.targetPath).parentDir;

  const headingLabel = isEdit
    ? "Proposed edit"
    : isNewFile
      ? "Proposed new file"
      : isMove
        ? isSameDirRename
          ? isFolderTarget
            ? "Proposed rename folder"
            : "Proposed rename"
          : isFolderTarget
            ? "Proposed move folder"
            : "Proposed move"
        : isDelete
          ? isFolderTarget
            ? "Proposed delete folder"
            : "Proposed delete"
          : "Proposed new folder";

  const barColorClass = hasStaleConflict
    ? "bg-conflict"
    : isDelete
      ? "bg-danger"
      : "bg-accent";

  const missingParents = proposal.missingParents ?? [];
  const deleteSummary = proposal.deleteSummary;
  const hasNonEmptyFolderDelete =
    isDelete &&
    isFolderTarget &&
    deleteSummary !== undefined &&
    (deleteSummary.fileCount > 0 || deleteSummary.folderCount > 0);

  return (
    <section
      aria-label="Pending proposal"
      className="flex shrink-0 flex-col border-b border-border bg-surface"
    >
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-3 py-2 pr-4 pl-4 sm:pr-5 sm:pl-6">
        <div className={`h-5 w-0.5 shrink-0 rounded-[1px] ${barColorClass}`} />

        <div className="flex min-w-0 grow flex-wrap items-baseline gap-2">
          <span className="text-[13px]/4 font-medium text-text-primary">{headingLabel}</span>
          {origin.actorLabel && (
            <span title={origin.tooltip} className="truncate text-[13px]/4 text-text-secondary">
              · {origin.actorLabel}
            </span>
          )}
          {relativeTime && (
            <span className="shrink-0 text-[13px]/4 text-text-muted">· {relativeTime}</span>
          )}
          {isEdit && (
            <>
              <span className="font-mono text-xs/4 text-diff-add">+{added}</span>
              <span className="font-mono text-xs/4 text-diff-remove">−{removed}</span>
            </>
          )}
          {isNewFile && <span className="font-mono text-xs/4 text-diff-add">+{added}</span>}
          {isDelete && isFolderTarget && deleteSummary && (
            <span
              className={
                hasNonEmptyFolderDelete
                  ? "rounded bg-danger-bg px-1.5 py-0.5 text-[11px]/4 font-medium text-danger-text"
                  : "text-xs/4 text-text-muted"
              }
            >
              {formatFolderCounts(deleteSummary.fileCount, deleteSummary.folderCount)}
            </span>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {isEdit && (
            <button
              type="button"
              onClick={() => onToggleViewMode(viewMode === "diff" ? "edit" : "diff")}
              className="flex h-7 items-center gap-1.5 rounded-[5px] border border-border-control px-2.5 text-xs/4 text-text-secondary transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover hover:text-text-primary"
            >
              {viewMode === "diff" ? (
                <span>Edit file</span>
              ) : (
                <>
                  <span className="size-1.5 rounded-full bg-accent" />
                  <span>View diff</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onReject}
            disabled={busy}
            className="flex h-7 items-center gap-2 rounded-[5px] border border-border-control px-2.5 text-[13px]/4 text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span>Reject</span>
            {viewMode === "diff" && (
              <kbd className="hidden font-mono text-[11px]/4 text-text-muted sm:inline">
                {isMac ? "⌘⌫" : "Ctrl+⌫"}
              </kbd>
            )}
          </button>

          {isDelete ? (
            <button
              type="button"
              onClick={onAccept}
              disabled={busy}
              className="flex h-7 items-center gap-2 rounded-[5px] bg-danger px-2.5 text-[13px]/4 font-medium text-white transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>Delete (Move to Trash)</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onAccept}
              disabled={busy}
              className="flex h-7 items-center gap-2 rounded-[5px] bg-accent px-2.5 text-[13px]/4 font-medium text-accent-ink transition-colors duration-150 hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>Accept</span>
              {viewMode === "diff" && (
                <kbd className="hidden font-mono text-[11px]/4 font-medium text-accent-shortcut sm:inline">
                  {isMac ? "⌘↵" : "Ctrl+↵"}
                </kbd>
              )}
            </button>
          )}
        </div>
      </div>

      {isMove && proposal.targetPath && (
        <div className="flex flex-col gap-1 pr-4 pb-2.5 pl-7 sm:pr-5 sm:pl-9.5">
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs/5">
            <span className="rounded bg-surface-elevated px-1.5 py-0.5 text-text-secondary">
              {proposal.path}
              {isFolderTarget ? "/" : ""}
            </span>
            <span className="text-text-muted" aria-hidden="true">
              →
            </span>
            <span className="rounded bg-accent/15 px-1.5 py-0.5 font-medium text-text-primary">
              {proposal.targetPath}
              {isFolderTarget ? "/" : ""}
            </span>
          </div>
          {missingParents.length > 0 && (
            <p className="text-xs/4 text-text-muted">
              Will create missing{" "}
              {missingParents.length === 1 ? "parent folder" : "parent folders"}:{" "}
              <span className="font-mono text-text-secondary">
                {missingParents.map((dir) => `${dir}/`).join(", ")}
              </span>
            </p>
          )}
        </div>
      )}

      <div className="flex items-start gap-3 pr-4 pb-3.5 pl-7 sm:pr-5 sm:pl-9.5">
        <span className="w-13 shrink-0 text-xs/5 font-medium text-text-muted">Reason</span>
        <p className="max-w-180 text-[13px]/5 break-words whitespace-pre-wrap text-text-reason">
          {proposal.reason.trim() || "No reason provided."}
        </p>
      </div>
    </section>
  );
}
