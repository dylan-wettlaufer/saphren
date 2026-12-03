import { useEffect, useRef, useState } from "react";
import type { EditorMode } from "../types";

export interface RenameOutcome {
  readonly ok: boolean;
  readonly error?: string;
}

interface InlineFileTitleProps {
  readonly filePath: string;
  readonly documentId: number;
  readonly mode: EditorMode;
  readonly autoFocusTitle?: boolean;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly onRename: (newName: string) => Promise<RenameOutcome>;
  readonly onFocusEditor: () => void;
}

function getFileStem(filePath: string): string {
  const slashIndex = filePath.lastIndexOf("/");
  const fileName = slashIndex === -1 ? filePath : filePath.slice(slashIndex + 1);
  return fileName.replace(/\.md$/i, "");
}

function getFileExtension(filePath: string): string {
  const slashIndex = filePath.lastIndexOf("/");
  const fileName = slashIndex === -1 ? filePath : filePath.slice(slashIndex + 1);
  const match = fileName.match(/\.md$/i);
  return match ? match[0] : ".md";
}

export function InlineFileTitle({
  filePath,
  documentId,
  mode,
  autoFocusTitle = false,
  disabled = false,
  disabledReason,
  onRename,
  onFocusEditor,
}: InlineFileTitleProps) {
  const currentStem = getFileStem(filePath);
  const currentExt = getFileExtension(filePath);

  const [draft, setDraft] = useState(currentStem);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const committingRef = useRef(false);
  const skipNextBlurRef = useRef(false);

  // Sync draft and clear stale errors whenever the active file path changes.
  useEffect(() => {
    setDraft(getFileStem(filePath));
    setInlineError(null);
  }, [filePath]);

  // Focus and select the title text when a brand-new file is created.
  useEffect(() => {
    if (!autoFocusTitle || disabled) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [documentId, autoFocusTitle, disabled]);

  const revert = () => {
    setDraft(currentStem);
    setInlineError(null);
  };

  const commit = async (options: { focusEditorOnSuccess: boolean; revertIfBlank: boolean }) => {
    if (committingRef.current || disabled) {
      return;
    }

    const trimmed = draft.trim();
    if (trimmed.length === 0) {
      if (options.revertIfBlank) {
        revert();
      } else {
        setInlineError("File name cannot be empty.");
      }
      return;
    }

    const normalizedStem = trimmed.replace(/\.md$/i, "").trim();
    if (normalizedStem.length === 0) {
      if (options.revertIfBlank) {
        revert();
      } else {
        setInlineError("File name cannot be empty.");
      }
      return;
    }

    // No-op when both stem and extension casing are unchanged.
    if (normalizedStem === currentStem && currentExt === ".md") {
      setDraft(currentStem);
      setInlineError(null);
      if (options.focusEditorOnSuccess) {
        if (document.activeElement === inputRef.current) {
          skipNextBlurRef.current = true;
        }
        onFocusEditor();
      }
      return;
    }

    committingRef.current = true;
    setSubmitting(true);
    try {
      const outcome = await onRename(trimmed);
      if (outcome.ok) {
        setInlineError(null);
        if (options.focusEditorOnSuccess) {
          if (document.activeElement === inputRef.current) {
            skipNextBlurRef.current = true;
          }
          onFocusEditor();
        }
      } else {
        setInlineError(outcome.error ?? "Could not rename file.");
      }
    } finally {
      committingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void commit({ focusEditorOnSuccess: true, revertIfBlank: false });
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      if (document.activeElement === inputRef.current) {
        skipNextBlurRef.current = true;
      }
      revert();
      onFocusEditor();
      return;
    }

    if (event.key === "ArrowDown" && draft.trim() === currentStem && !inlineError) {
      event.preventDefault();
      onFocusEditor();
    }
  };

  const handleBlur = () => {
    if (skipNextBlurRef.current) {
      skipNextBlurRef.current = false;
      return;
    }
    void commit({ focusEditorOnSuccess: false, revertIfBlank: true });
  };

  const isLivePreview = mode === "live-preview";
  const borderClass = inlineError
    ? "border-danger-border"
    : isLivePreview
      ? "border-transparent hover:border-border/70 focus-within:border-border-control"
      : "border-border/60 hover:border-border-control focus-within:border-border-control-hover";

  return (
    <div className={isLivePreview ? "mb-5" : "mb-4 pl-16"}>
      <div
        className={`group flex items-baseline gap-1 border-b pb-1.5 transition-colors duration-150 ${borderClass}`}
      >
        <input
          ref={inputRef}
          type="text"
          value={draft}
          disabled={disabled}
          readOnly={submitting}
          title={disabled ? disabledReason : "Rename file"}
          aria-label="File name"
          aria-invalid={inlineError !== null}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setDraft(event.target.value);
            if (inlineError) {
              setInlineError(null);
            }
          }}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          placeholder="Untitled"
          className={
            isLivePreview
              ? "min-w-0 grow bg-transparent font-sans text-[26px]/8 font-semibold tracking-[-0.02em] text-text-primary placeholder:text-text-faint focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              : "min-w-0 grow bg-transparent font-mono text-[15px]/6 font-medium text-text-primary placeholder:text-text-faint focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          }
        />
        <span
          aria-hidden="true"
          className={
            isLivePreview
              ? "shrink-0 font-mono text-xs text-text-faint opacity-0 transition-opacity duration-150 select-none group-focus-within:opacity-100 group-hover:opacity-100"
              : "shrink-0 font-mono text-xs text-text-muted select-none"
          }
        >
          .md
        </span>
      </div>
      {inlineError && (
        <p role="alert" className="mt-1.5 text-xs/4 text-danger-text">
          {inlineError}
        </p>
      )}
    </div>
  );
}
