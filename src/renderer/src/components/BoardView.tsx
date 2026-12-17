import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  CaptureUpdateAction,
  Excalidraw,
  exportToBlob,
  exportToSvg,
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
  Zoom,
} from "@excalidraw/excalidraw/types";
import { stripWorkspaceFileExtension } from "@shared/ipc";
import { splitRelativePath } from "@shared/quick-switcher";
import type { ResolvedTheme } from "../hooks/useTheme";
import { BoardSvg } from "./Icons";

const DRAG_SYNC_THROTTLE_MS = 250;
const BASE_DOT_SPACING = 24;
const DEFAULT_GRID_SIZE = 20;

export interface BoardActionsHandle {
  readonly exportPng: () => Promise<void>;
  readonly exportSvg: () => Promise<void>;
  readonly zoomToFit: () => void;
  readonly toggleGrid: () => void;
}

export interface BoardUiState {
  readonly gridModeEnabled: boolean;
  readonly hasElements: boolean;
}

const BOARD_UI_OPTIONS: UIOptions = {
  canvasActions: {
    changeViewBackgroundColor: true,
    clearCanvas: true,
    export: false,
    loadScene: false,
    saveToActiveFile: false,
    toggleTheme: false,
    saveAsImage: false,
  },
};

interface BoardViewProps {
  readonly filePath: string;
  readonly documentId: number;
  readonly content: string;
  readonly reloadVersion: number;
  readonly resolvedTheme: ResolvedTheme;
  readonly actionsRef: RefObject<BoardActionsHandle | null>;
  readonly onBoardStateChange: (state: BoardUiState) => void;
  readonly onChange: (content: string) => void;
  readonly onOpenExternalLink: (url: string) => void;
  readonly onError: (err: unknown) => void;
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

function hasVisibleElements(elements: readonly ExcalidrawElement[]): boolean {
  return elements.some((element) => !element.isDeleted);
}

function applyDotGridTransform(
  el: HTMLDivElement | null,
  scrollX: number,
  scrollY: number,
  zoomValue: number,
): void {
  if (!el) {
    return;
  }
  let step = BASE_DOT_SPACING * zoomValue;
  while (step < 12) {
    step *= 2;
  }
  const offsetX = (((scrollX * zoomValue) % step) + step) % step;
  const offsetY = (((scrollY * zoomValue) % step) + step) % step;
  el.style.backgroundSize = `${step}px ${step}px`;
  el.style.backgroundPosition = `${offsetX}px ${offsetY}px`;
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface BoardCanvasProps {
  readonly boardName: string;
  readonly content: string;
  readonly reloadVersion: number;
  readonly resolvedTheme: ResolvedTheme;
  readonly actionsRef: RefObject<BoardActionsHandle | null>;
  readonly onBoardStateChange: (state: BoardUiState) => void;
  readonly onChange: (content: string) => void;
  readonly onOpenExternalLink: (url: string) => void;
  readonly onError: (err: unknown) => void;
}

function BoardCanvas({
  boardName,
  content,
  reloadVersion,
  resolvedTheme,
  actionsRef,
  onBoardStateChange,
  onChange,
  onOpenExternalLink,
  onError,
}: BoardCanvasProps) {
  const [initialParse] = useState<ParseBoardResult>(() => parseBoardContent(content));
  const [parseError, setParseError] = useState<string | null>(
    initialParse.ok ? null : initialParse.error,
  );
  const [initialScene, setInitialScene] = useState<ParsedBoardScene | null>(
    initialParse.ok ? initialParse : null,
  );
  const [recoveryKey, setRecoveryKey] = useState(0);
  const [gridModeEnabled, setGridModeEnabled] = useState<boolean>(
    initialParse.ok ? initialParse.appState.gridModeEnabled : false,
  );

  const excalidrawAPIRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const dotGridRef = useRef<HTMLDivElement | null>(null);
  const loadedReloadVersionRef = useRef(reloadVersion);
  const lastSceneVersionRef = useRef<number>(initialParse.ok ? initialParse.sceneVersion : 0);
  const lastElementsHashRef = useRef<number>(initialParse.ok ? initialParse.elementsHash : 0);
  const lastFilesKeyRef = useRef<string>(initialParse.ok ? initialParse.filesKey : "");
  const lastViewBackgroundColorRef = useRef<string>(
    initialParse.ok ? initialParse.appState.viewBackgroundColor : "#ffffff",
  );
  const lastGridModeEnabledRef = useRef<boolean>(
    initialParse.ok ? initialParse.appState.gridModeEnabled : false,
  );
  const lastHasElementsRef = useRef<boolean>(
    initialParse.ok ? hasVisibleElements(initialParse.elements) : false,
  );
  const hasHydratedRef = useRef(false);
  const pendingDragSceneRef = useRef<PendingDragScene | null>(null);
  const dragSyncTimerRef = useRef<number | null>(null);

  const boardNameRef = useRef(boardName);
  boardNameRef.current = boardName;

  const resolvedThemeRef = useRef(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;

  const contentRef = useRef(content);
  contentRef.current = content;

  const onBoardStateChangeRef = useRef(onBoardStateChange);
  onBoardStateChangeRef.current = onBoardStateChange;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const onOpenExternalLinkRef = useRef(onOpenExternalLink);
  onOpenExternalLinkRef.current = onOpenExternalLink;

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const reportBoardUiState = useCallback((nextGridMode: boolean, nextHasElements: boolean) => {
    setGridModeEnabled(nextGridMode);
    onBoardStateChangeRef.current({
      gridModeEnabled: nextGridMode,
      hasElements: nextHasElements,
    });
  }, []);

  useEffect(() => {
    onBoardStateChangeRef.current({
      gridModeEnabled: lastGridModeEnabledRef.current,
      hasElements: lastHasElementsRef.current,
    });
  }, []);

  useEffect(() => {
    actionsRef.current = {
      exportPng: async () => {
        const api = excalidrawAPIRef.current;
        if (!api) {
          return;
        }
        const elements = api.getSceneElements();
        if (elements.length === 0) {
          return;
        }
        try {
          const appState = api.getAppState();
          const blob = await exportToBlob({
            elements,
            appState: {
              ...appState,
              exportBackground: true,
              exportWithDarkMode: resolvedThemeRef.current === "dark",
            },
            files: api.getFiles(),
            mimeType: "image/png",
          });
          triggerBlobDownload(blob, `${boardNameRef.current || "board"}.png`);
        } catch (err) {
          onErrorRef.current(err);
        }
      },
      exportSvg: async () => {
        const api = excalidrawAPIRef.current;
        if (!api) {
          return;
        }
        const elements = api.getSceneElements();
        if (elements.length === 0) {
          return;
        }
        try {
          const appState = api.getAppState();
          const svg = await exportToSvg({
            elements,
            appState: {
              ...appState,
              exportBackground: true,
              exportWithDarkMode: resolvedThemeRef.current === "dark",
            },
            files: api.getFiles(),
          });
          const markup = new XMLSerializer().serializeToString(svg);
          const blob = new Blob([markup], { type: "image/svg+xml;charset=utf-8" });
          triggerBlobDownload(blob, `${boardNameRef.current || "board"}.svg`);
        } catch (err) {
          onErrorRef.current(err);
        }
      },
      zoomToFit: () => {
        const api = excalidrawAPIRef.current;
        if (!api || api.getSceneElements().length === 0) {
          return;
        }
        api.scrollToContent(undefined, { fitToContent: true, animate: true });
      },
      toggleGrid: () => {
        const api = excalidrawAPIRef.current;
        if (!api) {
          return;
        }
        const appState = api.getAppState();
        const nextGridEnabled = !appState.gridModeEnabled;
        api.updateScene({
          appState: {
            gridModeEnabled: nextGridEnabled,
            gridSize: appState.gridSize || DEFAULT_GRID_SIZE,
            objectsSnapModeEnabled: false,
          },
        });
      },
    };
    return () => {
      actionsRef.current = null;
    };
  }, [actionsRef]);

  useEffect(() => {
    if (gridModeEnabled) {
      return;
    }
    const api = excalidrawAPIRef.current;
    if (!api) {
      return;
    }
    const appState = api.getAppState();
    applyDotGridTransform(dotGridRef.current, appState.scrollX, appState.scrollY, appState.zoom.value);
  }, [gridModeEnabled]);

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
      const nextHasElements = hasVisibleElements(parsed.elements);
      lastSceneVersionRef.current = parsed.sceneVersion;
      lastElementsHashRef.current = parsed.elementsHash;
      lastFilesKeyRef.current = parsed.filesKey;
      lastViewBackgroundColorRef.current = parsed.appState.viewBackgroundColor;
      lastGridModeEnabledRef.current = parsed.appState.gridModeEnabled;
      lastHasElementsRef.current = nextHasElements;
      reportBoardUiState(parsed.appState.gridModeEnabled, nextHasElements);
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
    lastViewBackgroundColorRef.current = parsed.appState.viewBackgroundColor;
    lastGridModeEnabledRef.current = parsed.appState.gridModeEnabled;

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
    const syncedAppState = api.getAppState();
    const syncedHasElements = hasVisibleElements(syncedElements);
    lastSceneVersionRef.current = getSceneVersion(syncedElements);
    lastElementsHashRef.current = hashElementsVersion(syncedElements);
    lastFilesKeyRef.current = getActiveFilesKey(syncedElements, api.getFiles());
    lastViewBackgroundColorRef.current = syncedAppState.viewBackgroundColor;
    lastGridModeEnabledRef.current = syncedAppState.gridModeEnabled;
    lastHasElementsRef.current = syncedHasElements;
    reportBoardUiState(syncedAppState.gridModeEnabled, syncedHasElements);
  }, [reloadVersion, clearPendingDragSync, reportBoardUiState]);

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
      const viewBackgroundColor = appState.viewBackgroundColor;
      const nextGridModeEnabled = appState.gridModeEnabled;
      const nextHasElements = hasVisibleElements(elements);

      if (
        nextGridModeEnabled !== lastGridModeEnabledRef.current ||
        nextHasElements !== lastHasElementsRef.current
      ) {
        lastHasElementsRef.current = nextHasElements;
        reportBoardUiState(nextGridModeEnabled, nextHasElements);
      }

      // Ignore Excalidraw's initial hydration callback so opening a board never dirties the buffer.
      if (!hasHydratedRef.current) {
        hasHydratedRef.current = true;
        lastSceneVersionRef.current = sceneVersion;
        lastElementsHashRef.current = elementsHash;
        lastFilesKeyRef.current = filesKey;
        lastViewBackgroundColorRef.current = viewBackgroundColor;
        lastGridModeEnabledRef.current = nextGridModeEnabled;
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
        filesKey === lastFilesKeyRef.current &&
        viewBackgroundColor === lastViewBackgroundColorRef.current &&
        nextGridModeEnabled === lastGridModeEnabledRef.current
      ) {
        if (!isInteracting && pendingDragSceneRef.current !== null) {
          flushPendingDragSync();
        }
        return;
      }

      lastSceneVersionRef.current = sceneVersion;
      lastElementsHashRef.current = elementsHash;
      lastFilesKeyRef.current = filesKey;
      lastViewBackgroundColorRef.current = viewBackgroundColor;
      lastGridModeEnabledRef.current = nextGridModeEnabled;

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
    [clearPendingDragSync, emitSerializedScene, flushPendingDragSync, reportBoardUiState],
  );

  const handleScrollChange = useCallback((scrollX: number, scrollY: number, zoom: Zoom) => {
    applyDotGridTransform(dotGridRef.current, scrollX, scrollY, zoom.value);
  }, []);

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
    <div className="saphren-board relative min-h-0 flex-1 overflow-hidden bg-surface">
      <Excalidraw
        key={recoveryKey}
        excalidrawAPI={(api) => {
          excalidrawAPIRef.current = api;
          const appState = api.getAppState();
          applyDotGridTransform(
            dotGridRef.current,
            appState.scrollX,
            appState.scrollY,
            appState.zoom.value,
          );
        }}
        initialData={initialData}
        theme={isDark ? "dark" : "light"}
        name={boardName}
        aiEnabled={false}
        autoFocus={false}
        UIOptions={BOARD_UI_OPTIONS}
        onChange={handleExcalidrawChange}
        onScrollChange={handleScrollChange}
        onPointerUp={flushPendingDragSync}
        onLinkOpen={handleLinkOpen}
      >
        <MainMenu>
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
      {!gridModeEnabled && (
        <div
          ref={dotGridRef}
          aria-hidden="true"
          className="saphren-board-dot-grid pointer-events-none absolute inset-0 z-[2]"
        />
      )}
    </div>
  );
}

export function BoardView({
  filePath,
  documentId,
  content,
  reloadVersion,
  resolvedTheme,
  actionsRef,
  onBoardStateChange,
  onChange,
  onOpenExternalLink,
  onError,
}: BoardViewProps) {
  const boardName = stripWorkspaceFileExtension(splitRelativePath(filePath).fileName);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <BoardCanvas
        key={documentId}
        boardName={boardName}
        content={content}
        reloadVersion={reloadVersion}
        resolvedTheme={resolvedTheme}
        actionsRef={actionsRef}
        onBoardStateChange={onBoardStateChange}
        onChange={onChange}
        onOpenExternalLink={onOpenExternalLink}
        onError={onError}
      />
    </div>
  );
}
