import { useEffect, useMemo, useState } from "react";
import Undo03Icon from "@hugeicons/core-free-icons/Undo03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ProposalHistorySummary } from "@shared/ipc";
import { splitRelativePath } from "@shared/quick-switcher";
import type { HistoryFilterScope } from "../types";
import {
  formatExactTimestamp,
  formatHistoryKindLabel,
  formatHistoryRevertTooltip,
  formatProposalOrigin,
  formatRelativeTime,
} from "../utils/file-tree";

interface ProposalHistoryPanelProps {
  entries: readonly ProposalHistorySummary[];
  activePath: string | null;
  selectedHistoryId: string | null;
  revertingHistoryId: string | null;
  onSelectEntry: (id: string) => void;
  onRevertEntry: (id: string) => void;
  onClearHistory: () => Promise<void>;
}

interface HistoryDateGroup {
  readonly key: string;
  readonly label: string;
  readonly entries: readonly ProposalHistorySummary[];
}

function getLocalDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function formatDayGroupLabel(isoTimestamp: string, nowMs: number): { key: string; label: string } {
  const parsedMs = Date.parse(isoTimestamp);
  if (Number.isNaN(parsedMs)) {
    return { key: "earlier", label: "Earlier" };
  }
  const entryDate = new Date(parsedMs);
  const today = new Date(nowMs);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);

  const entryKey = getLocalDayKey(entryDate);
  if (entryKey === getLocalDayKey(today)) {
    return { key: entryKey, label: "Today" };
  }
  if (entryKey === getLocalDayKey(yesterday)) {
    return { key: entryKey, label: "Yesterday" };
  }

  const sameYear = entryDate.getFullYear() === today.getFullYear();
  const label = entryDate.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return { key: entryKey, label };
}

function groupHistoryByDate(
  entries: readonly ProposalHistorySummary[],
  nowMs: number,
): HistoryDateGroup[] {
  const groups: Array<{
    readonly key: string;
    readonly label: string;
    entries: ProposalHistorySummary[];
  }> = [];

  for (const entry of entries) {
    const { key, label } = formatDayGroupLabel(entry.acceptedAt, nowMs);
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.entries.push(entry);
    } else {
      groups.push({ key, label, entries: [entry] });
    }
  }

  return groups;
}

export function ProposalHistoryPanel({
  entries,
  activePath,
  selectedHistoryId,
  revertingHistoryId,
  onSelectEntry,
  onRevertEntry,
  onClearHistory,
}: ProposalHistoryPanelProps) {
  const [scope, setScope] = useState<HistoryFilterScope>("all");
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => {
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    if (entries.length === 0) {
      setConfirmingClear(false);
    }
  }, [entries.length]);

  const effectiveScope: HistoryFilterScope =
    scope === "current-file" && activePath !== null ? "current-file" : "all";

  const filteredEntries = useMemo(() => {
    if (effectiveScope === "current-file" && activePath !== null) {
      return entries.filter((entry) => entry.path === activePath);
    }
    return entries;
  }, [entries, effectiveScope, activePath]);

  const groups = useMemo(
    () => groupHistoryByDate(filteredEntries, nowMs),
    [filteredEntries, nowMs],
  );

  const handleConfirmClear = async () => {
    if (clearing) {
      return;
    }
    setClearing(true);
    try {
      await onClearHistory();
      setConfirmingClear(false);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="flex min-h-0 grow flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border-subtle px-2.5 pt-2 pb-2">
        <div className="flex items-center justify-between gap-2">
          <div
            role="group"
            aria-label="History filter scope"
            className="inline-flex rounded-[5px] border border-border-control bg-surface-elevated p-0.5"
          >
            <button
              type="button"
              onClick={() => setScope("all")}
              aria-pressed={effectiveScope === "all"}
              className={
                effectiveScope === "all"
                  ? "rounded-[4px] bg-surface-selected px-2 py-0.5 text-[11px]/4 font-medium text-text-primary transition-colors duration-150"
                  : "rounded-[4px] px-2 py-0.5 text-[11px]/4 text-text-muted transition-colors duration-150 hover:text-text-secondary"
              }
            >
              All files
            </button>
            <button
              type="button"
              disabled={activePath === null}
              onClick={() => setScope("current-file")}
              aria-pressed={effectiveScope === "current-file"}
              title={
                activePath === null
                  ? "Open a file to filter history to the current file"
                  : `Show history for ${activePath}`
              }
              className={
                effectiveScope === "current-file"
                  ? "rounded-[4px] bg-surface-selected px-2 py-0.5 text-[11px]/4 font-medium text-text-primary transition-colors duration-150"
                  : "rounded-[4px] px-2 py-0.5 text-[11px]/4 text-text-muted transition-colors duration-150 hover:text-text-secondary disabled:cursor-not-allowed disabled:opacity-40"
              }
            >
              Current file
            </button>
          </div>

          {entries.length > 0 && !confirmingClear && (
            <button
              type="button"
              onClick={() => setConfirmingClear(true)}
              className="rounded-[4px] px-1.5 py-0.5 text-[11px]/4 text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
            >
              Clear
            </button>
          )}
        </div>

        {confirmingClear && (
          <div className="flex items-center justify-between gap-2 rounded-[5px] border border-border-control bg-surface-elevated px-2 py-1.5 text-[11px]/4">
            <span className="text-text-secondary">Clear all history?</span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={clearing}
                onClick={() => setConfirmingClear(false)}
                className="rounded-[4px] px-1.5 py-0.5 text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleConfirmClear()}
                className="rounded-[4px] bg-danger-bg px-1.5 py-0.5 font-medium text-danger-text transition-colors duration-150 hover:bg-danger-bg-hover disabled:opacity-50"
              >
                {clearing ? "Clearing…" : "Clear"}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="flex min-h-0 grow flex-col overflow-y-auto px-2 pt-1.5 pb-2">
        {entries.length === 0 ? (
          <div className="px-2.5 py-6 text-xs/5 text-text-muted">
            No agent edits yet. Changes made by connected AI agents will appear here.
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="px-2.5 py-6 text-xs/5 text-text-muted">
            No agent edits for this file.
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {groups.map((group) => (
              <section key={group.key} aria-label={group.label} className="flex flex-col gap-1">
                <div className="px-1.5 pt-1 pb-0.5 text-[10px]/3 font-medium tracking-wide text-text-muted uppercase">
                  {group.label}
                </div>
                {group.entries.map((entry) => {
                  const isSelected = selectedHistoryId === entry.id;
                  const isReverted = entry.revertedAt !== undefined;
                  const isReverting = revertingHistoryId === entry.id;
                  const { fileName, parentDir } = splitRelativePath(entry.path);
                  const kindLabels = formatHistoryKindLabel(entry.kind);
                  const origin = formatProposalOrigin(entry.source, entry.actor);
                  const relativeTime = formatRelativeTime(entry.acceptedAt, nowMs);
                  const revertTooltip = formatHistoryRevertTooltip(entry);
                  const showDiffCounts =
                    entry.kind === "edit" ||
                    entry.kind === "create_file" ||
                    entry.addedLines > 0 ||
                    entry.removedLines > 0;

                  return (
                    <div
                      key={entry.id}
                      className={
                        isSelected
                          ? "group relative flex w-full rounded-[5px] bg-surface-selected transition-colors duration-150"
                          : "group relative flex w-full rounded-[5px] transition-colors duration-150 hover:bg-surface-sidebar-hover"
                      }
                    >
                      <button
                        type="button"
                        onClick={() => onSelectEntry(entry.id)}
                        aria-current={isSelected ? "true" : undefined}
                        className="flex min-w-0 grow flex-col gap-1 rounded-[5px] px-2 py-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      >
                        <div
                          className={
                            !isReverted
                              ? "flex items-baseline justify-between gap-2 pr-7"
                              : "flex items-baseline justify-between gap-2"
                          }
                        >
                          <span className="min-w-0 truncate text-xs/4 font-medium text-text-primary">
                            {entry.kind === "create_folder" ? `${fileName}/` : fileName}
                          </span>
                          {relativeTime && (
                            <span className="shrink-0 text-[10px]/4 text-text-muted">
                              {relativeTime}
                            </span>
                          )}
                        </div>

                        {parentDir && (
                          <div className="truncate font-mono text-[10px]/3.5 text-text-muted">
                            {parentDir}/
                          </div>
                        )}

                        <p className="line-clamp-2 text-[11px]/4 break-words text-text-reason">
                          {entry.reason.trim() || "No reason provided."}
                        </p>

                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px]/3.5">
                          <span
                            className={
                              entry.kind === "create_file" || entry.kind === "create_folder"
                                ? "font-medium text-diff-add"
                                : entry.kind === "delete"
                                  ? "font-medium text-diff-remove"
                                  : "text-text-secondary"
                            }
                          >
                            {kindLabels.compact}
                          </span>
                          <span
                            title={origin.tooltip}
                            className="max-w-36 truncate rounded bg-surface-elevated px-1 py-px text-text-muted"
                          >
                            {origin.badge}
                          </span>
                          {showDiffCounts && (
                            <span className="flex items-center gap-1 font-mono">
                              <span className="text-diff-add">+{entry.addedLines}</span>
                              {entry.removedLines > 0 && (
                                <span className="text-diff-remove">−{entry.removedLines}</span>
                              )}
                            </span>
                          )}
                          {entry.forceOverwritten && (
                            <span
                              title="Accepted by force-overwriting a conflict"
                              className="rounded bg-conflict-bg px-1 py-px text-conflict-title"
                            >
                              Overwritten
                            </span>
                          )}
                          {isReverted && entry.revertedAt && (
                            <span
                              title={`Reverted ${formatExactTimestamp(entry.revertedAt)}`}
                              className="rounded bg-surface-elevated px-1 py-px text-text-muted"
                            >
                              Reverted
                            </span>
                          )}
                        </div>
                      </button>

                      {!isReverted && (
                        <button
                          type="button"
                          disabled={!entry.canRevert || revertingHistoryId !== null}
                          onClick={() => onRevertEntry(entry.id)}
                          aria-label={`${revertTooltip}: ${entry.path}`}
                          title={isReverting ? "Reverting…" : revertTooltip}
                          className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-[5px] text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <HugeiconsIcon icon={Undo03Icon} size={13} strokeWidth={1.7} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
