import { useEffect, useRef, useState } from "react";
import {
  getWorkspaceFileKind,
  stripWorkspaceFileExtension,
  type WorkspaceFileKind,
} from "@shared/ipc";
import { splitRelativePath } from "@shared/quick-switcher";
import type { EditorMode } from "../types";

export interface RenameOutcome {
  readonly ok: boolean;
  readonly error?: string;
}

interface InlineFileTitleProps {
  readonly filePath: string;
  readonly fileKind?: WorkspaceFileKind;
  readonly documentId: number;
  readonly mode?: EditorMode;
  readonly autoFocusTitle?: boolean;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly onRename: (newName: string) => Promise<RenameOutcome>;
  readonly onFocusEditor?: () => void;
}

export function InlineFileTitle({
  filePath,
  fileKind,
  documentId,
  mode = "live-preview",
  autoFocusTitle = false,
  disabled = false,
  disabledReason,
  onRename,
  onFocusEditor,
}: InlineFileTitleProps) {
  const resolvedKind: WorkspaceFileKind = fileKind ?? getWorkspaceFileKind(filePath) ?? "markdown";
  const isBoard = resolvedKind === "board";
  const canonicalExt = isBoard ? ".excalidraw" : ".md";
  const currentFileName = splitRelativePath(filePath).fileName;
  const currentStem = stripWorkspaceFileExtension(currentFileName);
  const currentExt = currentFileName.slice(currentStem.length);

  const [draft, setDraft] = useState(currentStem);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const committingRef = useRef(false);
  const skipNextBlurRef = useRef(false);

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

  const focusContent = () => {
    if (onFocusEditor) {
      onFocusEditor();
    } else {
      inputRef.current?.blur();
    }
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

    const normalizedStem = trimmed.toLowerCase().endsWith(canonicalExt)
      ? trimmed.slice(0, -canonicalExt.length).trim()
      : trimmed;
    if (normalizedStem.length === 0) {
      if (options.revertIfBlank) {
        revert();
      } else {
        setInlineError("File name cannot be empty.");
      }
      return;
    }

    // No-op when both stem and extension casing are unchanged.
    if (normalizedStem === currentStem && currentExt === canonicalExt) {
      setDraft(currentStem);
      setInlineError(null);
      if (options.focusEditorOnSuccess) {
        if (document.activeElement === inputRef.current) {
          skipNextBlurRef.current = true;
        }
        focusContent();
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
          focusContent();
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
      focusContent();
      return;
    }

    if (event.key === "ArrowDown" && draft.trim() === currentStem && !inlineError) {
      event.preventDefault();
      focusContent();
    }
  };

  const handleBlur = () => {
    if (skipNextBlurRef.current) {
      skipNextBlurRef.current = false;
      return;
    }
    void commit({ focusEditorOnSuccess: false, revertIfBlank: true });
  };

  const isLivePreview = isBoard || mode === "live-preview";
  const borderClass = inlineError
    ? "border-danger-border"
    : isLivePreview
      ? "border-transparent focus-within:border-border-control"
      : "border-border-subtle hover:border-border-control focus-within:border-border-control-hover";

  const containerClass = isBoard ? "" : isLivePreview ? "mb-5" : "mb-4 pl-16";
  const inputClass = isBoard
    ? "min-w-0 grow bg-transparent font-sans text-lg/[1.35] font-medium tracking-[-0.015em] text-text-primary placeholder:text-text-muted focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
    : isLivePreview
      ? "min-w-0 grow bg-transparent font-sans text-[2.25rem]/[1.2] font-bold tracking-[-0.025em] text-text-primary placeholder:text-text-muted focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
      : "min-w-0 grow bg-transparent font-mono text-[15px]/6 font-medium text-text-primary placeholder:text-text-muted focus:outline-none disabled:cursor-not-allowed disabled:opacity-60";

  return (
    <div className={containerClass}>
      <div
        className={`group flex items-baseline gap-1 border-b ${isBoard ? "pb-0.5" : "pb-1.5"} transition-colors duration-150 ${borderClass}`}
      >
        <input
          ref={inputRef}
          type="text"
          value={draft}
          disabled={disabled}
          readOnly={submitting}
          title={disabled ? disabledReason : isBoard ? "Rename board" : "Rename note"}
          aria-label={isBoard ? "Board title" : "Note title"}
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
          className={inputClass}
        />
        {!isLivePreview && (
          <span
            aria-hidden="true"
            className="shrink-0 font-mono text-xs text-text-muted select-none"
          >
            {canonicalExt}
          </span>
        )}
      </div>
      {inlineError && (
        <p role="alert" className="mt-1.5 text-xs/4 text-danger-text">
          {inlineError}
        </p>
      )}
    </div>
  );
}
