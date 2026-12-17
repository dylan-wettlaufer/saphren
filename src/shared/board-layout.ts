/**
 * Pure, framework-free layout and text-sizing pass for generated Excalidraw scenes.
 *
 * Ensures conservative text dimensions for Excalidraw's hand-drawn fonts (Excalifont / Virgil),
 * spacious shape containers, non-overlapping labeled arrow spacing, and `autoResize: true`
 * on all generated text elements.
 */

export const TEXT_WIDTH_FACTOR = 0.72;
export const TEXT_HEIGHT_FACTOR = 1.35;
export const TEXT_HORIZONTAL_PADDING = 24;
export const CONTAINER_HORIZONTAL_PADDING = 40;
export const CONTAINER_VERTICAL_PADDING = 28;
export const MIN_LABELED_ARROW_GAP = 120;
export const LABELED_ARROW_PADDING = 64;

const DEFAULT_FONT_SIZE = 20;
const MIN_UNLABELED_HORIZONTAL_GAP = 48;
const MIN_ADJACENT_ROW_GAP = 40;
const MIN_VERTICAL_GAP = 32;
const MIN_LABELED_VERTICAL_GAP = 80;
const LABELED_VERTICAL_PADDING = 48;
const ARROW_BINDING_GAP = 1;
const SUBGRAPH_PADDING = 24;

/** Conservative bounding box computed for a text label rendered in Excalidraw's hand-drawn font. */
export interface ConservativeTextBounds {
  readonly width: number;
  readonly height: number;
}

type BoardTextKind = "arrow" | "container" | "standalone";

interface BoardTextMeasureParams {
  readonly text: string;
  readonly fontSize: number;
  readonly fontFamily?: number;
  readonly lineHeight?: number;
  readonly kind: BoardTextKind;
}

/** Exact or heuristic text measurer returning pixel width and height for a label. */
export type BoardTextMeasurer = (params: BoardTextMeasureParams) => ConservativeTextBounds;

interface NormalizeBoardLayoutOptions {
  /**
   * Optional exact text measurer (such as Canvas 2D `ctx.measureText` after
   * `document.fonts.ready`). When provided, text `width` and `height` are set
   * tightly to the measured font metrics instead of expanding with conservative heuristics.
   */
  readonly measureText?: BoardTextMeasurer;
}

/** Structural subset of an Excalidraw element mutated by `normalizeBoardLayout`. */
export interface LayoutElementLike {
  readonly id: string;
  readonly type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
  angle?: number;
  strokeColor?: string;
  backgroundColor?: string;
  text?: string;
  originalText?: string;
  fontSize?: number;
  fontFamily?: number;
  lineHeight?: number;
  autoResize?: boolean;
  containerId?: string | null;
  points?: readonly (readonly [number, number])[];
  elbowed?: boolean;
  startBinding?: { elementId: string; focus?: number; gap?: number } | null;
  endBinding?: { elementId: string; focus?: number; gap?: number } | null;
  [key: string]: unknown;
}

interface RectSnapshot {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface HorizontalConstraint {
  readonly leftId: string;
  readonly rightId: string;
  readonly minGap: number;
}

interface VerticalConstraint {
  readonly topId: string;
  readonly bottomId: string;
  readonly minGap: number;
}

const SHAPE_CONTAINER_TYPES = new Set(["rectangle", "ellipse", "diamond"]);

/**
 * Conservatively estimates rendered text dimensions for Excalidraw's hand-drawn fonts
 * when a browser font measurer is unavailable:
 * - width: `ceil(longestLineLength * fontSize * 0.72)` (+ `24px` horizontal padding unless disabled for arrow labels)
 * - height: `ceil(lineCount * fontSize * 1.35)`
 */
export function measureConservativeText(
  text: string,
  fontSize = DEFAULT_FONT_SIZE,
  options?: { readonly includeHorizontalPadding?: boolean },
): ConservativeTextBounds {
  const safeFontSize = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : DEFAULT_FONT_SIZE;
  const includePadding = options?.includeHorizontalPadding ?? true;
  const lines = text.split(/\r?\n/);
  const lineCount = Math.max(1, lines.length);
  let longestLineLength = 0;
  for (const line of lines) {
    if (line.length > longestLineLength) {
      longestLineLength = line.length;
    }
  }

  return {
    width:
      Math.ceil(longestLineLength * safeFontSize * TEXT_WIDTH_FACTOR) +
      (includePadding ? TEXT_HORIZONTAL_PADDING : 0),
    height: Math.ceil(lineCount * safeFontSize * TEXT_HEIGHT_FACTOR),
  };
}

/** Computes the minimum horizontal spacing between nodes connected by a labeled arrow. */
export function computeLabeledArrowMinGap(labelWidth: number): number {
  return Math.max(MIN_LABELED_ARROW_GAP, Math.ceil(labelWidth) + LABELED_ARROW_PADDING);
}

function isShapeContainer(el: LayoutElementLike): boolean {
  return !el.isDeleted && SHAPE_CONTAINER_TYPES.has(el.type);
}

function isTransparentTitleBand(el: LayoutElementLike): boolean {
  return (
    el.type === "rectangle" &&
    el.strokeColor === "transparent" &&
    el.backgroundColor === "transparent"
  );
}

function centerOf(rect: RectSnapshot): { readonly x: number; readonly y: number } {
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
}

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function clamp(value: number, min: number, max: number): number {
  if (min > max) {
    return (min + max) / 2;
  }
  return Math.max(min, Math.min(max, value));
}

function computePolylineMidpoint(
  originX: number,
  originY: number,
  points: readonly (readonly [number, number])[],
): { readonly x: number; readonly y: number } {
  if (points.length === 0) {
    return { x: originX, y: originY };
  }
  if (points.length === 1) {
    return { x: originX + points[0]![0], y: originY + points[0]![1] };
  }

  const segLengths: number[] = [];
  let totalLength = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const dx = points[i + 1]![0] - points[i]![0];
    const dy = points[i + 1]![1] - points[i]![1];
    const len = Math.hypot(dx, dy);
    segLengths.push(len);
    totalLength += len;
  }

  if (totalLength === 0) {
    return { x: originX + points[0]![0], y: originY + points[0]![1] };
  }

  const half = totalLength / 2;
  let traversed = 0;
  for (let i = 0; i < segLengths.length; i += 1) {
    const segLen = segLengths[i]!;
    if (traversed + segLen >= half && segLen > 0) {
      const ratio = (half - traversed) / segLen;
      const p0 = points[i]!;
      const p1 = points[i + 1]!;
      return {
        x: originX + p0[0] + (p1[0] - p0[0]) * ratio,
        y: originY + p0[1] + (p1[1] - p0[1]) * ratio,
      };
    }
    traversed += segLen;
  }

  const last = points[points.length - 1]!;
  return { x: originX + last[0], y: originY + last[1] };
}

function computeAttachmentPoints(
  startRect: RectSnapshot,
  endRect: RectSnapshot,
): {
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
} {
  const startCenter = centerOf(startRect);
  const endCenter = centerOf(endRect);
  const dx = endCenter.x - startCenter.x;
  const dy = endCenter.y - startCenter.y;

  if (Math.abs(dx) >= Math.abs(dy)) {
    const startEdgeInsetY = Math.min(12, startRect.height / 4);
    const endEdgeInsetY = Math.min(12, endRect.height / 4);
    const startY = clamp(
      startCenter.y + dy * 0.15,
      startRect.y + startEdgeInsetY,
      startRect.y + startRect.height - startEdgeInsetY,
    );
    const endY = clamp(
      endCenter.y - dy * 0.2,
      endRect.y + endEdgeInsetY,
      endRect.y + endRect.height - endEdgeInsetY,
    );

    if (dx >= 0) {
      return {
        start: { x: startRect.x + startRect.width + ARROW_BINDING_GAP, y: startY },
        end: { x: endRect.x - ARROW_BINDING_GAP, y: endY },
      };
    }
    return {
      start: { x: startRect.x - ARROW_BINDING_GAP, y: startY },
      end: { x: endRect.x + endRect.width + ARROW_BINDING_GAP, y: endY },
    };
  }

  const startEdgeInsetX = Math.min(12, startRect.width / 4);
  const endEdgeInsetX = Math.min(12, endRect.width / 4);
  const startX = clamp(
    startCenter.x + dx * 0.15,
    startRect.x + startEdgeInsetX,
    startRect.x + startRect.width - startEdgeInsetX,
  );
  const endX = clamp(
    endCenter.x - dx * 0.2,
    endRect.x + endEdgeInsetX,
    endRect.x + endRect.width - endEdgeInsetX,
  );

  if (dy >= 0) {
    return {
      start: { x: startX, y: startRect.y + startRect.height + ARROW_BINDING_GAP },
      end: { x: endX, y: endRect.y - ARROW_BINDING_GAP },
    };
  }
  return {
    start: { x: startX, y: startRect.y - ARROW_BINDING_GAP },
    end: { x: endX, y: endRect.y + endRect.height + ARROW_BINDING_GAP },
  };
}

function updateArrowGeometryFromWorldPoints(
  arrow: LayoutElementLike,
  worldPoints: readonly { readonly x: number; readonly y: number }[],
): void {
  if (worldPoints.length === 0) {
    return;
  }
  const first = worldPoints[0]!;
  let minLocalX = 0;
  let maxLocalX = 0;
  let minLocalY = 0;
  let maxLocalY = 0;

  const localPoints: [number, number][] = worldPoints.map((pt) => {
    const lx = pt.x - first.x;
    const ly = pt.y - first.y;
    if (lx < minLocalX) minLocalX = lx;
    if (lx > maxLocalX) maxLocalX = lx;
    if (ly < minLocalY) minLocalY = ly;
    if (ly > maxLocalY) maxLocalY = ly;
    return [lx, ly];
  });

  arrow.x = first.x;
  arrow.y = first.y;
  arrow.points = localPoints;
  arrow.width = maxLocalX - minLocalX;
  arrow.height = maxLocalY - minLocalY;
}

/**
 * Normalizes text bounding boxes, container dimensions, node spacing for labeled arrows,
 * arrow endpoint attachments, and bound text centering on a list of Excalidraw elements.
 *
 * Returns new cloned element objects without mutating the input array or elements.
 */
export function normalizeBoardLayout<T extends LayoutElementLike>(
  elements: readonly T[],
  options?: NormalizeBoardLayoutOptions,
): T[] {
  if (elements.length === 0) {
    return [];
  }

  const exactMeasureText = options?.measureText;

  const working: T[] = elements.map((el) => ({
    ...el,
    ...(el.points ? { points: el.points.map((pt) => [pt[0], pt[1]] as [number, number]) } : {}),
    ...(el.startBinding ? { startBinding: { ...el.startBinding } } : {}),
    ...(el.endBinding ? { endBinding: { ...el.endBinding } } : {}),
  }));

  const byId = new Map<string, T>();
  const origRectById = new Map<string, RectSnapshot>();
  const origArrowPointsById = new Map<string, readonly { readonly x: number; readonly y: number }[]>();

  for (const el of working) {
    byId.set(el.id, el);
    origRectById.set(el.id, {
      x: el.x,
      y: el.y,
      width: el.width,
      height: el.height,
    });
    if ((el.type === "arrow" || el.type === "line") && Array.isArray(el.points)) {
      origArrowPointsById.set(
        el.id,
        el.points.map((pt) => ({ x: el.x + pt[0], y: el.y + pt[1] })),
      );
    }
  }

  // Map each container/arrow ID to its bound text element (if any).
  const boundTextByContainerId = new Map<string, T>();
  for (const el of working) {
    if (!el.isDeleted && el.type === "text" && typeof el.containerId === "string" && el.containerId) {
      boundTextByContainerId.set(el.containerId, el);
    }
  }

  // Phase 1: Size every text element (tight exact metrics when available, conservative Node fallback otherwise)
  // and enforce `autoResize: true`.
  for (const el of working) {
    if (el.isDeleted || el.type !== "text") {
      continue;
    }

    const container = typeof el.containerId === "string" ? byId.get(el.containerId) : undefined;
    const isShapeBound = container !== undefined && isShapeContainer(container);
    const isArrowBound =
      container !== undefined && (container.type === "arrow" || container.type === "line");
    const kind: BoardTextKind = isArrowBound
      ? "arrow"
      : isShapeBound
        ? "container"
        : "standalone";

    const sourceText =
      isShapeBound && typeof el.originalText === "string" && el.originalText.length > 0
        ? el.originalText
        : typeof el.text === "string"
          ? el.text
          : "";

    if (isShapeBound && typeof el.originalText === "string" && el.originalText.length > 0) {
      el.text = el.originalText;
    }

    const fontSize = el.fontSize ?? DEFAULT_FONT_SIZE;
    if (exactMeasureText) {
      const measured = exactMeasureText({
        text: sourceText,
        fontSize,
        fontFamily: el.fontFamily,
        lineHeight: el.lineHeight,
        kind,
      });
      el.width = measured.width;
      el.height = measured.height;
    } else {
      const measured = measureConservativeText(sourceText, fontSize, {
        // Never inflate arrow-bound text.width with extra horizontal padding; Excalidraw uses
        // text.width to mask out the arrow shaft, so padding belongs on node spacing instead.
        includeHorizontalPadding: !isArrowBound,
      });
      if (isArrowBound) {
        el.width = measured.width;
        el.height = measured.height;
      } else {
        el.width = Math.max(el.width || 0, measured.width);
        el.height = Math.max(el.height || 0, measured.height);
      }
    }
    el.autoResize = true;
  }

  // Detect background subgraph containers (unlabeled rectangles enclosing other shape centers).
  const allShapes = working.filter((el) => isShapeContainer(el) && !isTransparentTitleBand(el));
  const subgraphChildren = new Map<string, string[]>();

  for (const candidate of allShapes) {
    if (candidate.type !== "rectangle" || boundTextByContainerId.has(candidate.id)) {
      continue;
    }
    const candRect = origRectById.get(candidate.id)!;
    const enclosed: string[] = [];
    for (const other of allShapes) {
      if (other.id === candidate.id) {
        continue;
      }
      const otherCenter = centerOf(origRectById.get(other.id)!);
      if (
        otherCenter.x > candRect.x &&
        otherCenter.x < candRect.x + candRect.width &&
        otherCenter.y > candRect.y &&
        otherCenter.y < candRect.y + candRect.height
      ) {
        enclosed.push(other.id);
      }
    }
    if (enclosed.length > 0) {
      subgraphChildren.set(candidate.id, enclosed);
    }
  }

  const shapeNodes = allShapes.filter((el) => !subgraphChildren.has(el.id));
  const shapeNodeIds = new Set(shapeNodes.map((el) => el.id));

  // Phase 2: Expand shape containers to fit their bound text with comfortable border margins.
  for (const el of working) {
    if (!isShapeContainer(el)) {
      continue;
    }
    // Leave rotated swimlane headers intact so their vertical alignment is not distorted.
    if (isTransparentTitleBand(el) && typeof el.angle === "number" && Math.abs(el.angle) > 0.01) {
      continue;
    }
    const boundText = boundTextByContainerId.get(el.id);
    if (!boundText) {
      continue;
    }

    const requiredWidth = boundText.width + CONTAINER_HORIZONTAL_PADDING;
    const requiredHeight = boundText.height + CONTAINER_VERTICAL_PADDING;
    const nextWidth = Math.max(el.width || 0, requiredWidth);
    const nextHeight = Math.max(el.height || 0, requiredHeight);

    if (nextHeight > el.height) {
      el.y -= (nextHeight - el.height) / 2;
      el.height = nextHeight;
    }
    if (nextWidth > el.width) {
      el.width = nextWidth;
    }
  }

  // Phase 3: Build horizontal & vertical spacing constraints and relax node coordinates.
  const horizontalConstraints: HorizontalConstraint[] = [];
  const verticalConstraints: VerticalConstraint[] = [];
  const constrainedHorizontalPairs = new Set<string>();

  for (const el of working) {
    if (el.isDeleted || el.type !== "arrow") {
      continue;
    }
    const startId = el.startBinding?.elementId;
    const endId = el.endBinding?.elementId;
    if (!startId || !endId || startId === endId) {
      continue;
    }
    if (!shapeNodeIds.has(startId) || !shapeNodeIds.has(endId)) {
      continue;
    }

    const origStart = origRectById.get(startId)!;
    const origEnd = origRectById.get(endId)!;
    const startCenter = centerOf(origStart);
    const endCenter = centerOf(origEnd);
    const dx = Math.abs(endCenter.x - startCenter.x);
    const dy = Math.abs(endCenter.y - startCenter.y);

    const arrowLabel = boundTextByContainerId.get(el.id);

    const [leftId, rightId, origLeft, origRight] =
      startCenter.x <= endCenter.x
        ? [startId, endId, origStart, origEnd]
        : [endId, startId, origEnd, origStart];

    const origHorizGap = origRight.x - (origLeft.x + origLeft.width);

    if (arrowLabel && (dx >= dy * 0.5 || origHorizGap >= 0)) {
      const minGap = computeLabeledArrowMinGap(arrowLabel.width);
      horizontalConstraints.push({ leftId, rightId, minGap });
      constrainedHorizontalPairs.add(`${leftId}::${rightId}`);
    } else if (origHorizGap >= 0 && dx >= dy * 0.5) {
      const minGap = Math.max(MIN_UNLABELED_HORIZONTAL_GAP, Math.ceil(origHorizGap));
      horizontalConstraints.push({ leftId, rightId, minGap });
      constrainedHorizontalPairs.add(`${leftId}::${rightId}`);
    }

    if (dy > dx * 2) {
      const [topId, bottomId, origTop, origBottom] =
        startCenter.y <= endCenter.y
          ? [startId, endId, origStart, origEnd]
          : [endId, startId, origEnd, origStart];
      const origVertGap = origBottom.y - (origTop.y + origTop.height);
      if (arrowLabel) {
        const minGap = Math.max(
          MIN_LABELED_VERTICAL_GAP,
          Math.ceil(arrowLabel.height) + LABELED_VERTICAL_PADDING,
        );
        verticalConstraints.push({ topId, bottomId, minGap });
      } else if (origVertGap >= 0) {
        verticalConstraints.push({
          topId,
          bottomId,
          minGap: Math.max(MIN_VERTICAL_GAP, Math.ceil(origVertGap)),
        });
      }
    }
  }

  // Prevent widening a node from overlapping non-connected neighbors in the same row.
  for (let i = 0; i < shapeNodes.length; i += 1) {
    const a = shapeNodes[i]!;
    const origA = origRectById.get(a.id)!;
    for (let j = i + 1; j < shapeNodes.length; j += 1) {
      const b = shapeNodes[j]!;
      const origB = origRectById.get(b.id)!;

      if (!intervalsOverlap(origA.y, origA.y + origA.height, origB.y, origB.y + origB.height)) {
        continue;
      }

      const [leftId, rightId, origLeft, origRight] =
        origA.x <= origB.x ? [a.id, b.id, origA, origB] : [b.id, a.id, origB, origA];

      const origGap = origRight.x - (origLeft.x + origLeft.width);
      if (origGap >= 0 && !constrainedHorizontalPairs.has(`${leftId}::${rightId}`)) {
        horizontalConstraints.push({
          leftId,
          rightId,
          minGap: Math.max(MIN_ADJACENT_ROW_GAP, Math.ceil(origGap)),
        });
      }
    }
  }

  // Relax horizontal constraints (bounded iterations keep cycles safe).
  const maxIterations = Math.max(1, shapeNodes.length);
  for (let iter = 0; iter < maxIterations; iter += 1) {
    let changed = false;
    for (const { leftId, rightId, minGap } of horizontalConstraints) {
      const left = byId.get(leftId);
      const right = byId.get(rightId);
      if (!left || !right) {
        continue;
      }
      const requiredX = left.x + left.width + minGap;
      if (right.x < requiredX) {
        right.x = requiredX;
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }

  // Prevent vertical collisions between vertically stacked nodes whose horizontal spans overlap.
  for (let i = 0; i < shapeNodes.length; i += 1) {
    const a = shapeNodes[i]!;
    const origA = origRectById.get(a.id)!;
    for (let j = i + 1; j < shapeNodes.length; j += 1) {
      const b = shapeNodes[j]!;
      const origB = origRectById.get(b.id)!;

      if (!intervalsOverlap(a.x, a.x + a.width, b.x, b.x + b.width)) {
        continue;
      }

      const [topId, bottomId, origTop, origBottom] =
        origA.y <= origB.y ? [a.id, b.id, origA, origB] : [b.id, a.id, origB, origA];

      const origGap = origBottom.y - (origTop.y + origTop.height);
      if (origGap >= 0) {
        verticalConstraints.push({
          topId,
          bottomId,
          minGap: Math.max(MIN_VERTICAL_GAP, Math.ceil(origGap)),
        });
      }
    }
  }

  for (let iter = 0; iter < maxIterations; iter += 1) {
    let changed = false;
    for (const { topId, bottomId, minGap } of verticalConstraints) {
      const top = byId.get(topId);
      const bottom = byId.get(bottomId);
      if (!top || !bottom) {
        continue;
      }
      const requiredY = top.y + top.height + minGap;
      if (bottom.y < requiredY) {
        bottom.y = requiredY;
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }

  // Phase 4: Refit any enclosing subgraph containers and their title bands.
  for (const [subgraphId, childIds] of subgraphChildren.entries()) {
    const subgraph = byId.get(subgraphId);
    const origSub = origRectById.get(subgraphId);
    if (!subgraph || !origSub) {
      continue;
    }

    let minChildX = Number.POSITIVE_INFINITY;
    let minChildY = Number.POSITIVE_INFINITY;
    let maxChildX = Number.NEGATIVE_INFINITY;
    let maxChildY = Number.NEGATIVE_INFINITY;
    let origMinChildY = Number.POSITIVE_INFINITY;

    for (const childId of childIds) {
      const child = byId.get(childId);
      const origChild = origRectById.get(childId);
      if (!child || !origChild) {
        continue;
      }
      minChildX = Math.min(minChildX, child.x);
      minChildY = Math.min(minChildY, child.y);
      maxChildX = Math.max(maxChildX, child.x + child.width);
      maxChildY = Math.max(maxChildY, child.y + child.height);
      origMinChildY = Math.min(origMinChildY, origChild.y);
    }

    if (!Number.isFinite(minChildX)) {
      continue;
    }

    const headerAllowance = Math.max(SUBGRAPH_PADDING, origMinChildY - origSub.y);
    const titleBand = byId.get(`${subgraphId}__title`);
    const minWidthForTitle = titleBand ? titleBand.width + SUBGRAPH_PADDING : 0;

    const nextX = Math.min(subgraph.x, minChildX - SUBGRAPH_PADDING);
    const nextY = Math.min(subgraph.y, minChildY - headerAllowance);
    const contentWidth = maxChildX + SUBGRAPH_PADDING - nextX;
    const nextWidth = Math.max(contentWidth, minWidthForTitle);
    const nextHeight = maxChildY + SUBGRAPH_PADDING - nextY;

    subgraph.x = nextX;
    subgraph.y = nextY;
    subgraph.width = nextWidth;
    subgraph.height = nextHeight;

    if (titleBand && isTransparentTitleBand(titleBand)) {
      titleBand.x = subgraph.x + (subgraph.width - titleBand.width) / 2;
      titleBand.y = subgraph.y;
    }
  }

  // Phase 5: Re-attach arrows to updated container edges so arrows never overlap boxes or arrowheads.
  for (const el of working) {
    if (el.isDeleted || (el.type !== "arrow" && el.type !== "line")) {
      continue;
    }

    const startEl = el.startBinding?.elementId ? byId.get(el.startBinding.elementId) : undefined;
    const endEl = el.endBinding?.elementId ? byId.get(el.endBinding.elementId) : undefined;
    const origWorldPoints = origArrowPointsById.get(el.id);

    if (startEl && endEl && startEl.id !== endEl.id) {
      const { start, end } = computeAttachmentPoints(startEl, endEl);
      if (el.startBinding) {
        el.startBinding.gap = ARROW_BINDING_GAP;
      }
      if (el.endBinding) {
        el.endBinding.gap = ARROW_BINDING_GAP;
      }

      if (el.elbowed && origWorldPoints && origWorldPoints.length > 2) {
        const isHorizontal = Math.abs(end.x - start.x) >= Math.abs(end.y - start.y);
        if (isHorizontal) {
          if (Math.abs(start.y - end.y) < 0.5) {
            updateArrowGeometryFromWorldPoints(el, [start, end]);
          } else {
            const midX = (start.x + end.x) / 2;
            updateArrowGeometryFromWorldPoints(el, [
              start,
              { x: midX, y: start.y },
              { x: midX, y: end.y },
              end,
            ]);
          }
        } else if (Math.abs(start.x - end.x) < 0.5) {
          updateArrowGeometryFromWorldPoints(el, [start, end]);
        } else {
          const midY = (start.y + end.y) / 2;
          updateArrowGeometryFromWorldPoints(el, [
            start,
            { x: start.x, y: midY },
            { x: end.x, y: midY },
            end,
          ]);
        }
      } else if (origWorldPoints && origWorldPoints.length > 2) {
        const origStart = origWorldPoints[0]!;
        const origEnd = origWorldPoints[origWorldPoints.length - 1]!;
        const startDx = start.x - origStart.x;
        const startDy = start.y - origStart.y;
        const endDx = end.x - origEnd.x;
        const endDy = end.y - origEnd.y;
        const lastIndex = origWorldPoints.length - 1;

        const nextWorldPoints = origWorldPoints.map((pt, index) => {
          if (index === 0) return start;
          if (index === lastIndex) return end;
          const t = index / lastIndex;
          return {
            x: pt.x + startDx * (1 - t) + endDx * t,
            y: pt.y + startDy * (1 - t) + endDy * t,
          };
        });
        updateArrowGeometryFromWorldPoints(el, nextWorldPoints);
      } else {
        updateArrowGeometryFromWorldPoints(el, [start, end]);
      }
    } else if (startEl && origWorldPoints && origWorldPoints.length > 0) {
      const origStartRect = origRectById.get(startEl.id)!;
      const dx = startEl.x + startEl.width / 2 - (origStartRect.x + origStartRect.width / 2);
      const dy = startEl.y + startEl.height / 2 - (origStartRect.y + origStartRect.height / 2);
      el.x += dx;
      el.y += dy;
    } else if (endEl && origWorldPoints && origWorldPoints.length > 0) {
      const origEndRect = origRectById.get(endEl.id)!;
      const dx = endEl.x + endEl.width / 2 - (origEndRect.x + origEndRect.width / 2);
      const dy = endEl.y + endEl.height / 2 - (origEndRect.y + origEndRect.height / 2);
      el.x += dx;
      el.y += dy;
    }
  }

  // Phase 6: Re-center all bound text elements inside their shapes or along their arrows.
  for (const el of working) {
    if (el.isDeleted || el.type !== "text" || typeof el.containerId !== "string" || !el.containerId) {
      continue;
    }
    const container = byId.get(el.containerId);
    if (!container) {
      continue;
    }

    if (isShapeContainer(container)) {
      el.x = container.x + (container.width - el.width) / 2;
      el.y = container.y + (container.height - el.height) / 2;
      continue;
    }

    if ((container.type === "arrow" || container.type === "line") && Array.isArray(container.points)) {
      const mid = computePolylineMidpoint(container.x, container.y, container.points);
      el.x = mid.x - el.width / 2;
      el.y = mid.y - el.height / 2;
    }
  }

  return working;
}
