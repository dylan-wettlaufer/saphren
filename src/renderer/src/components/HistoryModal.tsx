import { useEffect, useMemo, useRef, useState } from "react";
import Undo03Icon from "@hugeicons/core-free-icons/Undo03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ProposalHistoryEntry, ProposalHistorySummary } from "@shared/ipc";
import { splitRelativePath } from "@shared/quick-switcher";
import type { HistoryFilterScope } from "../types";
import {
  formatExactTimestamp,
  formatHistoryKindLabel,
  formatHistoryRevertTooltip,
  formatProposalOrigin,
  formatRelativeTime,
  stripMdExtension,
} from "../utils/file-tree";
import { DiffView } from "./DiffView";
import { HistoryClockSvg } from "./Icons";
import { Tooltip } from "./Tooltip";

interface HistoryModalProps {
  entries: readonly ProposalHistorySummary[];
  files: readonly string[];
  folders: readonly string[];
  activePath: string | null;
  selectedHistoryId: string | null;
  selectedHistoryEntry: ProposalHistoryEntry | null;
  historyLoading: boolean;
  revertingHistoryId: string | null;
  hasConflictDialogOpen: boolean;
  onSelectEntry: (id: string) => void;
  onRevertEntry: (id: string) => void;
  onOpenFile: (relPath: string) => void;
  onClearHistory: () => Promise<void>;
  onClose: () => void;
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

function CloseIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4 4l8 8M12 4l-8 8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function HistoryModal({
  entries,
  files,
  folders,
  activePath,
  selectedHistoryId,
  selectedHistoryEntry,
  historyLoading,
  revertingHistoryId,
  hasConflictDialogOpen,
  onSelectEntry,
  onRevertEntry,
  onOpenFile,
  onClearHistory,
  onClose,
}: HistoryModalProps) {
  const [scope, setScope] = useState<HistoryFilterScope>("all");
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const onSelectEntryRef = useRef(onSelectEntry);
  onSelectEntryRef.current = onSelectEntry;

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

  const filteredEntryIds = useMemo(
    () => new Set(filteredEntries.map((entry) => entry.id)),
    [filteredEntries],
  );

  // Auto-select the newest visible entry so the right pane opens ready for inspection.
  useEffect(() => {
    if (filteredEntries.length === 0) {
      return;
    }
    if (selectedHistoryId && filteredEntryIds.has(selectedHistoryId)) {
      return;
    }
    onSelectEntryRef.current(filteredEntries[0]!.id);
  }, [filteredEntries, filteredEntryIds, selectedHistoryId]);

  // Keyboard navigation (Escape to close, Up/Down to step through entries).
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (hasConflictDialogOpen) {
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (
        (event.key === "ArrowDown" || event.key === "ArrowUp") &&
        filteredEntries.length > 0 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        const currentIndex = selectedHistoryId
          ? filteredEntries.findIndex((entry) => entry.id === selectedHistoryId)
          : -1;
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const nextIndex =
          currentIndex === -1
            ? 0
            : (currentIndex + delta + filteredEntries.length) % filteredEntries.length;
        onSelectEntryRef.current(filteredEntries[nextIndex]!.id);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [hasConflictDialogOpen, filteredEntries, selectedHistoryId, onClose]);

  const groups = useMemo(
    () => groupHistoryByDate(filteredEntries, nowMs),
    [filteredEntries, nowMs],
  );

  const visibleSelectedEntry =
    selectedHistoryEntry && filteredEntryIds.has(selectedHistoryEntry.id)
      ? selectedHistoryEntry
      : null;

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

  const renderDetailPane = () => {
    if (entries.length === 0) {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-8 text-center">
          <span className="flex size-9 items-center justify-center rounded-lg border border-border bg-surface-sidebar text-text-muted">
            <HistoryClockSvg size={18} strokeWidth={1.6} />
          </span>
          <p className="text-sm/5 font-medium text-text-primary">No edit history yet</p>
          <p className="max-w-xs text-xs/5 text-text-muted">
            Changes applied by connected AI agents will appear here so you can inspect diffs and
            revert them.
          </p>
        </div>
      );
    }

    if (filteredEntries.length === 0) {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-8 text-center">
          <p className="text-sm/5 font-medium text-text-primary">No edits for this file</p>
          <p className="max-w-xs text-xs/5 text-text-muted">
            Switch to All files on the left to inspect edits across the workspace.
          </p>
        </div>
      );
    }

    if (!visibleSelectedEntry) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center px-8 text-xs/5 text-text-muted">
          {historyLoading ? "Loading diff…" : "Select an edit from the left to inspect its diff."}
        </div>
      );
    }

    const entry = visibleSelectedEntry;
    const trimmedReason = entry.reason.trim();
    const kindLabels = formatHistoryKindLabel(entry.kind);
    const origin = formatProposalOrigin(entry.source, entry.actor);
    const relativeTime = formatRelativeTime(entry.acceptedAt, nowMs);
    const exactTimestamp = formatExactTimestamp(entry.acceptedAt);
    const isReverted = entry.revertedAt !== undefined;
    const isReverting = revertingHistoryId === entry.id;
    const revertTooltip = formatHistoryRevertTooltip(entry);
    const openTargetPath =
      entry.kind === "move" && isReverted && entry.previousPath ? entry.previousPath : entry.path;
    const fileExistsInWorkspace = files.includes(openTargetPath);
    const supportsOpenFile =
      entry.kind === "edit" || entry.kind === "create_file" || entry.kind === "move";
    const showDiffCounts =
      entry.kind === "edit" ||
      entry.kind === "create_file" ||
      entry.addedLines > 0 ||
      entry.removedLines > 0;

    return (
      <>
        {/* Entry inspection header */}
        <div className="flex shrink-0 flex-col gap-2 border-b border-border-subtle px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3 pr-8">
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="truncate font-mono text-[13px]/5 font-medium text-text-primary">
                  {entry.kind === "create_folder" ? `${entry.path}/` : entry.path}
                </span>
                <span className="text-xs/4 text-text-secondary">{kindLabels.compact}</span>
                <span
                  title={origin.tooltip}
                  className="rounded bg-surface-sidebar px-1.5 py-0.5 text-[11px]/3.5 text-text-secondary"
                >
                  {origin.badge}
                </span>
                {relativeTime && (
                  <span title={`Applied ${exactTimestamp}`} className="text-xs/4 text-text-muted">
                    · {relativeTime}
                  </span>
                )}
                {showDiffCounts && (
                  <span className="flex items-center gap-1 font-mono text-xs/4">
                    <span className="text-diff-add">+{entry.addedLines}</span>
                    {entry.removedLines > 0 && (
                      <span className="text-diff-remove">−{entry.removedLines}</span>
                    )}
                  </span>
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
                    className="rounded bg-surface-sidebar px-1.5 py-0.5 text-[11px]/3.5 text-text-muted"
                  >
                    Reverted
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {!isReverted && (
                <button
                  type="button"
                  disabled={!entry.canRevert || revertingHistoryId !== null}
                  onClick={() => onRevertEntry(entry.id)}
                  title={isReverting ? "Reverting…" : revertTooltip}
                  className="flex h-7 items-center gap-1.5 rounded-[6px] border border-border-control bg-surface-elevated px-2.5 text-xs/4 font-medium text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <HugeiconsIcon icon={Undo03Icon} size={13} strokeWidth={1.7} />
                  <span>{isReverting ? "Reverting…" : "Revert"}</span>
                </button>
              )}
              {supportsOpenFile && (
                <button
                  type="button"
                  disabled={!fileExistsInWorkspace}
                  onClick={() => {
                    onClose();
                    onOpenFile(openTargetPath);
                  }}
                  title={
                    fileExistsInWorkspace
                      ? `Open ${openTargetPath}`
                      : "File no longer exists in workspace"
                  }
                  className="flex h-7 items-center rounded-[6px] border border-border-control px-2.5 text-xs/4 text-text-body transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Open file
                </button>
              )}
            </div>
          </div>

          {(trimmedReason || entry.previousPath) && (
            <div className="flex min-w-0 flex-col gap-1">
              {trimmedReason && (
                <p className="text-xs/5 break-words whitespace-pre-wrap text-text-reason">
                  {trimmedReason}
                </p>
              )}
              {entry.previousPath && (
                <p className="font-mono text-[11px]/4 text-text-muted">
                  Previous path: {entry.previousPath}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Diff or structural operation summary */}
        {entry.kind === "create_folder" ? (
          <div
            aria-label="Created folder history preview"
            className="min-h-0 flex-1 overflow-y-auto bg-surface p-6"
          >
            <div className="flex max-w-[560px] flex-col gap-3 rounded-lg border border-border bg-surface-elevated p-5">
              <div className="flex items-center gap-2.5">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-[5px] bg-diff-add-bg font-mono text-sm font-medium text-diff-add">
                  +
                </span>
                <div className="min-w-0">
                  <div className="text-xs/4 font-medium text-text-muted">Created folder</div>
                  <div className="truncate font-mono text-sm/5 font-medium text-text-primary">
                    {entry.path}/
                  </div>
                </div>
              </div>
              <p className="text-xs/5 text-text-muted">
                {folders.includes(entry.path)
                  ? "This directory exists in the workspace."
                  : "This directory is no longer present at this path."}
              </p>
            </div>
          </div>
        ) : entry.kind === "move" ? (
          <div
            aria-label="Move history preview"
            className="min-h-0 flex-1 overflow-y-auto bg-surface p-6"
          >
            <div className="flex max-w-[560px] flex-col gap-3 rounded-lg border border-border bg-surface-elevated p-5">
              <div className="flex items-center gap-2.5">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-[5px] bg-accent/15 font-mono text-sm font-medium text-accent">
                  →
                </span>
                <div className="min-w-0">
                  <div className="text-xs/4 font-medium text-text-muted">Moved / renamed</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-sm/5">
                    {entry.previousPath && (
                      <>
                        <span className="text-text-secondary">{entry.previousPath}</span>
                        <span className="text-text-muted" aria-hidden="true">
                          →
                        </span>
                      </>
                    )}
                    <span className="font-medium text-text-primary">{entry.path}</span>
                  </div>
                </div>
              </div>
              <p className="text-xs/5 text-text-muted">
                {files.includes(entry.path) || folders.includes(entry.path)
                  ? "This entry currently exists at the destination path."
                  : "This entry is no longer present at the destination path."}
              </p>
            </div>
          </div>
        ) : entry.kind === "delete" && entry.diffLines.length === 0 ? (
          <div
            aria-label="Delete history preview"
            className="min-h-0 flex-1 overflow-y-auto bg-surface p-6"
          >
            <div className="flex max-w-[560px] flex-col gap-3 rounded-lg border border-border bg-surface-elevated p-5">
              <div className="flex items-center gap-2.5">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-[5px] bg-danger-bg font-mono text-sm font-medium text-danger">
                  ×
                </span>
                <div className="min-w-0">
                  <div className="text-xs/4 font-medium text-text-muted">Moved to OS Trash</div>
                  <div className="truncate font-mono text-sm/5 font-medium text-text-primary line-through decoration-danger/70">
                    {entry.path}
                  </div>
                </div>
              </div>
              <p className="text-xs/5 text-text-muted">
                This entry was moved to your system Trash.
              </p>
            </div>
          </div>
        ) : (
          <DiffView
            diffLines={entry.diffLines}
            isNewFile={entry.kind === "create_file" && entry.beforeContent === null}
            embedded
          />
        )}
      </>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="history-modal-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !hasConflictDialogOpen) {
          onClose();
        }
      }}
      className="fixed inset-0 z-40 flex items-center justify-center bg-surface-scrim p-4"
    >
      <div className="relative flex h-[min(740px,86vh)] w-full max-w-[1040px] flex-col overflow-hidden rounded-xl border border-border-control bg-surface-elevated shadow-2xl md:flex-row">
        {/* Desktop top-right close button */}
        <Tooltip label="Close" shortcut="Esc">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close history modal"
            className="absolute top-3 right-3 z-10 hidden size-7 items-center justify-center rounded-md text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary md:flex"
          >
            <CloseIcon />
          </button>
        </Tooltip>

        {/* Left history list pane */}
        <div className="flex max-h-[38vh] shrink-0 flex-col border-b border-border-subtle bg-surface-sidebar select-none md:max-h-none md:w-[320px] md:border-r md:border-b-0">
          <div className="flex shrink-0 flex-col gap-2.5 border-b border-border-subtle px-3.5 pt-3.5 pb-3">
            <div className="flex items-center justify-between gap-2">
              <h2
                id="history-modal-title"
                className="text-[15px]/6 font-semibold tracking-[-0.01em] text-text-primary"
              >
                History
              </h2>
              <div className="flex items-center gap-1">
                {entries.length > 0 && !confirmingClear && (
                  <button
                    type="button"
                    onClick={() => setConfirmingClear(true)}
                    className="rounded-[5px] px-2 py-0.5 text-[11px]/4 text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
                  >
                    Clear
                  </button>
                )}
                <Tooltip label="Close" shortcut="Esc">
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close history modal"
                    className="flex size-7 items-center justify-center rounded-md text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary md:hidden"
                  >
                    <CloseIcon />
                  </button>
                </Tooltip>
              </div>
            </div>

            <div
              role="group"
              aria-label="History filter scope"
              className="inline-flex w-fit rounded-[6px] border border-border-control bg-surface-elevated p-0.5"
            >
              <button
                type="button"
                onClick={() => setScope("all")}
                aria-pressed={effectiveScope === "all"}
                className={
                  effectiveScope === "all"
                    ? "rounded-[4px] bg-surface-selected px-2.5 py-0.5 text-[11px]/4 font-medium text-text-primary transition-colors duration-150"
                    : "rounded-[4px] px-2.5 py-0.5 text-[11px]/4 text-text-muted transition-colors duration-150 hover:text-text-secondary"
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
                    ? "rounded-[4px] bg-surface-selected px-2.5 py-0.5 text-[11px]/4 font-medium text-text-primary transition-colors duration-150"
                    : "rounded-[4px] px-2.5 py-0.5 text-[11px]/4 text-text-muted transition-colors duration-150 hover:text-text-secondary disabled:cursor-not-allowed disabled:opacity-40"
                }
              >
                Current file
              </button>
            </div>

            {confirmingClear && (
              <div className="flex items-center justify-between gap-2 rounded-[6px] border border-border-control bg-surface-elevated px-2.5 py-1.5 text-[11px]/4">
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

          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-2">
            {entries.length === 0 ? (
              <div className="px-2.5 py-6 text-xs/5 text-text-muted">
                No agent edits recorded yet.
              </div>
            ) : filteredEntries.length === 0 ? (
              <div className="px-2.5 py-6 text-xs/5 text-text-muted">
                No agent edits for this file.
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {groups.map((group) => (
                  <section
                    key={group.key}
                    aria-label={group.label}
                    className="flex flex-col gap-1"
                  >
                    <div className="px-2 pt-0.5 pb-0.5 text-[10px]/3 font-medium tracking-wide text-text-muted uppercase">
                      {group.label}
                    </div>
                    {group.entries.map((entry) => {
                      const isSelected = selectedHistoryId === entry.id;
                      const isReverted = entry.revertedAt !== undefined;
                      const { fileName, parentDir } = splitRelativePath(entry.path);
                      const displayName =
                        entry.kind === "create_folder"
                          ? `${fileName}/`
                          : stripMdExtension(fileName);
                      const kindLabels = formatHistoryKindLabel(entry.kind);
                      const relativeTime = formatRelativeTime(entry.acceptedAt, nowMs);
                      const showDiffCounts =
                        entry.kind === "edit" ||
                        entry.kind === "create_file" ||
                        entry.addedLines > 0 ||
                        entry.removedLines > 0;

                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => onSelectEntry(entry.id)}
                          aria-current={isSelected ? "true" : undefined}
                          className={
                            isSelected
                              ? "flex w-full flex-col gap-1 rounded-[7px] bg-surface-selected px-2.5 py-1.5 text-left transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none"
                              : "flex w-full flex-col gap-1 rounded-[7px] px-2.5 py-1.5 text-left transition-colors duration-150 hover:bg-surface-sidebar-hover focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none"
                          }
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span
                              title={entry.path}
                              className="flex min-w-0 items-baseline gap-1.5 overflow-hidden"
                            >
                              <span className="max-w-full shrink-0 truncate text-xs/4 font-medium text-text-primary">
                                {displayName}
                              </span>
                              {parentDir && (
                                <span className="min-w-0 truncate text-[10px]/4 text-text-muted">
                                  {parentDir}
                                </span>
                              )}
                            </span>
                            {relativeTime && (
                              <span className="shrink-0 text-[10px]/4 text-text-muted">
                                {relativeTime}
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px]/3.5">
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
                      );
                    })}
                  </section>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right diff & detail pane */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">{renderDetailPane()}</div>
      </div>
    </div>
  );
}
