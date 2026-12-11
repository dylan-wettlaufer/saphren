import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type {
  WorkspaceSearchMatch,
  WorkspaceSearchMatchRange,
  WorkspaceSearchResult,
} from "@shared/ipc";
import {
  rankQuickSwitcherFiles,
  splitRelativePath,
  type QuickSwitcherItem,
} from "@shared/quick-switcher";
import { stripMdExtension } from "../utils/file-tree";
import { FileDocSvg, SearchSvg } from "./Icons";

const SEARCH_DEBOUNCE_MS = 140;
const SNIPPET_LEAD_THRESHOLD = 44;
const SNIPPET_LEAD_CONTEXT = 28;
const SNIPPET_MAX_CHARS = 220;
const MAX_NOTE_MATCHES_WITH_CONTENT = 6;

interface FileMatchGroup {
  readonly path: string;
  readonly fileName: string;
  readonly parentDir: string;
  readonly matches: readonly WorkspaceSearchMatch[];
}

type SearchPaletteItem =
  | { readonly kind: "note"; readonly key: string; readonly item: QuickSwitcherItem }
  | { readonly kind: "match"; readonly key: string; readonly match: WorkspaceSearchMatch };

interface SearchModalProps {
  initialQuery: string;
  selectInitialQuery?: boolean;
  caseSensitive: boolean;
  files: readonly string[];
  recentFiles: readonly string[];
  activePath: string | null;
  activeContentHash: string | null;
  onQueryPersist: (query: string) => void;
  onCaseSensitiveChange: (caseSensitive: boolean) => void;
  onSelectFile: (relPath: string) => void;
  onSelectMatch: (path: string, line: number, range?: WorkspaceSearchMatchRange) => void;
  onError: (err: unknown) => void;
  onClose: () => void;
}

const EMPTY_RESULT: WorkspaceSearchResult = {
  matches: [],
  truncated: false,
  totalFilesMatched: 0,
};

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

function getInitialSelectedIndex(items: readonly SearchPaletteItem[], query: string): number {
  if (items.length === 0) {
    return 0;
  }
  if (query.trim().length === 0) {
    const firstOtherIndex = items.findIndex(
      (entry) => entry.kind === "note" && !entry.item.isActive,
    );
    if (firstOtherIndex !== -1) {
      return firstOtherIndex;
    }
  }
  return 0;
}

function HighlightedText({
  text,
  matches,
  highlightClassName,
}: {
  text: string;
  matches: readonly number[];
  highlightClassName: string;
}) {
  if (matches.length === 0) {
    return <>{text}</>;
  }

  const segments: Array<{ readonly text: string; readonly matched: boolean }> = [];
  let cursor = 0;

  let i = 0;
  while (i < matches.length) {
    const start = matches[i]!;
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), matched: false });
    }
    let end = start + 1;
    while (i + 1 < matches.length && matches[i + 1] === end) {
      end += 1;
      i += 1;
    }
    segments.push({ text: text.slice(start, end), matched: true });
    cursor = end;
    i += 1;
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), matched: false });
  }

  return (
    <>
      {segments.map((segment, index) =>
        segment.matched ? (
          <span key={index} className={highlightClassName}>
            {segment.text}
          </span>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}

function HighlightedFileName({
  fileName,
  matches,
}: {
  fileName: string;
  matches: readonly number[];
}) {
  if (!fileName.toLowerCase().endsWith(".md") || fileName.length <= 3) {
    return (
      <HighlightedText
        text={fileName}
        matches={matches}
        highlightClassName="font-medium text-accent"
      />
    );
  }

  const stemLength = fileName.length - 3;
  const stem = fileName.slice(0, stemLength);
  const stemMatches = matches.filter((idx) => idx < stemLength);

  return (
    <HighlightedText
      text={stem}
      matches={stemMatches}
      highlightClassName="font-medium text-accent"
    />
  );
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
            className="rounded-[2px] bg-accent/25 px-0 font-medium text-text-primary"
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

export function SearchModal({
  initialQuery,
  selectInitialQuery = false,
  caseSensitive,
  files,
  recentFiles,
  activePath,
  activeContentHash,
  onQueryPersist,
  onCaseSensitiveChange,
  onSelectFile,
  onSelectMatch,
  onError,
  onClose,
}: SearchModalProps) {
  const [query, setQuery] = useState(initialQuery);
  const [result, setResult] = useState<WorkspaceSearchResult>(EMPTY_RESULT);
  const [searching, setSearching] = useState(false);
  const [hasCompletedSearch, setHasCompletedSearch] = useState(false);
  const [rawSelectedIndex, setRawSelectedIndex] = useState<number | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const navSourceRef = useRef<"keyboard" | "pointer">("keyboard");
  const lastPointerRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const activatedResultRef = useRef(false);
  const requestIdRef = useRef(0);
  const lastCaseSensitiveRef = useRef(caseSensitive);
  const hasSearchedOnceRef = useRef(false);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const hasQuery = query.trim().length > 0;

  const allNoteResults = useMemo(
    () =>
      rankQuickSwitcherFiles({
        files,
        recentFiles,
        activePath,
        query,
      }),
    [files, recentFiles, activePath, query],
  );

  const contentGroups = useMemo(() => groupMatchesByFile(result.matches), [result.matches]);

  const visibleNoteResults = useMemo(() => {
    if (hasQuery && contentGroups.length > 0) {
      return allNoteResults.slice(0, MAX_NOTE_MATCHES_WITH_CONTENT);
    }
    return allNoteResults;
  }, [allNoteResults, hasQuery, contentGroups.length]);

  const selectableItems = useMemo<readonly SearchPaletteItem[]>(() => {
    const items: SearchPaletteItem[] = [];
    for (const item of visibleNoteResults) {
      items.push({ kind: "note", key: `note:${item.path}`, item });
    }
    if (hasQuery) {
      for (const group of contentGroups) {
        for (const match of group.matches) {
          items.push({
            kind: "match",
            key: `match:${match.path}:${match.line}`,
            match,
          });
        }
      }
    }
    return items;
  }, [visibleNoteResults, contentGroups, hasQuery]);

  const itemIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < selectableItems.length; i += 1) {
      map.set(selectableItems[i]!.key, i);
    }
    return map;
  }, [selectableItems]);

  const selectedIndex =
    selectableItems.length === 0
      ? 0
      : rawSelectedIndex === null
        ? getInitialSelectedIndex(selectableItems, query)
        : Math.min(rawSelectedIndex, selectableItems.length - 1);

  // Focus input on mount and restore previous focus if dismissed without selecting a result.
  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) {
      previousFocusRef.current = active;
    }
    const input = inputRef.current;
    if (input) {
      input.focus();
      if (selectInitialQuery && initialQuery.length > 0) {
        input.select();
      }
    }
    return () => {
      if (!activatedResultRef.current) {
        previousFocusRef.current?.focus();
      }
    };
    // Mount-only focus management.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Run full-text workspace search when query is non-empty.
  useEffect(() => {
    const requestId = ++requestIdRef.current;

    if (query.trim().length === 0) {
      setResult(EMPTY_RESULT);
      setSearching(false);
      setHasCompletedSearch(false);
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

  // Keep the keyboard-selected item visible without fighting mouse movement.
  useEffect(() => {
    if (navSourceRef.current !== "keyboard") {
      return;
    }
    itemRefs.current[selectedIndex]?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex, selectableItems]);

  // Handle Escape globally while the modal is open.
  useEffect(() => {
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleWindowKeyDown);
    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown);
    };
  }, [onClose]);

  const updateQuery = (next: string) => {
    navSourceRef.current = "keyboard";
    setQuery(next);
    setRawSelectedIndex(null);
    onQueryPersist(next);
  };

  const activateItemAtIndex = (index: number) => {
    const entry = selectableItems[index];
    if (!entry) {
      return;
    }
    activatedResultRef.current = true;
    onClose();
    if (entry.kind === "note") {
      onSelectFile(entry.item.path);
    } else {
      onSelectMatch(entry.match.path, entry.match.line, entry.match.ranges[0]);
    }
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (selectableItems.length > 0) {
        navSourceRef.current = "keyboard";
        setRawSelectedIndex((selectedIndex + 1) % selectableItems.length);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (selectableItems.length > 0) {
        navSourceRef.current = "keyboard";
        setRawSelectedIndex(
          (selectedIndex - 1 + selectableItems.length) % selectableItems.length,
        );
      }
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      activateItemAtIndex(selectedIndex);
    }
  };

  const handleRowPointerMove = (event: React.MouseEvent, index: number) => {
    const last = lastPointerRef.current;
    lastPointerRef.current = { x: event.clientX, y: event.clientY };
    // Ignore the initial synthetic mousemove when the modal opens under a stationary cursor.
    if (!last || (last.x === event.clientX && last.y === event.clientY)) {
      return;
    }
    if (selectedIndex !== index) {
      navSourceRef.current = "pointer";
      setRawSelectedIndex(index);
    }
  };

  const activeOptionId =
    selectableItems.length > 0 ? `search-modal-option-${selectedIndex}` : undefined;

  const matchCountLabel = result.truncated
    ? `${result.matches.length}+ matches`
    : `${result.matches.length} ${result.matches.length === 1 ? "match" : "matches"}`;
  const fileCountLabel = `${result.totalFilesMatched} ${
    result.totalFilesMatched === 1 ? "file" : "files"
  }`;

  const footerStatus = !hasQuery
    ? `${files.length} ${files.length === 1 ? "note" : "notes"}`
    : searching && !hasCompletedSearch
      ? "Searching notes…"
      : result.matches.length > 0
        ? `${matchCountLabel} in ${fileCountLabel}`
        : allNoteResults.length > 0
          ? `${allNoteResults.length} matching ${allNoteResults.length === 1 ? "note" : "notes"}`
          : "No matches";

  const renderNoteRow = (item: QuickSwitcherItem) => {
    const index = itemIndexByKey.get(`note:${item.path}`) ?? 0;
    const isHighlighted = index === selectedIndex;

    return (
      <button
        key={item.path}
        ref={(el) => {
          itemRefs.current[index] = el;
        }}
        id={`search-modal-option-${index}`}
        type="button"
        role="option"
        aria-selected={isHighlighted}
        onMouseMove={(event) => handleRowPointerMove(event, index)}
        onClick={() => activateItemAtIndex(index)}
        className={
          isHighlighted
            ? "flex h-9 w-full shrink-0 items-center justify-between gap-3 rounded-[7px] bg-surface-selected px-2.5 text-left text-[13.5px]/5 text-text-primary"
            : "flex h-9 w-full shrink-0 items-center justify-between gap-3 rounded-[7px] px-2.5 text-left text-[13.5px]/5 text-text-body transition-colors duration-100"
        }
      >
        <span className="flex min-w-0 grow items-center gap-2 overflow-hidden">
          <span
            className={
              isHighlighted
                ? "flex size-4 shrink-0 items-center justify-center text-text-primary"
                : "flex size-4 shrink-0 items-center justify-center text-text-muted"
            }
          >
            <FileDocSvg size={14} />
          </span>
          <span
            className={
              isHighlighted
                ? "max-w-[65%] shrink-0 truncate font-medium text-text-primary"
                : "max-w-[65%] shrink-0 truncate text-text-body"
            }
          >
            <HighlightedFileName fileName={item.fileName} matches={item.fileNameMatches} />
          </span>
          {item.parentDir && (
            <span className="min-w-0 truncate text-xs/4 text-text-muted">
              <HighlightedText
                text={item.parentDir}
                matches={item.parentDirMatches}
                highlightClassName="font-medium text-text-primary"
              />
            </span>
          )}
        </span>

        {item.isActive && <span className="shrink-0 text-[11px]/4 text-text-faint">Current</span>}
      </button>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search notes"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-40 flex items-start justify-center bg-surface-scrim px-4 pt-[14vh]"
    >
      <div className="flex w-full max-w-[560px] flex-col overflow-hidden rounded-xl border border-border-control bg-surface-elevated shadow-2xl">
        {/* Search input header */}
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4">
          <span className="flex shrink-0 text-text-muted" aria-hidden="true">
            <SearchSvg size={16} strokeWidth={1.7} />
          </span>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="Search notes and content"
            aria-expanded="true"
            aria-controls="search-modal-listbox"
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            value={query}
            onChange={(event) => updateQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Search notes and content…"
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 grow bg-transparent text-[15px]/6 text-text-primary placeholder:text-text-faint focus:outline-none"
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={() => {
                updateQuery("");
                inputRef.current?.focus();
              }}
              title="Clear search"
              aria-label="Clear search"
              className="flex size-6 shrink-0 items-center justify-center rounded-[5px] text-sm text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
            >
              ×
            </button>
          )}
          <button
            type="button"
            aria-pressed={caseSensitive}
            onClick={() => {
              onCaseSensitiveChange(!caseSensitive);
              inputRef.current?.focus();
            }}
            title={caseSensitive ? "Match case (on)" : "Match case (off)"}
            aria-label="Match case"
            className={
              caseSensitive
                ? "flex h-6 shrink-0 items-center justify-center rounded-[5px] border border-accent/50 bg-accent/15 px-1.5 font-mono text-[11px]/4 font-medium text-accent transition-colors duration-150"
                : "flex h-6 shrink-0 items-center justify-center rounded-[5px] border border-transparent px-1.5 font-mono text-[11px]/4 text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
            }
          >
            Aa
          </button>
        </div>

        {/* Unified results list */}
        <div
          id="search-modal-listbox"
          role="listbox"
          aria-label="Search results"
          className="flex max-h-[min(28rem,58vh)] flex-col overflow-y-auto p-1.5"
        >
          {!hasQuery ? (
            visibleNoteResults.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs/5 text-text-muted">
                No Markdown notes in this workspace yet.
              </div>
            ) : (
              <div className="flex flex-col gap-px">
                <div className="px-2.5 pt-1 pb-1 text-[11px]/4 font-medium text-text-muted">
                  Notes
                </div>
                {visibleNoteResults.map(renderNoteRow)}
              </div>
            )
          ) : selectableItems.length === 0 && !searching ? (
            <div className="px-3 py-8 text-center text-xs/5 text-text-muted">
              No matching notes or text found.
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {visibleNoteResults.length > 0 && (
                <div className="flex flex-col gap-px">
                  <div className="flex items-center justify-between px-2.5 pt-1 pb-1 text-[11px]/4 font-medium text-text-muted">
                    <span>Notes</span>
                    {allNoteResults.length > visibleNoteResults.length && (
                      <span className="font-normal text-text-faint tabular-nums">
                        Top {visibleNoteResults.length} of {allNoteResults.length}
                      </span>
                    )}
                  </div>
                  {visibleNoteResults.map(renderNoteRow)}
                </div>
              )}

              {searching && !hasCompletedSearch ? (
                <div className="px-2.5 py-3 text-xs/5 text-text-muted">Searching note content…</div>
              ) : contentGroups.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between px-2.5 pt-1 text-[11px]/4 font-medium text-text-muted">
                    <span>In notes</span>
                    {result.truncated && (
                      <span className="font-normal text-text-faint">
                        Showing first {result.matches.length}
                      </span>
                    )}
                  </div>

                  {contentGroups.map((group) => (
                    <div key={group.path} className="flex flex-col gap-px">
                      <div className="flex items-baseline justify-between gap-2 px-2.5 pt-1 pb-0.5 text-xs/4">
                        <span className="flex min-w-0 items-baseline gap-1.5 overflow-hidden">
                          <span className="shrink-0 truncate font-medium text-text-primary">
                            {stripMdExtension(group.fileName)}
                          </span>
                          {group.parentDir && (
                            <span className="min-w-0 truncate text-[11px]/4 text-text-muted">
                              {group.parentDir}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 text-[11px]/4 text-text-faint tabular-nums">
                          {group.matches.length}
                        </span>
                      </div>

                      {group.matches.map((match) => {
                        const matchKey = `match:${match.path}:${match.line}`;
                        const index = itemIndexByKey.get(matchKey) ?? 0;
                        const isHighlighted = index === selectedIndex;

                        return (
                          <button
                            key={matchKey}
                            ref={(el) => {
                              itemRefs.current[index] = el;
                            }}
                            id={`search-modal-option-${index}`}
                            type="button"
                            role="option"
                            aria-selected={isHighlighted}
                            onMouseMove={(event) => handleRowPointerMove(event, index)}
                            onClick={() => activateItemAtIndex(index)}
                            title={`${match.path}:${match.line}`}
                            className={
                              isHighlighted
                                ? "flex w-full items-baseline gap-2.5 rounded-[7px] bg-surface-selected px-2.5 py-1.5 text-left text-[12.5px]/5 text-text-primary"
                                : "flex w-full items-baseline gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px]/5 text-text-secondary transition-colors duration-100"
                            }
                          >
                            <span className="w-7 shrink-0 text-right font-mono text-[11px]/5 text-text-faint tabular-nums">
                              {match.line}
                            </span>
                            <span className="min-w-0 grow truncate">
                              <HighlightedSnippet snippet={match.snippet} ranges={match.ranges} />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </div>

        {/* Subtle keyboard hint footer */}
        <div className="flex h-8 shrink-0 items-center justify-between gap-3 border-t border-border-subtle bg-surface-sidebar/60 px-3.5 text-[11px]/4 text-text-muted select-none">
          <span className="truncate tabular-nums">{footerStatus}</span>
          <div className="hidden shrink-0 items-center gap-3 sm:flex">
            <span className="flex items-center gap-1">
              <kbd className="font-mono text-[10px] text-text-secondary">↑↓</kbd>
              <span>Navigate</span>
            </span>
            <span className="flex items-center gap-1">
              <kbd className="font-mono text-[10px] text-text-secondary">↵</kbd>
              <span>Open</span>
            </span>
            <span className="flex items-center gap-1">
              <kbd className="font-mono text-[10px] text-text-secondary">Esc</kbd>
              <span>Close</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
