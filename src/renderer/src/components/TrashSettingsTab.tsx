import { useEffect, useMemo, useState } from "react";
import type {
  DeleteEntryKind,
  RestoreTrashEntryOptions,
  RestoreTrashEntryResult,
  TrashEntry,
} from "@shared/ipc";
import { splitRelativePath } from "@shared/quick-switcher";
import type { RestoreTrashItemOutcome } from "../hooks/useWorkspace";
import { formatExactTimestamp, formatRelativeTime, stripMdExtension } from "../utils/file-tree";
import { BoardSvg, FileDocSvg, FolderClosedSvg, SearchSvg, TrashSvg } from "./Icons";
import { Tooltip } from "./Tooltip";

interface TrashSettingsTabProps {
  readonly hasWorkspace: boolean;
  readonly items: readonly TrashEntry[];
  readonly loading: boolean;
  readonly onRefresh: () => Promise<void>;
  readonly onRestore: (
    id: string,
    options?: RestoreTrashEntryOptions,
  ) => Promise<RestoreTrashItemOutcome>;
  readonly onDeletePermanently: (id: string) => Promise<void>;
  readonly onEmptyTrash: () => Promise<void>;
  readonly onOpenRestoredFile: (relPath: string) => void;
}

type RestoreConflictState = Extract<RestoreTrashEntryResult, { readonly status: "conflict" }>;

interface RestoredNotice {
  readonly restoredPath: string;
  readonly kind: DeleteEntryKind;
  readonly renamed: boolean;
}

function formatFolderCount(fileCount: number, folderCount: number): string {
  const parts: string[] = [];
  if (fileCount > 0) {
    parts.push(`${fileCount} ${fileCount === 1 ? "file" : "files"}`);
  }
  if (folderCount > 0) {
    parts.push(`${folderCount} ${folderCount === 1 ? "folder" : "folders"}`);
  }
  return parts.length > 0 ? parts.join(", ") : "Empty folder";
}

function getEntryDisplayName(entry: TrashEntry): string {
  const { fileName } = splitRelativePath(entry.originalPath);
  return entry.kind === "file" ? stripMdExtension(fileName) : fileName;
}

function EntryIcon({ entry }: { readonly entry: TrashEntry }) {
  if (entry.kind === "folder") {
    return <FolderClosedSvg size={15} strokeWidth={1.6} />;
  }
  if (entry.fileKind === "board") {
    return <BoardSvg size={15} strokeWidth={1.6} />;
  }
  return <FileDocSvg size={15} strokeWidth={1.6} />;
}

export function TrashSettingsTab({
  hasWorkspace,
  items,
  loading,
  onRefresh,
  onRestore,
  onDeletePermanently,
  onEmptyTrash,
  onOpenRestoredFile,
}: TrashSettingsTabProps) {
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const [conflict, setConflict] = useState<RestoreConflictState | null>(null);
  const [restoredNotice, setRestoredNotice] = useState<RestoredNotice | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (hasWorkspace) {
      void onRefresh();
    }
  }, [hasWorkspace, onRefresh]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => {
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    if (items.length === 0) {
      setConfirmEmpty(false);
      setConfirmDeleteId(null);
      setConflict(null);
    }
  }, [items.length]);

  const trimmedQuery = query.trim().toLowerCase();
  const visibleItems = useMemo(() => {
    if (trimmedQuery.length === 0) {
      return items;
    }
    return items.filter((entry) => {
      const displayName = getEntryDisplayName(entry).toLowerCase();
      return (
        displayName.includes(trimmedQuery) ||
        entry.originalPath.toLowerCase().includes(trimmedQuery)
      );
    });
  }, [items, trimmedQuery]);

  const handleRestore = async (id: string, options?: RestoreTrashEntryOptions) => {
    if (busyId !== null || emptying) {
      return;
    }
    setBusyId(id);
    setConfirmDeleteId(null);
    setConfirmEmpty(false);
    setActionError(null);
    setRestoredNotice(null);
    try {
      const outcome = await onRestore(id, options);
      if (!outcome.ok) {
        setActionError(outcome.error);
        return;
      }
      if (outcome.result.status === "conflict") {
        setConflict(outcome.result);
        return;
      }
      setConflict((prev) => (prev && prev.entry.id === id ? null : prev));
      setRestoredNotice({
        restoredPath: outcome.result.restoredPath,
        kind: outcome.result.kind,
        renamed: outcome.result.restoredPath !== outcome.result.originalPath,
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeletePermanently = async (id: string) => {
    if (busyId !== null || emptying) {
      return;
    }
    setBusyId(id);
    setActionError(null);
    setRestoredNotice(null);
    try {
      await onDeletePermanently(id);
      setConfirmDeleteId((current) => (current === id ? null : current));
      setConflict((prev) => (prev && prev.entry.id === id ? null : prev));
    } finally {
      setBusyId(null);
    }
  };

  const handleEmptyTrash = async () => {
    if (emptying || busyId !== null) {
      return;
    }
    setEmptying(true);
    setActionError(null);
    setRestoredNotice(null);
    try {
      await onEmptyTrash();
      setConfirmEmpty(false);
      setConfirmDeleteId(null);
      setConflict(null);
    } finally {
      setEmptying(false);
    }
  };

  const isBusy = busyId !== null || emptying;

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="text-[15px]/6 font-medium tracking-[-0.01em] text-text-primary">
            Trash
          </h3>
          <p className="text-[13px]/5 text-text-secondary">
            Deleted notes, boards, and folders can be restored for up to 30 days.
          </p>
        </div>

        {hasWorkspace && items.length > 0 && (
          <div className="flex shrink-0 items-center gap-2 pt-0.5">
            {confirmEmpty ? (
              <>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setConfirmEmpty(false)}
                  className="h-7.5 rounded-[6px] border border-border-control bg-surface-sidebar px-2.5 text-xs/4 font-medium text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleEmptyTrash()}
                  className="h-7.5 rounded-[6px] border border-danger-border bg-danger-bg px-2.5 text-xs/4 font-medium text-danger-text transition-colors duration-150 hover:bg-danger-bg-hover disabled:opacity-50"
                >
                  {emptying ? "Emptying…" : "Confirm empty"}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setConfirmDeleteId(null);
                  setConfirmEmpty(true);
                }}
                className="h-7.5 rounded-[6px] border border-border-control bg-surface-sidebar px-3 text-xs/4 font-medium text-text-secondary transition-colors duration-150 hover:border-danger-border hover:bg-danger-bg hover:text-danger-text disabled:opacity-50"
              >
                Empty trash
              </button>
            )}
          </div>
        )}
      </div>

      {/* Inline feedback */}
      {restoredNotice && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 border-y border-border py-2 text-xs/4.5 text-text-secondary"
        >
          <span className="min-w-0 truncate">
            {restoredNotice.renamed ? "Restored copy to " : "Restored "}
            <span className="font-mono text-text-primary">{restoredNotice.restoredPath}</span>
          </span>
          <div className="flex shrink-0 items-center gap-2">
            {restoredNotice.kind === "file" && (
              <button
                type="button"
                onClick={() => onOpenRestoredFile(restoredNotice.restoredPath)}
                className="font-medium text-accent transition-colors duration-150 hover:text-accent-hover"
              >
                Open
              </button>
            )}
            <button
              type="button"
              onClick={() => setRestoredNotice(null)}
              aria-label="Dismiss notice"
              className="text-text-muted transition-colors duration-150 hover:text-text-primary"
            >
              ×
            </button>
          </div>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-danger-border bg-danger-bg px-3 py-2 text-xs/4.5 text-danger-text"
        >
          <span className="min-w-0">{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
            className="shrink-0 transition-opacity duration-150 hover:opacity-80"
          >
            ×
          </button>
        </div>
      )}

      {/* Body */}
      {!hasWorkspace ? (
        <div className="flex flex-col items-center justify-center gap-1.5 border-t border-border py-14 text-center">
          <p className="text-[13.5px]/5 font-medium text-text-primary">No workspace open</p>
          <p className="max-w-xs text-xs/5 text-text-muted">
            Open a workspace to view and restore its recently deleted files.
          </p>
        </div>
      ) : loading && items.length === 0 ? (
        <div className="flex items-center justify-center border-t border-border py-14 text-xs/5 text-text-muted">
          Loading deleted items…
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 border-t border-border py-14 text-center">
          <span className="text-text-muted">
            <TrashSvg size={20} strokeWidth={1.5} />
          </span>
          <p className="text-[13.5px]/5 font-medium text-text-primary">Trash is empty</p>
          <p className="max-w-xs text-xs/5 text-text-muted">
            Files and folders you delete in this workspace will appear here so you can restore them.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Filter bar */}
          <div className="relative flex items-center">
            <span className="pointer-events-none absolute left-2.5 text-text-muted">
              <SearchSvg size={14} strokeWidth={1.6} />
            </span>
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter deleted items…"
              aria-label="Filter deleted items"
              className="h-8 w-full rounded-[6px] border border-border-control bg-surface py-1 pr-7 pl-8 text-[13px]/5 text-text-primary placeholder:text-text-muted focus:border-accent focus:outline-none"
            />
            {query.length > 0 && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear filter"
                className="absolute right-2 flex size-5 items-center justify-center rounded text-text-muted transition-colors duration-150 hover:text-text-primary"
              >
                ×
              </button>
            )}
          </div>

          {visibleItems.length === 0 ? (
            <div className="border-t border-border py-10 text-center text-xs/5 text-text-muted">
              No deleted items match &ldquo;{query.trim()}&rdquo;.
            </div>
          ) : (
            <ul className="divide-y divide-border border-y border-border">
              {visibleItems.map((entry) => {
                const { parentDir } = splitRelativePath(entry.originalPath);
                const displayName = getEntryDisplayName(entry);
                const relativeTime = formatRelativeTime(entry.deletedAt, nowMs);
                const exactTimestamp = formatExactTimestamp(entry.deletedAt);
                const isRowBusy = busyId === entry.id;
                const isConfirmingDelete = confirmDeleteId === entry.id;
                const rowConflict = conflict && conflict.entry.id === entry.id ? conflict : null;

                return (
                  <li key={entry.id} className="py-3">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <span className="mt-0.5 shrink-0 text-text-muted">
                          <EntryIcon entry={entry} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              title={entry.originalPath}
                              className="truncate text-[13.5px]/5 font-medium text-text-primary"
                            >
                              {displayName}
                            </span>
                            {entry.kind === "file" && entry.fileKind === "board" && (
                              <span className="shrink-0 text-xs/4 text-text-muted">Board</span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs/4 text-text-muted">
                            {parentDir.length > 0 && (
                              <span title={parentDir} className="max-w-full truncate font-mono text-[11.5px]/4">
                                {parentDir}
                              </span>
                            )}
                            {entry.kind === "folder" && entry.folderSummary && (
                              <span>
                                {formatFolderCount(
                                  entry.folderSummary.fileCount,
                                  entry.folderSummary.folderCount,
                                )}
                              </span>
                            )}
                            <span title={exactTimestamp}>Deleted {relativeTime}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {isConfirmingDelete ? (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteId(null)}
                              className="h-7 rounded-[6px] border border-border-control bg-surface-sidebar px-2.5 text-xs/4 font-medium text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary disabled:opacity-50"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeletePermanently(entry.id)}
                              className="h-7 rounded-[6px] border border-danger-border bg-danger-bg px-2.5 text-xs/4 font-medium text-danger-text transition-colors duration-150 hover:bg-danger-bg-hover disabled:opacity-50"
                            >
                              {isRowBusy ? "Deleting…" : "Delete forever"}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRestore(entry.id)}
                              className="h-7 rounded-[6px] border border-border-control bg-surface-sidebar px-2.5 text-xs/4 font-medium text-text-primary transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-sidebar-hover disabled:opacity-50"
                            >
                              {isRowBusy ? "Restoring…" : "Restore"}
                            </button>
                            <Tooltip label="Delete permanently" disabled={isBusy}>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setConfirmEmpty(false);
                                  setConfirmDeleteId(entry.id);
                                }}
                                aria-label={`Delete ${displayName} permanently`}
                                className="flex size-7 items-center justify-center rounded-[6px] text-text-muted transition-colors duration-150 hover:bg-danger-bg hover:text-danger-text disabled:opacity-50"
                              >
                                <TrashSvg size={14} strokeWidth={1.6} />
                              </button>
                            </Tooltip>
                          </>
                        )}
                      </div>
                    </div>

                    {rowConflict && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-2.5 pl-6 text-xs/4.5">
                        {rowConflict.reason === "already_exists" && rowConflict.suggestedPath ? (
                          <>
                            <span className="min-w-0 text-conflict-text">
                              <span className="font-mono text-text-primary">
                                {rowConflict.entry.originalPath}
                              </span>{" "}
                              already exists.
                            </span>
                            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  void handleRestore(entry.id, { onConflict: "rename" })
                                }
                                className="h-7 rounded-[6px] border border-border-control bg-surface-sidebar px-2.5 text-xs/4 font-medium text-text-primary transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-sidebar-hover disabled:opacity-50"
                              >
                                Restore as{" "}
                                {splitRelativePath(rowConflict.suggestedPath).fileName}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConflict(null)}
                                className="h-7 rounded-[6px] px-2 text-xs/4 text-text-secondary transition-colors duration-150 hover:text-text-primary disabled:opacity-50"
                              >
                                Cancel
                              </button>
                            </div>
                          </>
                        ) : (
                          <>
                            <span className="min-w-0 text-danger-text">
                              Cannot restore because a file exists along{" "}
                              <span className="font-mono">{rowConflict.entry.originalPath}</span>.
                            </span>
                            <button
                              type="button"
                              onClick={() => setConflict(null)}
                              className="h-7 shrink-0 rounded-[6px] px-2 text-xs/4 text-text-secondary transition-colors duration-150 hover:text-text-primary"
                            >
                              Dismiss
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
