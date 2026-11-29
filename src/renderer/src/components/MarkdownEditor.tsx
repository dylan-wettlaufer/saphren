import { useCallback, useEffect, useRef } from "react";
import type { CursorPosition } from "../types";

interface MarkdownEditorProps {
  filePath: string;
  content: string;
  onChange: (nextContent: string) => void;
  onCursorChange: (pos: CursorPosition) => void;
}

function computeCursorPosition(text: string, selectionStart: number): CursorPosition {
  const before = text.slice(0, selectionStart);
  const lastNewline = before.lastIndexOf("\n");
  if (lastNewline === -1) {
    return { line: 1, column: selectionStart + 1 };
  }
  let line = 1;
  for (let i = 0; i < before.length; i += 1) {
    if (before.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return { line, column: selectionStart - lastNewline };
}

export function MarkdownEditor({
  filePath,
  content,
  onChange,
  onCursorChange,
}: MarkdownEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const reportCursor = useCallback(() => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    onCursorChange(computeCursorPosition(el.value, el.selectionStart));
  }, [onCursorChange]);

  useEffect(() => {
    onCursorChange({ line: 1, column: 1 });
  }, [filePath, onCursorChange]);

  return (
    <div className="flex min-h-0 grow justify-center overflow-hidden bg-surface px-4 sm:px-12">
      <textarea
        ref={textareaRef}
        value={content}
        onChange={(e) => {
          onChange(e.target.value);
          onCursorChange(computeCursorPosition(e.target.value, e.target.selectionStart));
        }}
        onSelect={reportCursor}
        onKeyUp={reportCursor}
        onClick={reportCursor}
        spellCheck={false}
        aria-label={`Markdown editor for ${filePath}`}
        placeholder="Start writing..."
        className="h-full w-full max-w-[784px] resize-none bg-transparent pt-10 pb-20 font-mono text-sm/6 text-text-body placeholder:text-text-faint caret-accent outline-none selection:bg-accent-selection"
      />
    </div>
  );
}
