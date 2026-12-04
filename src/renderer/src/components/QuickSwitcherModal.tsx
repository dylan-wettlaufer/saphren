import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { PendingChange } from "@shared/ipc";
import { rankQuickSwitcherFiles, type QuickSwitcherItem } from "@shared/quick-switcher";
import type { StaleProposalConflict } from "../types";

interface QuickSwitcherModalProps {
  files: readonly string[];
  recentFiles: readonly string[];
  activePath: string | null;
  proposalsByPath: ReadonlyMap<string, PendingChange>;
  staleConflicts: ReadonlyMap<string, StaleProposalConflict>;
  onSelectFile: (relPath: string) => void;
  onClose: () => void;
}

function getInitialSelectedIndex(results: readonly QuickSwitcherItem[], query: string): number {
  if (results.length === 0) {
    return 0;
  }
  if (query.trim().length === 0) {
    const firstOtherIndex = results.findIndex((item) => !item.isActive);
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
  const ext = fileName.slice(stemLength);
  const stemMatches: number[] = [];
  const extMatches: number[] = [];

  for (const idx of matches) {
    if (idx < stemLength) {
      stemMatches.push(idx);
    } else {
      extMatches.push(idx - stemLength);
    }
  }

  return (
    <>
      <HighlightedText
        text={stem}
        matches={stemMatches}
        highlightClassName="font-medium text-accent"
      />
      <span className="font-normal text-text-muted">
        <HighlightedText
          text={ext}
          matches={extMatches}
          highlightClassName="font-medium text-accent"
        />
      </span>
    </>
  );
}

export function QuickSwitcherModal({
  files,
  recentFiles,
  activePath,
  proposalsByPath,
  staleConflicts,
  onSelectFile,
  onClose,
}: QuickSwitcherModalProps) {
  const [query, setQuery] = useState("");

  const results = useMemo(
    () =>
      rankQuickSwitcherFiles({
        files,
        recentFiles,
        activePath,
        query,
      }),
    [files, recentFiles, activePath, query],
  );

  const [selectedIndex, setSelectedIndex] = useState(() =>
    getInitialSelectedIndex(results, query),
  );

  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const navSourceRef = useRef<"keyboard" | "pointer">("keyboard");
  const lastPointerRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const selectedFileRef = useRef(false);

  const conflictedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const conflict of staleConflicts.values()) {
      set.add(conflict.path);
    }
    return set;
  }, [staleConflicts]);

  // Auto-focus input on open, and restore previous focus if dismissed without switching files.
  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) {
      previousFocusRef.current = active;
    }
    inputRef.current?.focus();

    return () => {
      if (!selectedFileRef.current) {
        previousFocusRef.current?.focus();
      }
    };
  }, []);

  // Reset selection to the default match whenever the query changes.
  useEffect(() => {
    navSourceRef.current = "keyboard";
    setSelectedIndex(getInitialSelectedIndex(results, query));
  }, [query]);

  // Keep selection in bounds if files disappear while the switcher is open.
  useEffect(() => {
    if (results.length === 0) {
      setSelectedIndex(0);
      return;
    }
    setSelectedIndex((prev) => (prev >= results.length ? results.length - 1 : prev));
  }, [results.length]);

  // Scroll the keyboard-highlighted row into view without fighting mouse hover.
  useEffect(() => {
    if (navSourceRef.current !== "keyboard") {
      return;
    }
    const target = itemRefs.current[selectedIndex];
    target?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex, results]);

  // Handle Escape to close even if focus moves outside the input.
  // Cmd/Ctrl+P toggling is owned by App.tsx so it never double-fires.
  useEffect(() => {
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleWindowKeyDown);
    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown);
    };
  }, [onClose]);

  const openSelected = (index: number) => {
    const item = results[index];
    if (!item) {
      return;
    }
    selectedFileRef.current = true;
    onClose();
    onSelectFile(item.path);
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (results.length > 0) {
        navSourceRef.current = "keyboard";
        setSelectedIndex((prev) => (prev + 1) % results.length);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length > 0) {
        navSourceRef.current = "keyboard";
        setSelectedIndex((prev) => (prev - 1 + results.length) % results.length);
      }
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      openSelected(selectedIndex);
    }
  };

  const activeOptionId =
    results.length > 0 ? `quick-switcher-option-${selectedIndex}` : undefined;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Quick switcher"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-40 flex items-start justify-center bg-surface-scrim px-4 pt-[20vh]"
    >
      <div className="flex w-full max-w-lg flex-col overflow-hidden rounded-lg border border-border-control bg-surface-elevated shadow-2xl">
        <div className="flex h-10 items-center gap-2 border-b border-border px-3">
          <span className="flex shrink-0 text-text-muted" aria-hidden="true">
            <HugeiconsIcon icon={Search01Icon} size={14} strokeWidth={1.6} />
          </span>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="Find a note"
            aria-expanded="true"
            aria-controls="quick-switcher-listbox"
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Open note…"
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 grow bg-transparent text-sm/5 text-text-primary placeholder:text-text-faint focus:outline-none"
          />
        </div>

        <div
          id="quick-switcher-listbox"
          role="listbox"
          aria-label="Workspace notes"
          className="flex max-h-[min(20rem,55vh)] flex-col gap-px overflow-y-auto p-1"
        >
          {results.length === 0 ? (
            <div className="px-3 py-5 text-center text-xs/5 text-text-muted">
              {files.length === 0
                ? "No Markdown files in this workspace yet."
                : "No matching notes."}
            </div>
          ) : (
            results.map((item, index) => {
              const isHighlighted = index === selectedIndex;
              const hasPending = proposalsByPath.has(item.path);
              const hasConflict = conflictedPaths.has(item.path);

              return (
                <button
                  key={item.path}
                  ref={(el) => {
                    itemRefs.current[index] = el;
                  }}
                  id={`quick-switcher-option-${index}`}
                  type="button"
                  role="option"
                  aria-selected={isHighlighted}
                  onMouseMove={(event) => {
                    const last = lastPointerRef.current;
                    lastPointerRef.current = { x: event.clientX, y: event.clientY };
                    // Ignore the initial synthetic mousemove when the modal opens under a stationary cursor.
                    if (!last || (last.x === event.clientX && last.y === event.clientY)) {
                      return;
                    }
                    if (selectedIndex !== index) {
                      navSourceRef.current = "pointer";
                      setSelectedIndex(index);
                    }
                  }}
                  onClick={() => openSelected(index)}
                  className={
                    isHighlighted
                      ? "flex h-[34px] w-full shrink-0 items-center justify-between gap-3 rounded-[5px] bg-surface-selected px-2.5 text-left text-[13px]/4 text-text-primary"
                      : "flex h-[34px] w-full shrink-0 items-center justify-between gap-3 rounded-[5px] px-2.5 text-left text-[13px]/4 text-text-body transition-colors duration-100"
                  }
                >
                  <span className="flex min-w-0 grow items-baseline gap-2 overflow-hidden">
                    <span
                      className={
                        isHighlighted
                          ? "max-w-[65%] shrink-0 truncate font-medium text-text-primary"
                          : "max-w-[65%] shrink-0 truncate text-text-body"
                      }
                    >
                      <HighlightedFileName
                        fileName={item.fileName}
                        matches={item.fileNameMatches}
                      />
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

                  <span className="flex shrink-0 items-center gap-1.5">
                    {item.isActive && (
                      <span className="text-[11px]/4 text-text-faint">Current</span>
                    )}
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
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
