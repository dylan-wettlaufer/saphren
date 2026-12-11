import { useEffect, useState } from "react";
import Undo03Icon from "@hugeicons/core-free-icons/Undo03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ProposalHistoryEntry } from "@shared/ipc";
import {
  formatExactTimestamp,
  formatHistoryKindLabel,
  formatHistoryRevertTooltip,
  formatProposalOrigin,
  formatRelativeTime,
} from "../utils/file-tree";

interface ProposalHistoryBannerProps {
  entry: ProposalHistoryEntry;
  fileExistsInWorkspace: boolean;
  reverting: boolean;
  onRevert: (id: string) => void;
  onOpenFile: (path: string) => void;
  onClose: () => void;
}

export function ProposalHistoryBanner({
  entry,
  fileExistsInWorkspace,
  reverting,
  onRevert,
  onOpenFile,
  onClose,
}: ProposalHistoryBannerProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => {
      window.clearInterval(interval);
    };
  }, [entry.id]);

  const kindLabels = formatHistoryKindLabel(entry.kind);
  const origin = formatProposalOrigin(entry.source, entry.actor);
  const relativeTime = formatRelativeTime(entry.acceptedAt, nowMs);
  const exactTimestamp = formatExactTimestamp(entry.acceptedAt);
  const isReverted = entry.revertedAt !== undefined;
  const revertTooltip = formatHistoryRevertTooltip(entry);
  const openTargetPath =
    entry.kind === "move" && isReverted && entry.previousPath ? entry.previousPath : entry.path;
  const supportsOpenFile =
    entry.kind === "edit" || entry.kind === "create_file" || entry.kind === "move";
  const showDiffCounts =
    entry.kind === "edit" ||
    entry.kind === "create_file" ||
    entry.addedLines > 0 ||
    entry.removedLines > 0;

  return (
    <section
      aria-label="Accepted proposal history entry"
      className="flex shrink-0 flex-col border-b border-border bg-surface"
    >
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-3 py-2 pr-4 pl-4 sm:pr-5 sm:pl-6">
        <div
          className={
            entry.forceOverwritten
              ? "h-5 w-0.5 shrink-0 rounded-[1px] bg-conflict"
              : "h-5 w-0.5 shrink-0 rounded-[1px] bg-border-control-hover"
          }
        />

        <div className="flex min-w-0 grow flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-[13px]/4 font-medium text-text-primary">{kindLabels.heading}</span>
          <span
            title={origin.tooltip}
            className="rounded bg-surface-elevated px-1.5 py-0.5 text-[11px]/3.5 text-text-secondary"
          >
            {origin.badge}
          </span>
          {relativeTime && (
            <span title={`Accepted ${exactTimestamp}`} className="text-[13px]/4 text-text-muted">
              · {relativeTime}
            </span>
          )}
          {showDiffCounts && (
            <>
              <span className="font-mono text-xs/4 text-diff-add">+{entry.addedLines}</span>
              {entry.removedLines > 0 && (
                <span className="font-mono text-xs/4 text-diff-remove">−{entry.removedLines}</span>
              )}
            </>
          )}
          {entry.forceOverwritten && (
            <span
              title="Accepted by force-overwriting a conflict"
              className="rounded bg-conflict-bg px-1.5 py-0.5 text-[11px]/3.5 font-medium text-conflict-title"
            >
              Force-overwritten
            </span>
          )}
          {isReverted && entry.revertedAt && (
            <span
              title={`Reverted ${formatExactTimestamp(entry.revertedAt)}`}
              className="rounded bg-surface-elevated px-1.5 py-0.5 text-[11px]/3.5 text-text-muted"
            >
              Reverted
            </span>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {!isReverted && (
            <button
              type="button"
              disabled={!entry.canRevert || reverting}
              onClick={() => onRevert(entry.id)}
              title={reverting ? "Reverting…" : revertTooltip}
              className="flex h-7 items-center gap-1.5 rounded-[5px] border border-border-control px-2.5 text-xs/4 text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-45"
            >
              <HugeiconsIcon icon={Undo03Icon} size={13} strokeWidth={1.7} />
              <span>{reverting ? "Reverting…" : "Revert"}</span>
            </button>
          )}
          {supportsOpenFile && (
            <button
              type="button"
              disabled={!fileExistsInWorkspace}
              onClick={() => onOpenFile(openTargetPath)}
              title={
                fileExistsInWorkspace
                  ? `Open ${openTargetPath}`
                  : "File no longer exists in workspace"
              }
              className="flex h-7 items-center rounded-[5px] border border-border-control px-2.5 text-xs/4 text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-45"
            >
              Open file
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="flex h-7 items-center gap-2 rounded-[5px] border border-border-control px-2.5 text-xs/4 text-text-secondary transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover hover:text-text-primary"
          >
            <span>Close</span>
            <kbd className="hidden font-mono text-[11px]/4 text-text-muted sm:inline">Esc</kbd>
          </button>
        </div>
      </div>

      <div className="flex items-start gap-3 pr-4 pb-3.5 pl-7 sm:pr-5 sm:pl-9.5">
        <span className="w-13 shrink-0 text-xs/5 font-medium text-text-muted">Reason</span>
        <div className="flex min-w-0 flex-col gap-1">
          <p className="max-w-180 text-[13px]/5 break-words whitespace-pre-wrap text-text-reason">
            {entry.reason.trim() || "No reason provided."}
          </p>
          {entry.previousPath && (
            <p className="font-mono text-xs/4 text-text-muted">
              Previous path: {entry.previousPath}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
