import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { foldEffect, syntaxHighlighting, unfoldEffect } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  type Extension,
} from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import {
  buildToggleHeadingFoldTransaction,
  detectBlockAtLine,
  getHeadingFoldInfo,
  type DetectedBlock,
  type HeadingFoldInfo,
} from "../editor/block-detect";
import {
  buildInsertBlockTransaction,
  detectActiveEmptyLine,
  detectSlashCommand,
  filterInsertBlockOptions,
  type InsertBlockId,
} from "../editor/block-insert";
import {
  createLivePreviewFoldingExtension,
  selectedBlockField,
  setSelectedBlockEffect,
} from "../editor/block-selection";
import {
  buildAddBelowTransaction,
  buildDeleteBlockTransaction,
  buildIndentTransaction,
  buildOutdentTransaction,
  buildTurnIntoTransaction,
  canOutdentBlock,
  type BlockAction,
  type TurnIntoTarget,
} from "../editor/block-transforms";
import { markdownEditingKeymap } from "../editor/commands";
import { createLivePreviewExtension } from "../editor/live-preview";
import {
  getLivePreviewEditorTheme,
  getSourceEditorTheme,
  saphrenHighlightStyle,
} from "../editor/theme";
import type { ResolvedTheme } from "../hooks/useTheme";
import type { EditorMode, SearchRevealTarget } from "../types";
import { BlockActionPopover, type PopoverAnchorRect } from "./BlockActionPopover";
import { BlockHoverPill } from "./BlockHoverPill";
import { BlockInsertPopover } from "./BlockInsertPopover";
import { EmptyLineAddButton } from "./EmptyLineAddButton";
import { InlineFileTitle, type RenameOutcome } from "./InlineFileTitle";

interface MarkdownEditorProps {
  readonly filePath: string;
  readonly documentId: number;
  readonly content: string;
  readonly reloadVersion: number;
  readonly mode: EditorMode;
  readonly resolvedTheme: ResolvedTheme;
  readonly revealTarget?: SearchRevealTarget | null;
  readonly autoFocusTitle?: boolean;
  readonly renameDisabled?: boolean;
  readonly onChange: (content: string) => void;
  readonly onSave: () => void;
  readonly onRename: (newName: string) => Promise<RenameOutcome>;
  readonly onOpenExternalLink: (url: string) => void;
}

interface HoveredBlockState {
  readonly block: DetectedBlock;
  readonly top: number;
  readonly foldInfo: HeadingFoldInfo;
}

interface PopoverState {
  readonly block: DetectedBlock;
  readonly anchorRect: PopoverAnchorRect;
  readonly canOutdent: boolean;
}

interface EmptyLineState {
  readonly lineNumber: number;
  readonly from: number;
  readonly top: number;
}

interface InsertMenuState {
  readonly mode: "button" | "slash";
  readonly from: number;
  readonly to: number;
  readonly query: string;
  readonly anchorRect: PopoverAnchorRect;
}

const GUTTER_CONTROL_HEIGHT = 24;
const LEFT_GUTTER_HIT_PADDING = 64;
const RIGHT_CONTENT_HIT_PADDING = 16;
const externalSyncAnnotation = Annotation.define<boolean>();

function buildModeExtensions(
  mode: EditorMode,
  isDark: boolean,
  onOpenLink: (url: string) => void,
): Extension {
  if (mode === "live-preview") {
    return [
      getLivePreviewEditorTheme(isDark),
      createLivePreviewFoldingExtension(),
      selectedBlockField,
      createLivePreviewExtension({ onOpenLink }),
    ];
  }
  return [lineNumbers(), getSourceEditorTheme(isDark)];
}

function computeLineControlTop(view: EditorView, stageEl: HTMLElement, lineNumber: number): number {
  const firstLine = view.state.doc.line(lineNumber);
  const lineBlock = view.lineBlockAt(firstLine.from);
  const stageRect = stageEl.getBoundingClientRect();
  const contentRect = view.contentDOM.getBoundingClientRect();
  const contentOffsetTop = contentRect.top - stageRect.top;

  let verticalOffset = Math.max(0, (Math.min(lineBlock.height, 34) - GUTTER_CONTROL_HEIGHT) / 2);
  const coords = view.coordsAtPos(firstLine.from, 1);
  if (coords) {
    const firstVisualTop = coords.top - contentRect.top;
    const firstVisualHeight = Math.max(16, coords.bottom - coords.top);
    const centeredInFirstVisual =
      firstVisualTop - lineBlock.top + (firstVisualHeight - GUTTER_CONTROL_HEIGHT) / 2;
    if (
      Number.isFinite(centeredInFirstVisual) &&
      centeredInFirstVisual >= 0 &&
      centeredInFirstVisual <= Math.max(0, lineBlock.height - GUTTER_CONTROL_HEIGHT + 8)
    ) {
      verticalOffset = centeredInFirstVisual;
    }
  }

  return Math.round(contentOffsetTop + lineBlock.top + verticalOffset);
}

function isSameHoveredState(prev: HoveredBlockState | null, next: HoveredBlockState): boolean {
  if (!prev) {
    return false;
  }
  return (
    prev.top === next.top &&
    prev.block.type === next.block.type &&
    prev.block.from === next.block.from &&
    prev.block.to === next.block.to &&
    prev.foldInfo.isFolded === next.foldInfo.isFolded &&
    prev.foldInfo.canFold === next.foldInfo.canFold
  );
}

function toAnchorRect(rect: DOMRect): PopoverAnchorRect {
  return {
    top: rect.top,
    bottom: rect.bottom,
    left: rect.left,
    right: rect.right,
  };
}

export function MarkdownEditor({
  filePath,
  documentId,
  content,
  reloadVersion,
  mode,
  resolvedTheme,
  revealTarget = null,
  autoFocusTitle = false,
  renameDisabled = false,
  onChange,
  onSave,
  onRename,
  onOpenExternalLink,
}: MarkdownEditorProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const titleContainerRef = useRef<HTMLDivElement | null>(null);
  const editorStageRef = useRef<HTMLDivElement | null>(null);
  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const insertPopoverRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const loadedRef = useRef<{ documentId: number; reloadVersion: number } | null>(null);
  const lastAppliedRevealIdRef = useRef<number | null>(null);
  const modeCompartmentRef = useRef<Compartment>(new Compartment());
  const emptyLineSyncRafRef = useRef<number | null>(null);
  const lastPointerRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const dismissedSlashRef = useRef<{ readonly lineNumber: number; readonly text: string } | null>(
    null,
  );

  const [hoveredBlock, setHoveredBlock] = useState<HoveredBlockState | null>(null);
  const [popoverState, setPopoverState] = useState<PopoverState | null>(null);
  const [emptyLineState, setEmptyLineState] = useState<EmptyLineState | null>(null);
  const [isHoveringEmptyLine, setIsHoveringEmptyLine] = useState(false);
  const [insertMenuState, setInsertMenuState] = useState<InsertMenuState | null>(null);

  const hoveredBlockRef = useRef<HoveredBlockState | null>(null);
  hoveredBlockRef.current = hoveredBlock;

  const popoverStateRef = useRef<PopoverState | null>(null);
  popoverStateRef.current = popoverState;

  const emptyLineStateRef = useRef<EmptyLineState | null>(null);
  emptyLineStateRef.current = emptyLineState;

  const isHoveringEmptyLineRef = useRef(false);
  isHoveringEmptyLineRef.current = isHoveringEmptyLine;

  const insertMenuStateRef = useRef<InsertMenuState | null>(null);
  insertMenuStateRef.current = insertMenuState;

  const contentRef = useRef(content);
  contentRef.current = content;

  const autoFocusTitleRef = useRef(autoFocusTitle);
  autoFocusTitleRef.current = autoFocusTitle;

  const modeRef = useRef(mode);
  modeRef.current = mode;

  const isDark = resolvedTheme === "dark";
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const onOpenExternalLinkRef = useRef(onOpenExternalLink);
  onOpenExternalLinkRef.current = onOpenExternalLink;

  const clearSelectedBlockHighlight = useCallback(() => {
    const view = viewRef.current;
    if (!view || modeRef.current !== "live-preview") {
      return;
    }
    view.dispatch({ effects: setSelectedBlockEffect.of(null) });
  }, []);

  const closePopover = useCallback(
    (options?: { readonly restoreFocus?: boolean; readonly keepHover?: boolean }) => {
      if (popoverStateRef.current !== null) {
        setPopoverState(null);
      }
      if (!options?.keepHover && hoveredBlockRef.current !== null) {
        setHoveredBlock(null);
      }
      clearSelectedBlockHighlight();
      if (options?.restoreFocus) {
        viewRef.current?.focus();
      }
    },
    [clearSelectedBlockHighlight],
  );

  const closeInsertMenu = useCallback((options?: { readonly restoreFocus?: boolean }) => {
    const current = insertMenuStateRef.current;
    const view = viewRef.current;
    if (current?.mode === "slash" && view) {
      const line = view.state.doc.lineAt(Math.min(current.from, view.state.doc.length));
      dismissedSlashRef.current = { lineNumber: line.number, text: line.text };
    }
    if (current !== null) {
      setInsertMenuState(null);
    }
    if (current?.mode === "button" && !options?.restoreFocus) {
      setIsHoveringEmptyLine(false);
    }
    if (options?.restoreFocus) {
      view?.focus();
    }
  }, []);

  const refreshHoveredBlock = useCallback((lineNumber: number) => {
    const view = viewRef.current;
    const stageEl = editorStageRef.current;
    if (!view || !stageEl || modeRef.current !== "live-preview") {
      setHoveredBlock(null);
      return;
    }
    const detected = detectBlockAtLine(view.state, lineNumber);
    if (!detected) {
      setHoveredBlock(null);
      return;
    }
    const next: HoveredBlockState = {
      block: detected,
      top: computeLineControlTop(view, stageEl, detected.firstLineNumber),
      foldInfo: getHeadingFoldInfo(view.state, detected),
    };
    setHoveredBlock((prev) => (isSameHoveredState(prev, next) ? prev : next));
  }, []);

  const resolvePointerLineNumber = useCallback(
    (clientX: number, clientY: number): number | null => {
      const view = viewRef.current;
      const scrollContainer = scrollContainerRef.current;
      if (!view || !scrollContainer) {
        return null;
      }

      const scrollRect = scrollContainer.getBoundingClientRect();
      if (clientX > scrollRect.left + scrollContainer.clientWidth) {
        return null;
      }

      const contentRect = view.contentDOM.getBoundingClientRect();
      if (
        clientX < contentRect.left - LEFT_GUTTER_HIT_PADDING ||
        clientX > contentRect.right + RIGHT_CONTENT_HIT_PADDING ||
        clientY < contentRect.top ||
        clientY > contentRect.bottom
      ) {
        return null;
      }

      const docY = clientY - view.documentTop;
      if (docY < 0) {
        return null;
      }

      const lastLineBlock = view.lineBlockAt(view.state.doc.length);
      if (docY > lastLineBlock.bottom) {
        return null;
      }

      const hitLineBlock = view.lineBlockAtHeight(docY);
      return view.state.doc.lineAt(hitLineBlock.from).number;
    },
    [],
  );

  const syncEmptyLineAndSlash = useCallback(() => {
    const view = viewRef.current;
    const stageEl = editorStageRef.current;
    if (!view || !stageEl || modeRef.current !== "live-preview") {
      setEmptyLineState(null);
      setIsHoveringEmptyLine(false);
      setInsertMenuState(null);
      return;
    }

    if (!view.hasFocus) {
      if (insertMenuStateRef.current?.mode !== "button") {
        setEmptyLineState(null);
        setIsHoveringEmptyLine(false);
        setInsertMenuState(null);
      }
      return;
    }

    const emptyLine = detectActiveEmptyLine(view.state);
    if (emptyLine) {
      dismissedSlashRef.current = null;
      const nextEmpty: EmptyLineState = {
        lineNumber: emptyLine.lineNumber,
        from: emptyLine.from,
        top: computeLineControlTop(view, stageEl, emptyLine.lineNumber),
      };
      setEmptyLineState((prev) =>
        prev &&
        prev.lineNumber === nextEmpty.lineNumber &&
        prev.from === nextEmpty.from &&
        prev.top === nextEmpty.top
          ? prev
          : nextEmpty,
      );
      const pointer = lastPointerRef.current;
      const pointerOverEmpty =
        pointer !== null && resolvePointerLineNumber(pointer.x, pointer.y) === emptyLine.lineNumber;
      if (isHoveringEmptyLineRef.current !== pointerOverEmpty) {
        setIsHoveringEmptyLine(pointerOverEmpty);
      }
      if (insertMenuStateRef.current?.mode === "slash") {
        setInsertMenuState(null);
      }
      return;
    }

    if (emptyLineStateRef.current !== null) {
      setEmptyLineState(null);
    }
    if (isHoveringEmptyLineRef.current) {
      setIsHoveringEmptyLine(false);
    }

    const slash = detectSlashCommand(view.state);
    if (slash) {
      const lineText = view.state.doc.line(slash.lineNumber).text;
      const dismissed = dismissedSlashRef.current;
      if (dismissed && dismissed.lineNumber === slash.lineNumber && dismissed.text === lineText) {
        if (insertMenuStateRef.current !== null) {
          setInsertMenuState(null);
        }
        return;
      }
      dismissedSlashRef.current = null;
      const filtered = filterInsertBlockOptions(slash.query);
      if (filtered.length === 0) {
        if (insertMenuStateRef.current !== null) {
          setInsertMenuState(null);
        }
        return;
      }
      const coords = view.coordsAtPos(slash.from);
      if (coords) {
        if (popoverStateRef.current !== null) {
          closePopover();
        }
        setInsertMenuState({
          mode: "slash",
          from: slash.from,
          to: slash.to,
          query: slash.query,
          anchorRect: {
            top: coords.top,
            bottom: coords.bottom,
            left: coords.left,
            right: coords.right,
          },
        });
        return;
      }
    }

    dismissedSlashRef.current = null;
    if (insertMenuStateRef.current !== null) {
      setInsertMenuState(null);
    }
  }, [closePopover, resolvePointerLineNumber]);

  const scheduleEmptyLineSync = useCallback(() => {
    if (emptyLineSyncRafRef.current !== null) {
      window.cancelAnimationFrame(emptyLineSyncRafRef.current);
    }
    emptyLineSyncRafRef.current = window.requestAnimationFrame(() => {
      emptyLineSyncRafRef.current = null;
      syncEmptyLineAndSlash();
    });
  }, [syncEmptyLineAndSlash]);

  const baseExtensions = useMemo(
    () => [
      history(),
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
          if (popoverStateRef.current !== null) {
            setPopoverState(null);
          }
          if (hoveredBlockRef.current !== null) {
            setHoveredBlock(null);
          }
        }

        if (
          update.docChanged ||
          update.selectionSet ||
          update.focusChanged ||
          update.geometryChanged
        ) {
          scheduleEmptyLineSync();
        }

        const foldChanged = update.transactions.some((tr) =>
          tr.effects.some((effect) => effect.is(foldEffect) || effect.is(unfoldEffect)),
        );
        if (foldChanged && hoveredBlockRef.current !== null) {
          const hoveredLine = hoveredBlockRef.current.block.firstLineNumber;
          window.requestAnimationFrame(() => {
            refreshHoveredBlock(hoveredLine);
          });
        }
      }),
    ],
    [refreshHoveredBlock, scheduleEmptyLineSync],
  );

  const createState = useMemo(
    () => (doc: string) =>
      EditorState.create({
        doc,
        extensions: [
          ...baseExtensions,
          modeCompartmentRef.current.of(
            buildModeExtensions(modeRef.current, isDarkRef.current, (url) =>
              onOpenExternalLinkRef.current(url),
            ),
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

    return () => {
      if (emptyLineSyncRafRef.current !== null) {
        window.cancelAnimationFrame(emptyLineSyncRafRef.current);
        emptyLineSyncRafRef.current = null;
      }
      view.destroy();
      viewRef.current = null;
      loadedRef.current = null;
    };
    // Mount once; file switches, external reloads, and mode/theme switches are synced in effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createState]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    if (mode !== "live-preview") {
      setHoveredBlock(null);
      setPopoverState(null);
      setEmptyLineState(null);
      setIsHoveringEmptyLine(false);
      setInsertMenuState(null);
      lastPointerRef.current = null;
      dismissedSlashRef.current = null;
    }
    // Reconfigure via Compartment so toggling Live Preview <-> Source or Light <-> Dark keeps undo history and cursor.
    view.dispatch({
      effects: modeCompartmentRef.current.reconfigure(
        buildModeExtensions(mode, isDark, (url) => onOpenExternalLinkRef.current(url)),
      ),
    });
    if (mode === "live-preview") {
      scheduleEmptyLineSync();
    }
  }, [mode, isDark, scheduleEmptyLineSync]);

  useEffect(() => {
    const view = viewRef.current;
    const loaded = loadedRef.current;
    if (!view || !loaded) {
      return;
    }

    if (loaded.documentId !== documentId) {
      // Switching documents creates a fresh EditorState so undo history does not leak across files,
      // while in-place renames keep the same documentId and preserve undo history & cursor position.
      setHoveredBlock(null);
      setPopoverState(null);
      setEmptyLineState(null);
      setIsHoveringEmptyLine(false);
      setInsertMenuState(null);
      lastPointerRef.current = null;
      dismissedSlashRef.current = null;
      const nextState = createState(contentRef.current);
      view.setState(nextState);
      loadedRef.current = { documentId, reloadVersion };
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
      if (!autoFocusTitleRef.current && contentRef.current.length === 0) {
        view.focus();
      }
      scheduleEmptyLineSync();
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
  }, [documentId, reloadVersion, createState, scheduleEmptyLineSync]);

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

  useEffect(() => {
    if (mode !== "live-preview") {
      return;
    }

    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) {
      return;
    }

    const handleMouseMove = (event: MouseEvent) => {
      lastPointerRef.current = { x: event.clientX, y: event.clientY };

      if (popoverStateRef.current !== null || insertMenuStateRef.current?.mode === "button") {
        return;
      }

      const target = event.target as Node | null;
      if (target && (pillRef.current?.contains(target) || addButtonRef.current?.contains(target))) {
        return;
      }

      const view = viewRef.current;
      const stageEl = editorStageRef.current;
      if (!view || !stageEl) {
        return;
      }

      const lineNumber = resolvePointerLineNumber(event.clientX, event.clientY);
      if (lineNumber === null) {
        if (hoveredBlockRef.current !== null) {
          setHoveredBlock(null);
        }
        if (isHoveringEmptyLineRef.current) {
          setIsHoveringEmptyLine(false);
        }
        return;
      }

      const activeEmpty = emptyLineStateRef.current;
      if (activeEmpty && lineNumber === activeEmpty.lineNumber) {
        if (hoveredBlockRef.current !== null) {
          setHoveredBlock(null);
        }
        if (!isHoveringEmptyLineRef.current) {
          setIsHoveringEmptyLine(true);
        }
        return;
      }

      if (isHoveringEmptyLineRef.current) {
        setIsHoveringEmptyLine(false);
      }

      const detected = detectBlockAtLine(view.state, lineNumber);
      if (!detected) {
        if (hoveredBlockRef.current !== null) {
          setHoveredBlock(null);
        }
        return;
      }

      const next: HoveredBlockState = {
        block: detected,
        top: computeLineControlTop(view, stageEl, detected.firstLineNumber),
        foldInfo: getHeadingFoldInfo(view.state, detected),
      };

      if (!isSameHoveredState(hoveredBlockRef.current, next)) {
        setHoveredBlock(next);
      }
    };

    const handleMouseLeave = () => {
      lastPointerRef.current = null;
      if (popoverStateRef.current === null && hoveredBlockRef.current !== null) {
        setHoveredBlock(null);
      }
      if (insertMenuStateRef.current?.mode !== "button" && isHoveringEmptyLineRef.current) {
        setIsHoveringEmptyLine(false);
      }
    };

    scrollContainer.addEventListener("mousemove", handleMouseMove);
    scrollContainer.addEventListener("mouseleave", handleMouseLeave);
    return () => {
      scrollContainer.removeEventListener("mousemove", handleMouseMove);
      scrollContainer.removeEventListener("mouseleave", handleMouseLeave);
    };
  }, [mode, resolvePointerLineNumber]);

  const handleTogglePopover = useCallback(
    (anchorRect: DOMRect) => {
      const view = viewRef.current;
      const hovered = hoveredBlockRef.current;
      if (!view || !hovered || modeRef.current !== "live-preview") {
        return;
      }

      if (insertMenuStateRef.current !== null) {
        setInsertMenuState(null);
      }

      const existing = popoverStateRef.current;
      if (
        existing &&
        existing.block.from === hovered.block.from &&
        existing.block.to === hovered.block.to
      ) {
        closePopover({ keepHover: true });
        return;
      }

      const fresh = detectBlockAtLine(view.state, hovered.block.firstLineNumber) ?? hovered.block;
      view.dispatch({
        effects: setSelectedBlockEffect.of({ from: fresh.from, to: fresh.to }),
      });

      setPopoverState({
        block: fresh,
        anchorRect: toAnchorRect(anchorRect),
        canOutdent: canOutdentBlock(view.state, fresh),
      });
    },
    [closePopover],
  );

  const handleToggleInsertMenu = useCallback(
    (anchorRect: DOMRect) => {
      const view = viewRef.current;
      const activeEmpty = emptyLineStateRef.current;
      if (!view || !activeEmpty || modeRef.current !== "live-preview") {
        return;
      }

      if (popoverStateRef.current !== null) {
        closePopover();
      }

      if (insertMenuStateRef.current?.mode === "button") {
        setInsertMenuState(null);
        return;
      }

      setInsertMenuState({
        mode: "button",
        from: activeEmpty.from,
        to: activeEmpty.from,
        query: "",
        anchorRect: toAnchorRect(anchorRect),
      });
    },
    [closePopover],
  );

  const handleSelectInsertBlock = useCallback((target: InsertBlockId) => {
    const view = viewRef.current;
    const menu = insertMenuStateRef.current;
    if (!view || !menu) {
      return;
    }

    setInsertMenuState(null);
    dismissedSlashRef.current = null;

    if (target === "paragraph" && menu.from === menu.to) {
      view.focus();
      return;
    }

    const spec = buildInsertBlockTransaction(
      view.state,
      { from: menu.from, to: menu.to },
      target,
    );
    view.dispatch(spec);
    view.focus();
  }, []);

  const handleToggleFold = useCallback(() => {
    const view = viewRef.current;
    const hovered = hoveredBlockRef.current;
    if (!view || !hovered || modeRef.current !== "live-preview") {
      return;
    }

    const fresh = detectBlockAtLine(view.state, hovered.block.firstLineNumber) ?? hovered.block;
    const spec = buildToggleHeadingFoldTransaction(view.state, fresh);
    if (!spec) {
      return;
    }

    if (popoverStateRef.current !== null) {
      setPopoverState(null);
    }

    const effects = spec.effects
      ? Array.isArray(spec.effects)
        ? [...spec.effects, setSelectedBlockEffect.of(null)]
        : [spec.effects, setSelectedBlockEffect.of(null)]
      : setSelectedBlockEffect.of(null);

    view.dispatch({ ...spec, effects });
    window.requestAnimationFrame(() => {
      refreshHoveredBlock(fresh.firstLineNumber);
    });
  }, [refreshHoveredBlock]);

  const handleTurnInto = useCallback(
    (target: TurnIntoTarget) => {
      const view = viewRef.current;
      const active = popoverStateRef.current;
      if (!view || !active) {
        return;
      }

      const fresh = detectBlockAtLine(view.state, active.block.firstLineNumber) ?? active.block;
      const spec = buildTurnIntoTransaction(view.state, fresh, target);

      setPopoverState(null);
      setHoveredBlock(null);

      if (spec) {
        view.dispatch({
          ...spec,
          effects: setSelectedBlockEffect.of(null),
        });
      } else {
        clearSelectedBlockHighlight();
      }
      view.focus();
    },
    [clearSelectedBlockHighlight],
  );

  const handleBlockAction = useCallback(
    (action: BlockAction) => {
      const view = viewRef.current;
      const active = popoverStateRef.current;
      if (!view || !active) {
        return;
      }

      const fresh = detectBlockAtLine(view.state, active.block.firstLineNumber) ?? active.block;
      setPopoverState(null);
      setHoveredBlock(null);

      if (action === "copy") {
        const text = view.state.sliceDoc(fresh.from, fresh.to);
        void navigator.clipboard?.writeText(text);
        clearSelectedBlockHighlight();
        return;
      }

      if (action === "cut") {
        const text = view.state.sliceDoc(fresh.from, fresh.to);
        void navigator.clipboard?.writeText(text);
        const spec = buildDeleteBlockTransaction(view.state, fresh, "delete.cut");
        view.dispatch({ ...spec, effects: setSelectedBlockEffect.of(null) });
        view.focus();
        return;
      }

      if (action === "delete") {
        const spec = buildDeleteBlockTransaction(view.state, fresh, "delete");
        view.dispatch({ ...spec, effects: setSelectedBlockEffect.of(null) });
        view.focus();
        return;
      }

      if (action === "indent") {
        const spec = buildIndentTransaction(view.state, fresh);
        if (spec) {
          view.dispatch({ ...spec, effects: setSelectedBlockEffect.of(null) });
        } else {
          clearSelectedBlockHighlight();
        }
        view.focus();
        return;
      }

      if (action === "outdent") {
        const spec = buildOutdentTransaction(view.state, fresh);
        if (spec) {
          view.dispatch({ ...spec, effects: setSelectedBlockEffect.of(null) });
        } else {
          clearSelectedBlockHighlight();
        }
        view.focus();
        return;
      }

      const spec = buildAddBelowTransaction(view.state, fresh);
      view.dispatch({ ...spec, effects: setSelectedBlockEffect.of(null) });
      view.focus();
    },
    [clearSelectedBlockHighlight],
  );

  const handleCanvasMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    lastPointerRef.current = { x: event.clientX, y: event.clientY };
    const view = viewRef.current;
    if (!view) {
      return;
    }
    const target = event.target as Node;
    if (
      titleContainerRef.current?.contains(target) ||
      pillRef.current?.contains(target) ||
      popoverRef.current?.contains(target) ||
      addButtonRef.current?.contains(target) ||
      insertPopoverRef.current?.contains(target)
    ) {
      return;
    }
    if (editorHostRef.current && !editorHostRef.current.contains(target)) {
      event.preventDefault();
      view.focus();
    }
  };

  const getLiveInsertAnchorRect = useCallback((): PopoverAnchorRect | null => {
    const menu = insertMenuStateRef.current;
    if (!menu) {
      return null;
    }
    if (menu.mode === "button") {
      const rect = addButtonRef.current?.getBoundingClientRect();
      return rect ? toAnchorRect(rect) : null;
    }
    const view = viewRef.current;
    if (!view || menu.from > view.state.doc.length) {
      return null;
    }
    const coords = view.coordsAtPos(menu.from);
    if (!coords) {
      return null;
    }
    return {
      top: coords.top,
      bottom: coords.bottom,
      left: coords.left,
      right: coords.right,
    };
  }, []);

  const isLivePreview = mode === "live-preview";
  const filteredInsertOptions = useMemo(
    () => (insertMenuState ? filterInsertBlockOptions(insertMenuState.query) : []),
    [insertMenuState],
  );
  const showEmptyLineAddButton =
    isLivePreview &&
    emptyLineState !== null &&
    hoveredBlock === null &&
    (isHoveringEmptyLine || insertMenuState?.mode === "button");

  return (
    <div
      ref={scrollContainerRef}
      onMouseDown={handleCanvasMouseDown}
      className="min-h-0 flex-1 overflow-y-auto bg-surface"
    >
      <div
        className={
          isLivePreview
            ? "mx-auto w-full max-w-[700px] pl-12 pr-5 pt-9 pb-28 sm:px-14 sm:pt-10"
            : "mx-auto w-full max-w-[880px] px-6 pt-9 pb-28 sm:px-12 sm:pt-10"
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
        <div ref={editorStageRef} className="relative">
          <div ref={editorHostRef} />
          {isLivePreview && hoveredBlock && (
            <BlockHoverPill
              pillRef={pillRef}
              block={hoveredBlock.block}
              top={hoveredBlock.top}
              isPopoverOpen={popoverState !== null}
              foldInfo={hoveredBlock.foldInfo}
              onTogglePopover={handleTogglePopover}
              onToggleFold={handleToggleFold}
            />
          )}
          {showEmptyLineAddButton && emptyLineState && (
            <EmptyLineAddButton
              buttonRef={addButtonRef}
              top={emptyLineState.top}
              isMenuOpen={insertMenuState?.mode === "button"}
              onToggleMenu={handleToggleInsertMenu}
            />
          )}
        </div>
      </div>

      {isLivePreview && popoverState && (
        <BlockActionPopover
          popoverRef={popoverRef}
          pillRef={pillRef}
          scrollContainerRef={scrollContainerRef}
          anchorRect={popoverState.anchorRect}
          currentBlockType={popoverState.block.type}
          canOutdent={popoverState.canOutdent}
          onTurnInto={handleTurnInto}
          onAction={handleBlockAction}
          onClose={closePopover}
        />
      )}

      {isLivePreview && insertMenuState && filteredInsertOptions.length > 0 && (
        <BlockInsertPopover
          popoverRef={insertPopoverRef}
          triggerRef={addButtonRef}
          scrollContainerRef={scrollContainerRef}
          anchorRect={insertMenuState.anchorRect}
          getLiveAnchorRect={getLiveInsertAnchorRect}
          options={filteredInsertOptions}
          onSelect={handleSelectInsertBlock}
          onClose={closeInsertMenu}
        />
      )}
    </div>
  );
}
