import { useEffect, useMemo, useRef } from "react";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Annotation, Compartment, EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { markdownEditingKeymap } from "../editor/commands";
import { createLivePreviewExtension } from "../editor/live-preview";
import {
  livePreviewEditorTheme,
  saphrenHighlightStyle,
  sourceEditorTheme,
} from "../editor/theme";
import type { CursorPosition, EditorMode, SearchRevealTarget } from "../types";
import { InlineFileTitle, type RenameOutcome } from "./InlineFileTitle";

interface MarkdownEditorProps {
  readonly filePath: string;
  readonly documentId: number;
  readonly content: string;
  readonly reloadVersion: number;
  readonly mode: EditorMode;
  readonly revealTarget?: SearchRevealTarget | null;
  readonly autoFocusTitle?: boolean;
  readonly renameDisabled?: boolean;
  readonly onChange: (content: string) => void;
  readonly onSave: () => void;
  readonly onRename: (newName: string) => Promise<RenameOutcome>;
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
  documentId,
  content,
  reloadVersion,
  mode,
  revealTarget = null,
  autoFocusTitle = false,
  renameDisabled = false,
  onChange,
  onSave,
  onRename,
  onCursorChange,
  onOpenExternalLink,
}: MarkdownEditorProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const titleContainerRef = useRef<HTMLDivElement | null>(null);
  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const loadedRef = useRef<{ documentId: number; reloadVersion: number } | null>(null);
  const lastAppliedRevealIdRef = useRef<number | null>(null);
  const modeCompartmentRef = useRef<Compartment>(new Compartment());

  const contentRef = useRef(content);
  contentRef.current = content;

  const autoFocusTitleRef = useRef(autoFocusTitle);
  autoFocusTitleRef.current = autoFocusTitle;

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
    loadedRef.current = { documentId, reloadVersion };
    onCursorChangeRef.current(getCursorPosition(view.state));
    if (!autoFocusTitleRef.current) {
      view.focus();
    }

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

    if (loaded.documentId !== documentId) {
      // Switching documents creates a fresh EditorState so undo history does not leak across files,
      // while in-place renames keep the same documentId and preserve undo history & cursor position.
      const nextState = createState(contentRef.current);
      view.setState(nextState);
      loadedRef.current = { documentId, reloadVersion };
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
      onCursorChangeRef.current(getCursorPosition(nextState));
      if (!autoFocusTitleRef.current) {
        view.focus();
      }
      return;
    }

    if (loaded.reloadVersion !== reloadVersion) {
      // Sync doc on explicit file reload or applied agent edit without overwriting unsaved edits on conflict.
      loadedRef.current = { documentId, reloadVersion };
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
  }, [documentId, reloadVersion, createState]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !revealTarget || revealTarget.path !== filePath) {
      return;
    }
    if (lastAppliedRevealIdRef.current === revealTarget.id) {
      return;
    }
    lastAppliedRevealIdRef.current = revealTarget.id;

    const lineNumber = Math.min(
      Math.max(1, Math.floor(revealTarget.line)),
      view.state.doc.lines,
    );
    const lineInfo = view.state.doc.line(lineNumber);
    const lineLength = lineInfo.to - lineInfo.from;
    const clampedStart =
      revealTarget.startCol !== undefined
        ? Math.min(Math.max(0, Math.floor(revealTarget.startCol)), lineLength)
        : 0;
    const clampedEnd =
      revealTarget.endCol !== undefined
        ? Math.min(Math.max(clampedStart, Math.floor(revealTarget.endCol)), lineLength)
        : clampedStart;

    const anchor = lineInfo.from + clampedStart;
    const head = lineInfo.from + clampedEnd;

    view.focus();
    view.dispatch({
      selection: EditorSelection.range(anchor, head),
      effects: EditorView.scrollIntoView(EditorSelection.range(anchor, head), {
        y: "center",
      }),
    });
  }, [revealTarget, filePath, documentId, reloadVersion]);

  const handleCanvasMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    const target = event.target as Node;
    if (titleContainerRef.current?.contains(target)) {
      return;
    }
    if (editorHostRef.current && !editorHostRef.current.contains(target)) {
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
        <div ref={titleContainerRef}>
          <InlineFileTitle
            key={filePath}
            filePath={filePath}
            documentId={documentId}
            mode={mode}
            autoFocusTitle={autoFocusTitle}
            disabled={renameDisabled}
            disabledReason="File was deleted on disk. Save local edits first to recreate it."
            onRename={onRename}
            onFocusEditor={() => viewRef.current?.focus()}
          />
        </div>
        <div ref={editorHostRef} />
      </div>
    </div>
  );
}
