import { useEffect, useMemo, useState } from "react";
import type { PendingChange } from "@shared/ipc";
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
  const headingLabel = isEdit
    ? "Proposed edit"
    : isNewFile
      ? "Proposed new file"
      : "Proposed new folder";

  return (
    <section
      aria-label="Pending proposal"
      className="flex shrink-0 flex-col border-b border-border bg-surface"
    >
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-3 py-2 pr-4 pl-4 sm:pr-5 sm:pl-6">
        <div
          className={
            hasStaleConflict
              ? "h-5 w-0.5 shrink-0 rounded-[1px] bg-conflict"
              : "h-5 w-0.5 shrink-0 rounded-[1px] bg-accent"
          }
        />

        <div className="flex min-w-0 grow items-baseline gap-2">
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
        </div>
      </div>

      <div className="flex items-start gap-3 pr-4 pb-3.5 pl-7 sm:pr-5 sm:pl-9.5">
        <span className="w-13 shrink-0 text-xs/5 font-medium text-text-muted">Reason</span>
        <p className="max-w-180 text-[13px]/5 break-words whitespace-pre-wrap text-text-reason">
          {proposal.reason.trim() || "No reason provided."}
        </p>
      </div>
    </section>
  );
}
