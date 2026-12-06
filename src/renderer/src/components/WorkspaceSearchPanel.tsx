import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type {
  PendingChange,
  WorkspaceSearchMatch,
  WorkspaceSearchMatchRange,
  WorkspaceSearchResult,
} from "@shared/ipc";
import type { StaleProposalConflict } from "../types";

const SEARCH_DEBOUNCE_MS = 150;
const SNIPPET_LEAD_THRESHOLD = 28;
const SNIPPET_LEAD_CONTEXT = 20;
const SNIPPET_MAX_CHARS = 160;

interface FileMatchGroup {
  readonly path: string;
  readonly fileName: string;
  readonly parentDir: string;
  readonly matches: readonly WorkspaceSearchMatch[];
}

interface WorkspaceSearchPanelProps {
  query: string;
  caseSensitive: boolean;
  focusRequestId: number;
  files: readonly string[];
  activePath: string | null;
  activeContentHash: string | null;
  proposalsByPath: ReadonlyMap<string, PendingChange>;
  staleConflicts: ReadonlyMap<string, StaleProposalConflict>;
  onQueryChange: (query: string) => void;
  onCaseSensitiveChange: (caseSensitive: boolean) => void;
  onSelectMatch: (path: string, line: number, range?: WorkspaceSearchMatchRange) => void;
  onError: (err: unknown) => void;
}

function splitRelativePath(relPath: string): { fileName: string; parentDir: string } {
  const slashIndex = relPath.lastIndexOf("/");
  if (slashIndex === -1) {
    return { fileName: relPath, parentDir: "" };
  }
  return {
    fileName: relPath.slice(slashIndex + 1),
    parentDir: relPath.slice(0, slashIndex),
  };
}

function groupMatchesByFile(matches: readonly WorkspaceSearchMatch[]): FileMatchGroup[] {
  const groups: FileMatchGroup[] = [];
  let current: {
    path: string;
    fileName: string;
    parentDir: string;
    matches: WorkspaceSearchMatch[];
  } | null = null;

  for (const match of matches) {
    if (!current || current.path !== match.path) {
      const { fileName, parentDir } = splitRelativePath(match.path);
      current = {
        path: match.path,
        fileName,
        parentDir,
        matches: [match],
      };
      groups.push(current);
    } else {
      current.matches.push(match);
    }
  }

  return groups;
}

function HighlightedSnippet({
  snippet,
  ranges,
}: {
  snippet: string;
  ranges: readonly WorkspaceSearchMatchRange[];
}) {
  const leadingTrim = snippet.length - snippet.trimStart().length;
  const trimmed = snippet.slice(leadingTrim);

  if (trimmed.length === 0) {
    return <span className="text-text-faint">(empty line)</span>;
  }

  const shiftedRanges: Array<{ readonly start: number; readonly end: number }> = [];
  for (const range of ranges) {
    const start = Math.max(0, range.start - leadingTrim);
    const end = Math.min(trimmed.length, range.end - leadingTrim);
    if (end > start) {
      shiftedRanges.push({ start, end });
    }
  }

  const firstStart = shiftedRanges[0]?.start ?? 0;
  const windowStart =
    firstStart > SNIPPET_LEAD_THRESHOLD ? Math.max(0, firstStart - SNIPPET_LEAD_CONTEXT) : 0;
  const windowEnd = Math.min(trimmed.length, windowStart + SNIPPET_MAX_CHARS);
  const visibleText = trimmed.slice(windowStart, windowEnd);
  const hasLeadingEllipsis = windowStart > 0;
  const hasTrailingEllipsis = windowEnd < trimmed.length;

  const segments: Array<{ readonly text: string; readonly matched: boolean }> = [];
  let cursor = 0;

  for (const range of shiftedRanges) {
    const relStart = Math.max(0, range.start - windowStart);
    const relEnd = Math.min(visibleText.length, range.end - windowStart);
    if (relEnd <= relStart || relStart < cursor) {
      continue;
    }
    if (relStart > cursor) {
      segments.push({ text: visibleText.slice(cursor, relStart), matched: false });
    }
    segments.push({ text: visibleText.slice(relStart, relEnd), matched: true });
    cursor = relEnd;
  }

  if (cursor < visibleText.length) {
    segments.push({ text: visibleText.slice(cursor), matched: false });
  }

  return (
    <>
      {hasLeadingEllipsis && <span className="text-text-faint">…</span>}
      {segments.map((segment, index) =>
        segment.matched ? (
          <mark
            key={index}
            className="rounded-[2px] bg-accent/25 px-0 text-text-primary font-medium"
          >
            {segment.text}
          </mark>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
      {hasTrailingEllipsis && <span className="text-text-faint">…</span>}
    </>
  );
}

const EMPTY_RESULT: WorkspaceSearchResult = {
  matches: [],
  truncated: false,
  totalFilesMatched: 0,
};

export function WorkspaceSearchPanel({
  query,
  caseSensitive,
  focusRequestId,
  files,
  activePath,
  activeContentHash,
  proposalsByPath,
  staleConflicts,
  onQueryChange,
  onCaseSensitiveChange,
  onSelectMatch,
  onError,
}: WorkspaceSearchPanelProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestIdRef = useRef(0);
  const lastCaseSensitiveRef = useRef(caseSensitive);
  const hasSearchedOnceRef = useRef(false);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const [result, setResult] = useState<WorkspaceSearchResult>(EMPTY_RESULT);
  const [searching, setSearching] = useState(false);
  const [hasCompletedSearch, setHasCompletedSearch] = useState(false);
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(() => new Set());
  const [selectedMatchKey, setSelectedMatchKey] = useState<string | null>(null);

  const groups = useMemo(() => groupMatchesByFile(result.matches), [result.matches]);

  const conflictedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const conflict of staleConflicts.values()) {
      set.add(conflict.path);
    }
    return set;
  }, [staleConflicts]);

  // Focus and select query text on mount and whenever Cmd/Ctrl+Shift+F is triggered.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) {
      return;
    }
    input.focus();
    input.select();
  }, [focusRequestId]);

  // Execute workspace search with ~150ms debounce on typing/file edits, or immediately on mount/toggle.
  useEffect(() => {
    const requestId = ++requestIdRef.current;

    if (query.length === 0) {
      setResult(EMPTY_RESULT);
      setSearching(false);
      setHasCompletedSearch(false);
      setSelectedMatchKey(null);
      hasSearchedOnceRef.current = false;
      lastCaseSensitiveRef.current = caseSensitive;
      return;
    }

    const immediate =
      !hasSearchedOnceRef.current || lastCaseSensitiveRef.current !== caseSensitive;
    lastCaseSensitiveRef.current = caseSensitive;

    const runSearch = () => {
      setSearching(true);
      void window.saphren.workspace
        .search(query, { caseSensitive })
        .then((nextResult) => {
          if (requestIdRef.current !== requestId) {
            return;
          }
          hasSearchedOnceRef.current = true;
          setResult(nextResult);
          setHasCompletedSearch(true);
          setSearching(false);
        })
        .catch((err) => {
          if (requestIdRef.current !== requestId) {
            return;
          }
          setSearching(false);
          onErrorRef.current(err);
        });
    };

    if (immediate) {
      runSearch();
      return;
    }

    const timerId = window.setTimeout(runSearch, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [query, caseSensitive, files, activePath, activeContentHash]);

  // Drop collapsed keys for files that are no longer in the current result set.
  useEffect(() => {
    setCollapsedPaths((prev) => {
      if (prev.size === 0) {
        return prev;
      }
      const visiblePaths = new Set(groups.map((group) => group.path));
      let changed = false;
      const next = new Set<string>();
      for (const path of prev) {
        if (visiblePaths.has(path)) {
          next.add(path);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [groups]);

  const toggleGroupCollapsed = (path: string) => {
    setCollapsedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const allCollapsed = groups.length > 0 && collapsedPaths.size === groups.length;

  const toggleCollapseAll = () => {
    if (allCollapsed) {
      setCollapsedPaths(new Set());
    } else {
      setCollapsedPaths(new Set(groups.map((group) => group.path)));
    }
  };

  const handleActivateMatch = (match: WorkspaceSearchMatch) => {
    setSelectedMatchKey(`${match.path}:${match.line}`);
    onSelectMatch(match.path, match.line, match.ranges[0]);
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && result.matches.length > 0) {
      event.preventDefault();
      handleActivateMatch(result.matches[0]!);
    }
  };

  const matchCountLabel = result.truncated
    ? `${result.matches.length}+ matches`
    : `${result.matches.length} ${result.matches.length === 1 ? "match" : "matches"}`;
  const fileCountLabel = `${result.totalFilesMatched} ${
    result.totalFilesMatched === 1 ? "file" : "files"
  }`;

  return (
    <div className="flex min-h-0 grow flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 px-2 pt-2.5 pb-2">
        <div className="flex h-8 items-center gap-1.5 rounded-[5px] border border-border-control bg-surface-elevated px-2 transition-colors duration-150 focus-within:border-accent/70">
          <span className="flex shrink-0 text-text-muted" aria-hidden="true">
            <HugeiconsIcon icon={Search01Icon} size={14} strokeWidth={1.6} />
          </span>
          <input
            ref={inputRef}
            type="text"
            aria-label="Search workspace text"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Search workspace…"
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 grow bg-transparent text-[13px]/4 text-text-primary placeholder:text-text-faint focus:outline-none"
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onQueryChange("");
                inputRef.current?.focus();
              }}
              title="Clear search"
              aria-label="Clear search"
              className="flex size-5 shrink-0 items-center justify-center rounded-[4px] text-xs text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
            >
              ×
            </button>
          )}
          <button
            type="button"
            aria-pressed={caseSensitive}
            onClick={() => onCaseSensitiveChange(!caseSensitive)}
            title={caseSensitive ? "Match case (on)" : "Match case (off)"}
            aria-label="Match case"
            className={
              caseSensitive
                ? "flex h-5 shrink-0 items-center justify-center rounded-[4px] border border-accent/50 bg-accent/20 px-1.5 font-mono text-[11px]/4 font-medium text-accent transition-colors duration-150"
                : "flex h-5 shrink-0 items-center justify-center rounded-[4px] border border-transparent px-1.5 font-mono text-[11px]/4 text-text-muted transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
            }
          >
            Aa
          </button>
        </div>

        {query.length > 0 && hasCompletedSearch && (
          <div className="flex items-center justify-between gap-2 px-1 text-[11px]/4 text-text-muted">
            <span className="truncate tabular-nums">
              {result.matches.length === 0
                ? "No matches"
                : `${matchCountLabel} in ${fileCountLabel}`}
            </span>
            {groups.length > 1 && (
              <button
                type="button"
                onClick={toggleCollapseAll}
                className="shrink-0 text-[11px]/4 text-text-muted transition-colors duration-150 hover:text-text-primary"
              >
                {allCollapsed ? "Expand all" : "Collapse all"}
              </button>
            )}
          </div>
        )}

        {query.length > 0 && result.truncated && (
          <div
            role="status"
            className="rounded-[5px] border border-border bg-surface-elevated/80 px-2 py-1.5 text-[11px]/4 text-text-secondary"
          >
            Showing first {result.matches.length} matches. Refine your query to narrow results.
          </div>
        )}
      </div>

      <div className="flex min-h-0 grow flex-col gap-1 overflow-y-auto px-2 pb-2">
        {query.length === 0 ? (
          <div className="px-2 py-4 text-xs/5 text-text-muted">
            Type to search across all Markdown notes in this workspace.
          </div>
        ) : searching && !hasCompletedSearch ? (
          <div className="px-2 py-4 text-xs/5 text-text-muted">Searching…</div>
        ) : groups.length === 0 ? (
          <div className="px-2 py-4 text-xs/5 text-text-muted">No matches found.</div>
        ) : (
          groups.map((group) => {
            const isCollapsed = collapsedPaths.has(group.path);
            const hasPending = proposalsByPath.has(group.path);
            const hasConflict = conflictedPaths.has(group.path);

            return (
              <div key={group.path} className="flex flex-col">
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  onClick={() => toggleGroupCollapsed(group.path)}
                  title={group.path}
                  className="flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] px-1.5 text-left text-[13px]/4 text-text-primary transition-colors duration-150 hover:bg-surface-sidebar-hover"
                >
                  <span className="flex w-3 shrink-0 justify-center text-text-muted">
                    <svg
                      width="10"
                      height="10"
                      viewBox="0 0 16 16"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                      aria-hidden="true"
                    >
                      {isCollapsed ? (
                        <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.8" />
                      ) : (
                        <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.8" />
                      )}
                    </svg>
                  </span>
                  <span className="flex min-w-0 grow items-baseline gap-1.5 overflow-hidden">
                    <span className="shrink-0 truncate font-medium text-text-primary">
                      {group.fileName}
                    </span>
                    {group.parentDir && (
                      <span className="min-w-0 truncate text-[11px]/4 text-text-muted">
                        {group.parentDir}
                      </span>
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {hasConflict && (
                      <span
                        title="Proposal conflict"
                        className="size-1.5 shrink-0 rounded-full bg-conflict"
                      />
                    )}
                    {hasPending && (
                      <span
                        title={hasConflict ? "Pending proposal (conflict)" : "Pending proposal"}
                        className="size-1.5 shrink-0 rounded-full bg-accent"
                      />
                    )}
                    <span className="text-[11px]/4 text-text-muted tabular-nums">
                      {group.matches.length}
                    </span>
                  </span>
                </button>

                {!isCollapsed && (
                  <div className="flex flex-col gap-px pl-2">
                    {group.matches.map((match) => {
                      const matchKey = `${match.path}:${match.line}`;
                      const isActiveMatch =
                        selectedMatchKey === matchKey && activePath === match.path;

                      return (
                        <button
                          key={matchKey}
                          type="button"
                          onClick={() => handleActivateMatch(match)}
                          title={`${match.path}:${match.line}`}
                          className={
                            isActiveMatch
                              ? "flex w-full items-baseline gap-2 rounded-[5px] bg-surface-selected px-2 py-1 text-left text-xs/4 text-text-primary"
                              : "flex w-full items-baseline gap-2 rounded-[5px] px-2 py-1 text-left text-xs/4 text-text-secondary transition-colors duration-150 hover:bg-surface-sidebar-hover hover:text-text-primary"
                          }
                        >
                          <span className="w-7 shrink-0 text-right font-mono text-[11px]/4 text-text-faint tabular-nums">
                            {match.line}
                          </span>
                          <span className="min-w-0 grow truncate">
                            <HighlightedSnippet snippet={match.snippet} ranges={match.ranges} />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
