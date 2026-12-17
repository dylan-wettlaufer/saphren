import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CaptureUpdateAction,
  Excalidraw,
  getSceneVersion,
  hashElementsVersion,
  MainMenu,
  restore,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import type { ImportedDataState } from "@excalidraw/excalidraw/data/types";
import type {
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  UIOptions,
} from "@excalidraw/excalidraw/types";
import { stripWorkspaceFileExtension } from "@shared/ipc";
import { splitRelativePath } from "@shared/quick-switcher";
import type { ResolvedTheme } from "../hooks/useTheme";
import { BoardSvg } from "./Icons";
import { InlineFileTitle, type RenameOutcome } from "./InlineFileTitle";

const DRAG_SYNC_THROTTLE_MS = 250;

const BOARD_UI_OPTIONS: UIOptions = {
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: true,
    export: false,
    loadScene: false,
    saveToActiveFile: false,
    toggleTheme: false,
    saveAsImage: true,
  },
};

interface BoardViewProps {
  readonly filePath: string;
  readonly documentId: number;
  readonly content: string;
  readonly reloadVersion: number;
  readonly resolvedTheme: ResolvedTheme;
  readonly autoFocusTitle?: boolean;
  readonly renameDisabled?: boolean;
  readonly onChange: (content: string) => void;
  readonly onRename: (newName: string) => Promise<RenameOutcome>;
  readonly onOpenExternalLink: (url: string) => void;
}

interface ParsedBoardScene {
  readonly ok: true;
  readonly elements: readonly OrderedExcalidrawElement[];
  readonly appState: {
    readonly gridSize: AppState["gridSize"];
    readonly gridStep: AppState["gridStep"];
    readonly gridModeEnabled: boolean;
    readonly viewBackgroundColor: string;
  };
  readonly files: BinaryFiles;
  readonly sceneVersion: number;
  readonly elementsHash: number;
  readonly filesKey: string;
}

type ParseBoardResult =
  | ParsedBoardScene
  | {
      readonly ok: false;
      readonly error: string;
    };

interface PendingDragScene {
  readonly elements: readonly ExcalidrawElement[];
  readonly appState: AppState;
  readonly files: BinaryFiles;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getActiveFilesKey(
  elements: readonly ExcalidrawElement[],
  files: BinaryFiles | null | undefined,
): string {
  if (!files) {
    return "";
  }
  const activeIds: string[] = [];
  for (const element of elements) {
    if (element.type === "image" && !element.isDeleted && element.fileId && files[element.fileId]) {
      activeIds.push(element.fileId);
    }
  }
  activeIds.sort();
  return activeIds.join(",");
}

function parseBoardContent(rawContent: string): ParseBoardResult {
  const trimmed = rawContent.trim();
  let rawData: ImportedDataState | null = null;

  if (trimmed.length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Invalid JSON";
      return { ok: false, error: `Could not parse board JSON: ${detail}` };
    }

    if (!isPlainRecord(parsed)) {
      return { ok: false, error: "Board file must contain a JSON object." };
    }
    if (parsed.type !== undefined && parsed.type !== "excalidraw") {
      return { ok: false, error: 'Board file must have "type": "excalidraw".' };
    }
    if (parsed.elements !== undefined && !Array.isArray(parsed.elements)) {
      return { ok: false, error: 'Board "elements" field must be an array.' };
    }
    if (parsed.appState !== undefined && !isPlainRecord(parsed.appState)) {
      return { ok: false, error: 'Board "appState" field must be an object.' };
    }
    if (parsed.files !== undefined && !isPlainRecord(parsed.files)) {
      return { ok: false, error: 'Board "files" field must be an object.' };
    }

    rawData = {
      elements: (parsed.elements as ImportedDataState["elements"]) ?? [],
      appState: (parsed.appState as ImportedDataState["appState"]) ?? {},
      files: (parsed.files as BinaryFiles) ?? {},
    };
  }

  const restored = restore(rawData, null, null, { repairBindings: true });
  return {
    ok: true,
    elements: restored.elements,
    appState: {
      gridSize: restored.appState.gridSize,
      gridStep: restored.appState.gridStep,
      gridModeEnabled: restored.appState.gridModeEnabled,
      viewBackgroundColor: restored.appState.viewBackgroundColor,
    },
    files: restored.files,
    sceneVersion: getSceneVersion(restored.elements),
    elementsHash: hashElementsVersion(restored.elements),
    filesKey: getActiveFilesKey(restored.elements, restored.files),
  };
}

function serializeBoardScene(
  elements: readonly ExcalidrawElement[],
  appState: AppState,
  files: BinaryFiles,
): string {
  return `${serializeAsJSON(elements, appState, files, "local")}\n`;
}

interface BoardCanvasProps {
  readonly boardName: string;
  readonly content: string;
  readonly reloadVersion: number;
  readonly resolvedTheme: ResolvedTheme;
  readonly onChange: (content: string) => void;
  readonly onOpenExternalLink: (url: string) => void;
}

function BoardCanvas({
  boardName,
  content,
  reloadVersion,
  resolvedTheme,
  onChange,
  onOpenExternalLink,
}: BoardCanvasProps) {
  const [initialParse] = useState<ParseBoardResult>(() => parseBoardContent(content));
  const [parseError, setParseError] = useState<string | null>(
    initialParse.ok ? null : initialParse.error,
  );
  const [initialScene, setInitialScene] = useState<ParsedBoardScene | null>(
    initialParse.ok ? initialParse : null,
  );
  const [recoveryKey, setRecoveryKey] = useState(0);

  const excalidrawAPIRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const loadedReloadVersionRef = useRef(reloadVersion);
  const lastSceneVersionRef = useRef<number>(initialParse.ok ? initialParse.sceneVersion : 0);
  const lastElementsHashRef = useRef<number>(initialParse.ok ? initialParse.elementsHash : 0);
  const lastFilesKeyRef = useRef<string>(initialParse.ok ? initialParse.filesKey : "");
  const hasHydratedRef = useRef(false);
  const pendingDragSceneRef = useRef<PendingDragScene | null>(null);
  const dragSyncTimerRef = useRef<number | null>(null);

  const contentRef = useRef(content);
  contentRef.current = content;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const onOpenExternalLinkRef = useRef(onOpenExternalLink);
  onOpenExternalLinkRef.current = onOpenExternalLink;

  const clearPendingDragSync = useCallback(() => {
    if (dragSyncTimerRef.current !== null) {
      window.clearTimeout(dragSyncTimerRef.current);
      dragSyncTimerRef.current = null;
    }
    pendingDragSceneRef.current = null;
  }, []);

  const emitSerializedScene = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      onChangeRef.current(serializeBoardScene(elements, appState, files));
    },
    [],
  );

  const flushPendingDragSync = useCallback(() => {
    if (dragSyncTimerRef.current !== null) {
      window.clearTimeout(dragSyncTimerRef.current);
      dragSyncTimerRef.current = null;
    }
    const pending = pendingDragSceneRef.current;
    if (!pending) {
      return;
    }
    pendingDragSceneRef.current = null;
    emitSerializedScene(pending.elements, pending.appState, pending.files);
  }, [emitSerializedScene]);

  useEffect(() => {
    return () => {
      clearPendingDragSync();
      hasHydratedRef.current = false;
    };
  }, [clearPendingDragSync]);

  useEffect(() => {
    if (loadedReloadVersionRef.current === reloadVersion) {
      return;
    }
    loadedReloadVersionRef.current = reloadVersion;
    clearPendingDragSync();

    const parsed = parseBoardContent(contentRef.current);
    if (!parsed.ok) {
      excalidrawAPIRef.current = null;
      setInitialScene(null);
      setParseError(parsed.error);
      return;
    }

    setParseError(null);
    const api = excalidrawAPIRef.current;
    if (!api) {
      lastSceneVersionRef.current = parsed.sceneVersion;
      lastElementsHashRef.current = parsed.elementsHash;
      lastFilesKeyRef.current = parsed.filesKey;
      hasHydratedRef.current = false;
      setInitialScene(parsed);
      setRecoveryKey((k) => k + 1);
      return;
    }

    const prevVisibleCount = api.getSceneElements().length;
    const nextVisibleElements = parsed.elements.filter((el) => !el.isDeleted);

    const fileEntries = Object.values(parsed.files);
    if (fileEntries.length > 0) {
      api.addFiles(fileEntries);
    }

    lastSceneVersionRef.current = parsed.sceneVersion;
    lastElementsHashRef.current = parsed.elementsHash;
    lastFilesKeyRef.current = parsed.filesKey;

    api.updateScene({
      elements: parsed.elements,
      appState: parsed.appState,
      captureUpdate: CaptureUpdateAction.NEVER,
    });

    if (prevVisibleCount === 0 && nextVisibleElements.length > 0) {
      api.scrollToContent(nextVisibleElements, { fitToContent: true });
    }

    // Align baseline with Excalidraw's post-update scene so its follow-up onChange is a no-op.
    const syncedElements = api.getSceneElementsIncludingDeleted();
    lastSceneVersionRef.current = getSceneVersion(syncedElements);
    lastElementsHashRef.current = hashElementsVersion(syncedElements);
    lastFilesKeyRef.current = getActiveFilesKey(syncedElements, api.getFiles());
  }, [reloadVersion, clearPendingDragSync]);

  const initialData = useMemo(() => {
    if (!initialScene) {
      return null;
    }
    return {
      elements: initialScene.elements,
      appState: initialScene.appState,
      files: initialScene.files,
      scrollToContent: initialScene.elements.length > 0,
    };
  }, [initialScene]);

  const handleExcalidrawChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      const sceneVersion = getSceneVersion(elements);
      const elementsHash = hashElementsVersion(elements);
      const filesKey = getActiveFilesKey(elements, files);

      // Ignore Excalidraw's initial hydration callback so opening a board never dirties the buffer.
      if (!hasHydratedRef.current) {
        hasHydratedRef.current = true;
        lastSceneVersionRef.current = sceneVersion;
        lastElementsHashRef.current = elementsHash;
        lastFilesKeyRef.current = filesKey;
        return;
      }

      const isInteracting = Boolean(
        appState.cursorButton === "down" ||
          appState.newElement ||
          appState.resizingElement ||
          appState.selectedElementsAreBeingDragged ||
          appState.isRotating,
      );

      if (
        sceneVersion === lastSceneVersionRef.current &&
        elementsHash === lastElementsHashRef.current &&
        filesKey === lastFilesKeyRef.current
      ) {
        if (!isInteracting && pendingDragSceneRef.current !== null) {
          flushPendingDragSync();
        }
        return;
      }

      lastSceneVersionRef.current = sceneVersion;
      lastElementsHashRef.current = elementsHash;
      lastFilesKeyRef.current = filesKey;

      if (isInteracting) {
        pendingDragSceneRef.current = { elements, appState, files };
        if (dragSyncTimerRef.current === null) {
          dragSyncTimerRef.current = window.setTimeout(flushPendingDragSync, DRAG_SYNC_THROTTLE_MS);
        }
        return;
      }

      clearPendingDragSync();
      emitSerializedScene(elements, appState, files);
    },
    [clearPendingDragSync, emitSerializedScene, flushPendingDragSync],
  );

  const handleLinkOpen = useCallback(
    (
      element: NonDeletedExcalidrawElement,
      event: CustomEvent<{ nativeEvent: MouseEvent | React.PointerEvent<HTMLCanvasElement> }>,
    ) => {
      const link = element.link;
      if (!link) {
        return;
      }
      event.preventDefault();
      onOpenExternalLinkRef.current(link);
    },
    [],
  );

  if (parseError !== null || initialData === null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <BoardSvg size={24} strokeWidth={1.5} className="text-text-muted" />
        <div className="flex max-w-md flex-col gap-1">
          <p className="text-sm font-medium text-text-primary">Unable to open board</p>
          <p className="text-xs/5 text-text-muted">{parseError ?? "Invalid Excalidraw file."}</p>
        </div>
      </div>
    );
  }

  const isDark = resolvedTheme === "dark";

  return (
    <div className="saphren-board relative isolate min-h-0 flex-1 overflow-hidden bg-surface">
      <Excalidraw
        key={recoveryKey}
        excalidrawAPI={(api) => {
          excalidrawAPIRef.current = api;
        }}
        initialData={initialData}
        theme={isDark ? "dark" : "light"}
        name={boardName}
        aiEnabled={false}
        autoFocus={false}
        UIOptions={BOARD_UI_OPTIONS}
        onChange={handleExcalidrawChange}
        onPointerUp={flushPendingDragSync}
        onLinkOpen={handleLinkOpen}
      >
        <MainMenu>
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.Help />
        </MainMenu>
      </Excalidraw>
    </div>
  );
}

export function BoardView({
  filePath,
  documentId,
  content,
  reloadVersion,
  resolvedTheme,
  autoFocusTitle = false,
  renameDisabled = false,
  onChange,
  onRename,
  onOpenExternalLink,
}: BoardViewProps) {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const boardName = stripWorkspaceFileExtension(splitRelativePath(filePath).fileName);

  const focusCanvas = useCallback(() => {
    const excalidrawRoot = canvasHostRef.current?.querySelector<HTMLElement>(".excalidraw");
    if (excalidrawRoot) {
      excalidrawRoot.focus();
      return;
    }
    canvasHostRef.current?.focus();
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="shrink-0 border-b border-border-subtle px-6 py-3 sm:px-8">
        <div className="flex items-center gap-2">
          <span className="flex size-5 shrink-0 items-center justify-center text-text-muted">
            <BoardSvg size={16} strokeWidth={1.6} />
          </span>
          <div className="min-w-0 grow">
            <InlineFileTitle
              key={filePath}
              filePath={filePath}
              fileKind="board"
              documentId={documentId}
              autoFocusTitle={autoFocusTitle}
              disabled={renameDisabled}
              disabledReason="File was deleted on disk. Save local edits first to recreate it."
              onRename={onRename}
              onFocusEditor={focusCanvas}
            />
          </div>
        </div>
      </div>

      <div ref={canvasHostRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col focus:outline-none">
        <BoardCanvas
          key={documentId}
          boardName={boardName}
          content={content}
          reloadVersion={reloadVersion}
          resolvedTheme={resolvedTheme}
          onChange={onChange}
          onOpenExternalLink={onOpenExternalLink}
        />
      </div>
    </div>
  );
}
