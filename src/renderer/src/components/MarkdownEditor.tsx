import { useEffect, useMemo, useRef } from "react";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Annotation, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { CursorPosition } from "../types";

interface MarkdownEditorProps {
  readonly filePath: string;
  readonly content: string;
  readonly reloadVersion: number;
  readonly onChange: (content: string) => void;
  readonly onSave: () => void;
  readonly onCursorChange: (cursor: CursorPosition) => void;
}

const externalSyncAnnotation = Annotation.define<boolean>();

const saphrenEditorTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "transparent",
      color: "var(--color-text-body)",
      fontFamily: "var(--font-mono)",
      fontSize: "14px",
      lineHeight: "24px",
    },
    "&.cm-focused": {
      outline: "none",
    },
    ".cm-scroller": {
      fontFamily: "var(--font-mono)",
      overflow: "visible",
    },
    ".cm-content": {
      padding: "0",
      caretColor: "var(--color-accent)",
      minHeight: "360px",
    },
    ".cm-line": {
      padding: "0",
      lineHeight: "24px",
    },
    ".cm-gutters": {
      backgroundColor: "transparent",
      borderRight: "none",
      color: "var(--color-text-faint)",
      paddingRight: "24px",
      userSelect: "none",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      minWidth: "40px",
      padding: "0",
      textAlign: "right",
      fontSize: "12px",
      lineHeight: "24px",
      color: "var(--color-text-faint)",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "var(--color-accent)",
      borderLeftWidth: "1.5px",
    },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
      {
        backgroundColor: "var(--color-accent-selection)",
      },
    ".cm-activeLine, .cm-activeLineGutter": {
      backgroundColor: "transparent",
    },
  },
  { dark: true },
);

const saphrenHighlightStyle = HighlightStyle.define([
  { tag: tags.heading, color: "var(--color-text-primary)", fontWeight: "500" },
  { tag: tags.strong, color: "var(--color-text-primary)", fontWeight: "500" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--color-text-muted)" },
  { tag: tags.quote, fontStyle: "italic", color: "var(--color-text-reason)" },
  { tag: tags.monospace, color: "var(--color-text-secondary)" },
  { tag: [tags.link, tags.url], color: "var(--color-accent)" },
  {
    tag: [tags.processingInstruction, tags.meta, tags.contentSeparator],
    color: "var(--color-syntax-marker)",
    fontWeight: "400",
    fontStyle: "normal",
  },
]);

function getCursorPosition(state: EditorState): CursorPosition {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  return {
    line: line.number,
    column: head - line.from + 1,
  };
}

export function MarkdownEditor({
  filePath,
  content,
  reloadVersion,
  onChange,
  onSave,
  onCursorChange,
}: MarkdownEditorProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const loadedRef = useRef<{ filePath: string; reloadVersion: number } | null>(null);

  const contentRef = useRef(content);
  contentRef.current = content;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const onCursorChangeRef = useRef(onCursorChange);
  onCursorChangeRef.current = onCursorChange;

  const extensions = useMemo(
    () => [
      lineNumbers(),
      history(),
      drawSelection(),
      markdown(),
      syntaxHighlighting(saphrenHighlightStyle),
      EditorView.lineWrapping,
      saphrenEditorTheme,
      keymap.of([
        {
          key: "Mod-s",
          run: () => {
            onSaveRef.current();
            return true;
          },
        },
        indentWithTab,
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          const isExternalSync = update.transactions.some((tr) =>
            tr.annotation(externalSyncAnnotation),
          );
          if (!isExternalSync) {
            onChangeRef.current(update.state.doc.toString());
          }
        }
        if (update.selectionSet || update.docChanged) {
          onCursorChangeRef.current(getCursorPosition(update.state));
        }
      }),
    ],
    [],
  );

  useEffect(() => {
    const host = editorHostRef.current;
    if (!host) {
      return;
    }

    const state = EditorState.create({
      doc: contentRef.current,
      extensions,
    });
    const view = new EditorView({
      state,
      parent: host,
    });

    viewRef.current = view;
    loadedRef.current = { filePath, reloadVersion };
    onCursorChangeRef.current(getCursorPosition(view.state));
    view.focus();

    return () => {
      view.destroy();
      viewRef.current = null;
      loadedRef.current = null;
    };
    // Mount once; file switches and external reloads are synced in the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extensions]);

  useEffect(() => {
    const view = viewRef.current;
    const loaded = loadedRef.current;
    if (!view || !loaded) {
      return;
    }

    if (loaded.filePath !== filePath) {
      // Switching files creates a fresh EditorState so undo history does not leak across files.
      const nextState = EditorState.create({
        doc: contentRef.current,
        extensions,
      });
      view.setState(nextState);
      loadedRef.current = { filePath, reloadVersion };
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
      onCursorChangeRef.current(getCursorPosition(nextState));
      view.focus();
      return;
    }

    if (loaded.reloadVersion !== reloadVersion) {
      // Sync doc on explicit file reload or accepted proposal without overwriting unsaved edits on conflict.
      loadedRef.current = { filePath, reloadVersion };
      const currentDoc = view.state.doc.toString();
      if (currentDoc !== contentRef.current) {
        const prevHead = view.state.selection.main.head;
        const clampedHead = Math.min(prevHead, contentRef.current.length);
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: contentRef.current },
          selection: { anchor: clampedHead },
          annotations: externalSyncAnnotation.of(true),
        });
      }
    }
  }, [filePath, reloadVersion, extensions]);

  const handleCanvasMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    if (editorHostRef.current && !editorHostRef.current.contains(event.target as Node)) {
      event.preventDefault();
      view.focus();
    }
  };

  return (
    <div
      ref={scrollContainerRef}
      onMouseDown={handleCanvasMouseDown}
      className="min-h-0 flex-1 overflow-y-auto bg-surface"
    >
      <div className="mx-auto w-full max-w-[880px] px-4 pt-8 pb-24 sm:px-12 sm:pt-12">
        <div ref={editorHostRef} />
      </div>
    </div>
  );
}
