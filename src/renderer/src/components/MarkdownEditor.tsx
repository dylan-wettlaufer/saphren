import { useEffect, useMemo, useRef } from "react";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Annotation, Compartment, EditorState, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { markdownEditingKeymap } from "../editor/commands";
import { createLivePreviewExtension } from "../editor/live-preview";
import {
  livePreviewEditorTheme,
  saphrenHighlightStyle,
  sourceEditorTheme,
} from "../editor/theme";
import type { CursorPosition, EditorMode } from "../types";

interface MarkdownEditorProps {
  readonly filePath: string;
  readonly content: string;
  readonly reloadVersion: number;
  readonly mode: EditorMode;
  readonly onChange: (content: string) => void;
  readonly onSave: () => void;
  readonly onCursorChange: (cursor: CursorPosition) => void;
  readonly onOpenExternalLink: (url: string) => void;
}

const externalSyncAnnotation = Annotation.define<boolean>();

function getCursorPosition(state: EditorState): CursorPosition {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  return {
    line: line.number,
    column: head - line.from + 1,
  };
}

function buildModeExtensions(mode: EditorMode, onOpenLink: (url: string) => void): Extension {
  if (mode === "live-preview") {
    return [livePreviewEditorTheme, createLivePreviewExtension({ onOpenLink })];
  }
  return [lineNumbers(), sourceEditorTheme];
}

export function MarkdownEditor({
  filePath,
  content,
  reloadVersion,
  mode,
  onChange,
  onSave,
  onCursorChange,
  onOpenExternalLink,
}: MarkdownEditorProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const loadedRef = useRef<{ filePath: string; reloadVersion: number } | null>(null);
  const modeCompartmentRef = useRef<Compartment>(new Compartment());

  const contentRef = useRef(content);
  contentRef.current = content;

  const modeRef = useRef(mode);
  modeRef.current = mode;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const onCursorChangeRef = useRef(onCursorChange);
  onCursorChangeRef.current = onCursorChange;

  const onOpenExternalLinkRef = useRef(onOpenExternalLink);
  onOpenExternalLinkRef.current = onOpenExternalLink;

  const baseExtensions = useMemo(
    () => [
      history(),
      drawSelection(),
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      syntaxHighlighting(saphrenHighlightStyle),
      EditorView.lineWrapping,
      keymap.of([
        {
          key: "Mod-s",
          run: () => {
            onSaveRef.current();
            return true;
          },
        },
        ...markdownEditingKeymap,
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

  const createState = useMemo(
    () => (doc: string) =>
      EditorState.create({
        doc,
        extensions: [
          ...baseExtensions,
          modeCompartmentRef.current.of(
            buildModeExtensions(modeRef.current, (url) => onOpenExternalLinkRef.current(url)),
          ),
        ],
      }),
    [baseExtensions],
  );

  useEffect(() => {
    const host = editorHostRef.current;
    if (!host) {
      return;
    }

    const state = createState(contentRef.current);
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
    // Mount once; file switches, external reloads, and mode switches are synced in effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createState]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    // Reconfigure via Compartment so toggling Live Preview <-> Source keeps undo history and cursor.
    view.dispatch({
      effects: modeCompartmentRef.current.reconfigure(
        buildModeExtensions(mode, (url) => onOpenExternalLinkRef.current(url)),
      ),
    });
  }, [mode]);

  useEffect(() => {
    const view = viewRef.current;
    const loaded = loadedRef.current;
    if (!view || !loaded) {
      return;
    }

    if (loaded.filePath !== filePath) {
      // Switching files creates a fresh EditorState so undo history does not leak across files.
      const nextState = createState(contentRef.current);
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
  }, [filePath, reloadVersion, createState]);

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
      <div
        className={
          mode === "live-preview"
            ? "mx-auto w-full max-w-[700px] px-5 pt-8 pb-24 sm:px-12 sm:pt-12"
            : "mx-auto w-full max-w-[880px] px-4 pt-8 pb-24 sm:px-12 sm:pt-12"
        }
      >
        <div ref={editorHostRef} />
      </div>
    </div>
  );
}
