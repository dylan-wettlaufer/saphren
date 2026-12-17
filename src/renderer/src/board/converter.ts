import {
  convertToExcalidrawElements,
  exportToCanvas,
  FONT_FAMILY,
  restore,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/data/transform";
import type { ImportedDataState } from "@excalidraw/excalidraw/data/types";
import type {
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import {
  measureConservativeText,
  normalizeBoardLayout,
  type BoardTextMeasurer,
  type LayoutElementLike,
} from "@shared/board-layout";
import type {
  BoardConversionErrorCode,
  BoardConversionRequest,
  BoardConversionResponse,
  BoardMermaidConfig,
} from "@shared/ipc";

const APPEND_VERTICAL_GAP_PX = 80;
const DEFAULT_EXCALIDRAW_LINE_HEIGHT = 1.25;

const FONT_FAMILY_NAME_BY_ID: ReadonlyMap<number, string> = new Map(
  Object.entries(FONT_FAMILY).map(([name, id]) => [id, name]),
);

let measureCanvasCtx: CanvasRenderingContext2D | null = null;
const loadedFontFamilyCache = new Set<number>();

type MermaidModule = typeof import("@excalidraw/mermaid-to-excalidraw");
let mermaidModulePromise: Promise<MermaidModule> | null = null;

function getPrimaryFontFamilyName(fontFamily?: number): string {
  return (fontFamily !== undefined ? FONT_FAMILY_NAME_BY_ID.get(fontFamily) : undefined) ?? "Excalifont";
}

function getExcalidrawFontString(fontSize: number, fontFamily?: number): string {
  const familyName = getPrimaryFontFamilyName(fontFamily);
  const quoted = /\s/.test(familyName) ? `"${familyName}"` : familyName;
  return `${fontSize}px ${quoted}, Xiaolai, sans-serif`;
}

function isExcalidrawFontLoaded(fontFamily?: number): boolean {
  const familyName = getPrimaryFontFamilyName(fontFamily);
  if (familyName === "Helvetica") {
    return true;
  }
  if (typeof document === "undefined" || !document.fonts) {
    return false;
  }
  for (const face of document.fonts) {
    if (face.status === "loaded" && face.family.replace(/^["']|["']$/g, "") === familyName) {
      return true;
    }
  }
  return false;
}

function getMeasureCanvasContext(): CanvasRenderingContext2D | null {
  if (measureCanvasCtx) {
    return measureCanvasCtx;
  }
  if (typeof document === "undefined") {
    return null;
  }
  const canvas = document.createElement("canvas");
  measureCanvasCtx = canvas.getContext("2d");
  return measureCanvasCtx;
}

/**
 * Ensures Excalidraw's bundled font faces (e.g. Excalifont / Virgil) are registered and loaded
 * into `document.fonts` before running Canvas 2D `measureText`.
 */
async function ensureExcalidrawFontsLoaded(
  elements: readonly ExcalidrawElement[],
): Promise<void> {
  if (typeof document === "undefined") {
    return;
  }

  const textElements = elements.filter(
    (el): el is NonDeletedExcalidrawElement => !el.isDeleted && el.type === "text",
  );
  const familiesToLoad = new Set<number>();
  if (textElements.length === 0) {
    familiesToLoad.add(FONT_FAMILY.Excalifont);
  } else {
    for (const el of textElements) {
      if ("fontFamily" in el && typeof el.fontFamily === "number") {
        familiesToLoad.add(el.fontFamily);
      }
    }
  }

  const uncachedFamilies = Array.from(familiesToLoad).filter(
    (family) => !loadedFontFamilyCache.has(family) || !isExcalidrawFontLoaded(family),
  );

  if (uncachedFamilies.length > 0) {
    try {
      const probeElements =
        textElements.length > 0
          ? textElements
          : convertToExcalidrawElements([
              {
                type: "text",
                x: 0,
                y: 0,
                text: "AaBbCc0123",
                fontSize: 20,
                fontFamily: FONT_FAMILY.Excalifont,
              },
            ]);
      // exportToCanvas invokes Excalidraw's internal Fonts.loadElementsFonts(), registering
      // local @font-face entries from window.EXCALIDRAW_ASSET_PATH into document.fonts.
      await exportToCanvas({
        elements: probeElements,
        files: {},
        appState: {},
      });
      for (const family of uncachedFamilies) {
        if (isExcalidrawFontLoaded(family)) {
          loadedFontFamilyCache.add(family);
        }
      }
    } catch {
      // Fall back gracefully if offscreen font loading fails in a restricted environment.
    }
  }

  try {
    await document.fonts?.ready;
  } catch {
    // Ignore FontFaceSet errors and fall back to conservative heuristics if needed.
  }
}

function createCanvasTextMeasurer(): BoardTextMeasurer | undefined {
  const ctx = getMeasureCanvasContext();
  if (!ctx) {
    return undefined;
  }

  return ({ text, fontSize, fontFamily, lineHeight, kind }) => {
    const safeFontSize = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 20;
    const safeLineHeight =
      lineHeight !== undefined && Number.isFinite(lineHeight) && lineHeight > 0
        ? lineHeight
        : DEFAULT_EXCALIDRAW_LINE_HEIGHT;

    // Verify the requested Excalidraw FontFace is loaded (checking FontFaceSet directly so
    // generic `sans-serif` fallbacks never mask an unloaded Excalifont face).
    if (!isExcalidrawFontLoaded(fontFamily)) {
      return measureConservativeText(text, safeFontSize, {
        includeHorizontalPadding: kind !== "arrow",
      });
    }

    ctx.font = getExcalidrawFontString(safeFontSize, fontFamily);
    const lines = text.split(/\r?\n/);
    let maxWidth = 0;
    for (const line of lines) {
      const measured = ctx.measureText(line).width;
      if (measured > maxWidth) {
        maxWidth = measured;
      }
    }

    return {
      width: Math.ceil(maxWidth),
      height: Math.ceil(Math.max(1, lines.length) * safeFontSize * safeLineHeight),
    };
  };
}

class ConversionFailure extends Error {
  readonly code: BoardConversionErrorCode;

  constructor(code: BoardConversionErrorCode, message: string) {
    super(message);
    this.name = "ConversionFailure";
    this.code = code;
  }
}

function loadMermaidToExcalidraw(): Promise<MermaidModule> {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import("@excalidraw/mermaid-to-excalidraw");
  }
  return mermaidModulePromise;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHydratedExcalidrawElement(raw: Record<string, unknown>): boolean {
  // Skeleton-only fields require convertToExcalidrawElements expansion.
  if ("label" in raw || "start" in raw || "end" in raw || "children" in raw) {
    return false;
  }
  return (
    typeof raw.id === "string" &&
    raw.id.length > 0 &&
    typeof raw.type === "string" &&
    typeof raw.version === "number" &&
    typeof raw.versionNonce === "number" &&
    typeof raw.seed === "number" &&
    typeof raw.isDeleted === "boolean"
  );
}

function validateElementsInput(
  rawElements: readonly Record<string, unknown>[],
): readonly Record<string, unknown>[] {
  for (let i = 0; i < rawElements.length; i += 1) {
    const item = rawElements[i];
    if (!isPlainRecord(item)) {
      throw new ConversionFailure(
        "InvalidElements",
        `Element at index ${i} must be a JSON object.`,
      );
    }
    if (typeof item.type !== "string" || item.type.trim().length === 0) {
      throw new ConversionFailure(
        "InvalidElements",
        `Element at index ${i} must include a non-empty string "type" field.`,
      );
    }
  }
  return rawElements;
}

function parseExistingBoard(rawContent: string): {
  readonly elements: readonly OrderedExcalidrawElement[];
  readonly appState: ReturnType<typeof restore>["appState"];
  readonly files: BinaryFiles;
} {
  const trimmed = rawContent.trim();
  if (trimmed.length === 0) {
    const empty = restore(null, null, null, { repairBindings: true });
    return {
      elements: empty.elements,
      appState: empty.appState,
      files: empty.files,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Invalid JSON";
    throw new ConversionFailure("InvalidBoard", `Existing board JSON is invalid: ${detail}`);
  }

  if (!isPlainRecord(parsed)) {
    throw new ConversionFailure("InvalidBoard", "Existing board file must contain a JSON object.");
  }
  if (parsed.type !== undefined && parsed.type !== "excalidraw") {
    throw new ConversionFailure(
      "InvalidBoard",
      'Existing board file must have "type": "excalidraw".',
    );
  }
  if (parsed.elements !== undefined && !Array.isArray(parsed.elements)) {
    throw new ConversionFailure("InvalidBoard", 'Existing board "elements" field must be an array.');
  }

  const rawData: ImportedDataState = {
    elements: (parsed.elements as ImportedDataState["elements"]) ?? [],
    appState: isPlainRecord(parsed.appState)
      ? (parsed.appState as ImportedDataState["appState"])
      : {},
    files: isPlainRecord(parsed.files) ? (parsed.files as BinaryFiles) : {},
  };

  const restored = restore(rawData, null, null, { repairBindings: true });
  return {
    elements: restored.elements,
    appState: restored.appState,
    files: restored.files,
  };
}

interface ElementBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function computeElementsBounds(elements: readonly ExcalidrawElement[]): ElementBounds | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const el of elements) {
    if (el.isDeleted) {
      continue;
    }

    if ("points" in el && Array.isArray(el.points) && el.points.length > 0) {
      for (const point of el.points) {
        const px = el.x + point[0];
        const py = el.y + point[1];
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
      continue;
    }

    const x1 = el.x;
    const y1 = el.y;
    const x2 = el.x + el.width;
    const y2 = el.y + el.height;
    minX = Math.min(minX, x1, x2);
    minY = Math.min(minY, y1, y2);
    maxX = Math.max(maxX, x1, x2);
    maxY = Math.max(maxY, y1, y2);
  }

  if (!Number.isFinite(minX)) {
    return null;
  }
  return { minX, minY, maxX, maxY };
}

function allocateUniqueId(baseId: string, usedIds: Set<string>): string {
  if (!usedIds.has(baseId)) {
    usedIds.add(baseId);
    return baseId;
  }
  for (let suffix = 1; ; suffix += 1) {
    const candidate = `${baseId}-${suffix}`;
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
}

function prepareElementsForAppend(
  existingElements: readonly ExcalidrawElement[],
  incomingElements: readonly ExcalidrawElement[],
): ExcalidrawElement[] {
  const existingBounds = computeElementsBounds(existingElements);
  const incomingBounds = computeElementsBounds(incomingElements);

  const dx = existingBounds && incomingBounds ? existingBounds.minX - incomingBounds.minX : 0;
  const dy =
    existingBounds && incomingBounds
      ? existingBounds.maxY + APPEND_VERTICAL_GAP_PX - incomingBounds.minY
      : 0;

  const usedIds = new Set<string>();
  const usedGroupIds = new Set<string>();
  for (const el of existingElements) {
    usedIds.add(el.id);
    for (const groupId of el.groupIds) {
      usedGroupIds.add(groupId);
    }
  }

  const idMap = new Map<string, string>();
  const groupIdMap = new Map<string, string>();
  for (const el of incomingElements) {
    idMap.set(el.id, allocateUniqueId(el.id, usedIds));
    for (const groupId of el.groupIds) {
      if (!groupIdMap.has(groupId)) {
        groupIdMap.set(groupId, allocateUniqueId(groupId, usedGroupIds));
      }
    }
  }

  return incomingElements.map((el) => {
    const nextId = idMap.get(el.id) ?? el.id;
    const nextGroupIds = el.groupIds.map((gid) => groupIdMap.get(gid) ?? gid);
    const nextFrameId = el.frameId ? (idMap.get(el.frameId) ?? el.frameId) : el.frameId;
    const nextBoundElements = el.boundElements
      ? el.boundElements.map((binding) => ({
          ...binding,
          id: idMap.get(binding.id) ?? binding.id,
        }))
      : el.boundElements;

    const updated: Record<string, unknown> = {
      ...el,
      id: nextId,
      x: el.x + dx,
      y: el.y + dy,
      groupIds: nextGroupIds,
      frameId: nextFrameId,
      boundElements: nextBoundElements,
    };

    if ("containerId" in el && typeof el.containerId === "string") {
      updated.containerId = idMap.get(el.containerId) ?? el.containerId;
    }
    if ("startBinding" in el && el.startBinding) {
      updated.startBinding = {
        ...el.startBinding,
        elementId: idMap.get(el.startBinding.elementId) ?? el.startBinding.elementId,
      };
    }
    if ("endBinding" in el && el.endBinding) {
      updated.endBinding = {
        ...el.endBinding,
        elementId: idMap.get(el.endBinding.elementId) ?? el.endBinding.elementId,
      };
    }

    return updated as unknown as ExcalidrawElement;
  });
}

function buildMermaidConfig(config?: BoardMermaidConfig) {
  if (!config) {
    return undefined;
  }
  return {
    ...(config.elbow !== undefined ? { elbow: config.elbow } : {}),
    ...(config.fontSize !== undefined
      ? { themeVariables: { fontSize: `${config.fontSize}px` } }
      : {}),
  };
}

/**
 * Converts a Mermaid definition or Excalidraw elements/skeletons payload into
 * serialized `.excalidraw` v2 JSON using Chromium's DOM and Canvas font metrics.
 */
async function convertBoardRequest(
  request: BoardConversionRequest,
): Promise<BoardConversionResponse> {
  try {
    let incomingElements: readonly ExcalidrawElement[] = [];
    let generatedFiles: BinaryFiles = {};

    if (request.mermaid !== undefined) {
      const trimmed = request.mermaid.trim();
      if (trimmed.length === 0) {
        throw new ConversionFailure("InvalidMermaid", "Mermaid diagram definition cannot be empty.");
      }

      const { parseMermaidToExcalidraw } = await loadMermaidToExcalidraw();
      let parsed: Awaited<ReturnType<typeof parseMermaidToExcalidraw>>;
      try {
        parsed = await parseMermaidToExcalidraw(trimmed, buildMermaidConfig(request.mermaidConfig));
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new ConversionFailure("InvalidMermaid", `Failed to parse Mermaid diagram: ${detail}`);
      }

      try {
        incomingElements = convertToExcalidrawElements(
          parsed.elements as unknown as ExcalidrawElementSkeleton[],
        );
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new ConversionFailure(
          "ConversionFailed",
          `Failed to convert Mermaid elements: ${detail}`,
        );
      }

      if (parsed.files && isPlainRecord(parsed.files)) {
        generatedFiles = parsed.files;
      }
    } else if (request.elements !== undefined) {
      const validated = validateElementsInput(request.elements);
      if (validated.length === 0) {
        incomingElements = [];
      } else if (validated.every(isHydratedExcalidrawElement)) {
        const restored = restore(
          { elements: validated as unknown as ImportedDataState["elements"] },
          null,
          null,
          { repairBindings: true },
        );
        incomingElements = restored.elements;
      } else {
        try {
          incomingElements = convertToExcalidrawElements(
            validated as unknown as ExcalidrawElementSkeleton[],
            { regenerateIds: false },
          );
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new ConversionFailure(
            "InvalidElements",
            `Failed to convert Excalidraw elements: ${detail}`,
          );
        }
      }
    }

    // Load Excalidraw fonts (Excalifont, etc.) before measuring so Canvas 2D metrics match
    // what BoardView renders pixel-for-pixel (tight arrow masks, non-clipping box containers).
    let normalizedIncoming: readonly ExcalidrawElement[] = incomingElements;
    if (incomingElements.length > 0) {
      const restoredIncoming = restore(
        { elements: incomingElements as unknown as ImportedDataState["elements"] },
        null,
        null,
        { repairBindings: true },
      ).elements;
      await ensureExcalidrawFontsLoaded(restoredIncoming);
      normalizedIncoming = normalizeBoardLayout(
        restoredIncoming as unknown as LayoutElementLike[],
        { measureText: createCanvasTextMeasurer() },
      ) as unknown as ExcalidrawElement[];
    }

    const existing =
      request.existingContent !== undefined ? parseExistingBoard(request.existingContent) : null;
    const isAppend = request.mode === "append" && existing !== null;

    const mergedRawElements: readonly ExcalidrawElement[] = isAppend
      ? [...existing.elements, ...prepareElementsForAppend(existing.elements, normalizedIncoming)]
      : normalizedIncoming;

    const mergedRawAppState: Record<string, unknown> = {
      ...(existing
        ? {
            gridSize: existing.appState.gridSize,
            gridStep: existing.appState.gridStep,
            gridModeEnabled: existing.appState.gridModeEnabled,
            viewBackgroundColor: existing.appState.viewBackgroundColor,
          }
        : { gridSize: null }),
      ...(request.appState && isPlainRecord(request.appState) ? request.appState : {}),
    };

    const mergedRawFiles: BinaryFiles = {
      ...(isAppend ? existing.files : {}),
      ...generatedFiles,
      ...(request.files && isPlainRecord(request.files) ? (request.files as BinaryFiles) : {}),
    };

    const restoredScene = restore(
      {
        elements: mergedRawElements as unknown as ImportedDataState["elements"],
        appState: mergedRawAppState as ImportedDataState["appState"],
        files: mergedRawFiles,
      },
      null,
      null,
      { repairBindings: true },
    );

    const serialized = `${serializeAsJSON(
      restoredScene.elements,
      restoredScene.appState,
      restoredScene.files,
      "local",
    )}\n`;

    const elementCount = restoredScene.elements.filter((el) => !el.isDeleted).length;
    const fileCount = Object.keys(restoredScene.files).length;

    return {
      requestId: request.requestId,
      ok: true,
      content: serialized,
      elementCount,
      fileCount,
    };
  } catch (err) {
    if (err instanceof ConversionFailure) {
      return {
        requestId: request.requestId,
        ok: false,
        code: err.code,
        error: err.message,
      };
    }
    const detail = err instanceof Error ? err.message : String(err);
    return {
      requestId: request.requestId,
      ok: false,
      code: "ConversionFailed",
      error: `Board conversion failed: ${detail}`,
    };
  }
}

/**
 * Registers the renderer-side IPC listener for `board:convert-request` and
 * notifies the main process that this window is ready to serve conversions.
 */
export function registerBoardConverterListener(): () => void {
  const unsubscribe = window.saphren.board.onConvertRequest((request) => {
    void convertBoardRequest(request).then((response) => {
      window.saphren.board.sendConvertResponse(response);
    });
  });
  window.saphren.board.signalConverterReady();
  return unsubscribe;
}
