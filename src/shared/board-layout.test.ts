import { describe, expect, it } from "vitest";
import {
  computeLabeledArrowMinGap,
  CONTAINER_HORIZONTAL_PADDING,
  CONTAINER_VERTICAL_PADDING,
  LABELED_ARROW_PADDING,
  measureConservativeText,
  MIN_LABELED_ARROW_GAP,
  normalizeBoardLayout,
  TEXT_HEIGHT_FACTOR,
  TEXT_HORIZONTAL_PADDING,
  TEXT_WIDTH_FACTOR,
  type LayoutElementLike,
} from "./board-layout";

function makeRect(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
): LayoutElementLike {
  return { id, type: "rectangle", x, y, width, height };
}

function makeBoundText(
  id: string,
  containerId: string,
  text: string,
  options: { fontSize?: number; width?: number; height?: number; autoResize?: boolean } = {},
): LayoutElementLike {
  return {
    id,
    type: "text",
    containerId,
    text,
    originalText: text,
    fontSize: options.fontSize ?? 20,
    x: 0,
    y: 0,
    width: options.width ?? 60,
    height: options.height ?? 20,
    autoResize: options.autoResize ?? false,
  };
}

function makeArrow(
  id: string,
  startId: string,
  endId: string,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): LayoutElementLike {
  return {
    id,
    type: "arrow",
    x: startX,
    y: startY,
    width: Math.abs(endX - startX),
    height: Math.abs(endY - startY),
    points: [
      [0, 0],
      [endX - startX, endY - startY],
    ],
    startBinding: { elementId: startId, focus: 0, gap: 1 },
    endBinding: { elementId: endId, focus: 0, gap: 1 },
  };
}

describe("board-layout", () => {
  it("measures text width and height conservatively for Excalidraw hand-drawn fonts", () => {
    const singleLine = measureConservativeText("Streamable HTTP", 20);
    expect(singleLine.width).toBe(
      Math.ceil("Streamable HTTP".length * 20 * TEXT_WIDTH_FACTOR) + TEXT_HORIZONTAL_PADDING,
    );
    expect(singleLine.height).toBe(Math.ceil(1 * 20 * TEXT_HEIGHT_FACTOR));

    const multiLine = measureConservativeText("Renderer UI\n(src/renderer)", 20);
    expect(multiLine.width).toBe(
      Math.ceil("(src/renderer)".length * 20 * TEXT_WIDTH_FACTOR) + TEXT_HORIZONTAL_PADDING,
    );
    expect(multiLine.height).toBe(Math.ceil(2 * 20 * TEXT_HEIGHT_FACTOR));
  });

  it("expands rectangle containers beyond multi-word node label bounds, enforces labeled arrow spacing, and sets autoResize: true on all text elements", () => {
    // Mirrors the tight dimensions previously emitted by Pele/Excalidraw for the Saphren architecture diagram.
    const input: LayoutElementLike[] = [
      makeRect("node-ui", 8, 144, 157, 76),
      makeBoundText("text-ui", "node-ui", "Renderer UI\n(src/renderer)", {
        width: 109,
        height: 50,
        autoResize: false,
      }),

      makeRect("node-preload", 393, 144, 168, 76),
      makeBoundText("text-preload", "node-preload", "Preload Bridge\n(src/preload)", {
        width: 121,
        height: 50,
        autoResize: false,
      }),

      makeRect("node-main", 742, 144, 158, 76),
      makeBoundText("text-main", "node-main", "Electron Main\n(src/main)", {
        width: 115,
        height: 50,
        autoResize: false,
      }),

      makeArrow("arrow-bridge", "node-ui", "node-preload", 166, 182, 392, 182),
      makeBoundText("label-bridge", "arrow-bridge", "window.saphren", {
        width: 130,
        height: 25,
        autoResize: false,
      }),

      makeArrow("arrow-ipc", "node-preload", "node-main", 562, 182, 741, 182),
      makeBoundText("label-ipc", "arrow-ipc", "Typed IPC\n(src/shared)", {
        width: 94,
        height: 50,
        autoResize: false,
      }),

      {
        id: "standalone-note",
        type: "text",
        x: 10,
        y: 10,
        width: 50,
        height: 20,
        text: "Saphren Architecture",
        fontSize: 20,
        autoResize: false,
      },
    ];

    const normalized = normalizeBoardLayout(input);
    const byId = new Map(normalized.map((el) => [el.id, el]));

    // 1. Every text element gets conservative dimensions and autoResize: true,
    //    with NO extra horizontal padding on arrow-bound text.width.
    for (const el of normalized.filter((item) => item.type === "text")) {
      const container = el.containerId ? byId.get(el.containerId) : undefined;
      const isArrowLabel = container?.type === "arrow";
      const expected = measureConservativeText(el.text!, el.fontSize, {
        includeHorizontalPadding: !isArrowLabel,
      });
      expect(el.autoResize).toBe(true);
      if (isArrowLabel) {
        expect(el.width).toBe(expected.width);
      } else {
        expect(el.width).toBeGreaterThanOrEqual(expected.width);
      }
      expect(el.height).toBeGreaterThanOrEqual(expected.height);
    }

    // 2. Every rectangle container is strictly wider and taller than its bound text by at least 40px / 28px.
    for (const [rectId, textId] of [
      ["node-ui", "text-ui"],
      ["node-preload", "text-preload"],
      ["node-main", "text-main"],
    ] as const) {
      const rect = byId.get(rectId)!;
      const text = byId.get(textId)!;
      expect(rect.width).toBeGreaterThan(text.width);
      expect(rect.width).toBeGreaterThanOrEqual(text.width + CONTAINER_HORIZONTAL_PADDING);
      expect(rect.height).toBeGreaterThan(text.height);
      expect(rect.height).toBeGreaterThanOrEqual(text.height + CONTAINER_VERTICAL_PADDING);
      // Bound text stays centered inside its container with >= 20px margin on left and right.
      expect(text.x - rect.x).toBeGreaterThanOrEqual(CONTAINER_HORIZONTAL_PADDING / 2);
      expect(rect.x + rect.width - (text.x + text.width)).toBeGreaterThanOrEqual(
        CONTAINER_HORIZONTAL_PADDING / 2,
      );
    }

    // 3. Connected nodes with labeled arrows have horizontal gaps >= Math.max(120, labelWidth + 64)
    //    and arrow labels sit strictly inside the arrow span without overlapping arrowheads.
    for (const [leftId, rightId, arrowId, labelId] of [
      ["node-ui", "node-preload", "arrow-bridge", "label-bridge"],
      ["node-preload", "node-main", "arrow-ipc", "label-ipc"],
    ] as const) {
      const left = byId.get(leftId)!;
      const right = byId.get(rightId)!;
      const arrow = byId.get(arrowId)!;
      const label = byId.get(labelId)!;

      const nodeGap = right.x - (left.x + left.width);
      const minRequiredGap = Math.max(MIN_LABELED_ARROW_GAP, label.width + LABELED_ARROW_PADDING);
      expect(nodeGap).toBeGreaterThanOrEqual(minRequiredGap);
      expect(nodeGap).toBeGreaterThanOrEqual(computeLabeledArrowMinGap(label.width));

      // Arrow spans cleanly between the expanded nodes and strictly encloses the label.
      expect(arrow.width).toBeGreaterThan(label.width);
      expect(label.x).toBeGreaterThan(left.x + left.width + 20);
      expect(label.x + label.width).toBeLessThan(right.x - 20);
    }
  });

  it("enforces at least 120px horizontal gap even for very short arrow labels", () => {
    const input: LayoutElementLike[] = [
      makeRect("a", 0, 0, 100, 60),
      makeBoundText("ta", "a", "A"),
      makeRect("b", 140, 0, 100, 60),
      makeBoundText("tb", "b", "B"),
      makeArrow("e", "a", "b", 101, 30, 139, 30),
      makeBoundText("te", "e", "ok", { fontSize: 16, width: 20, height: 20 }),
    ];

    const normalized = normalizeBoardLayout(input);
    const byId = new Map(normalized.map((el) => [el.id, el]));
    const a = byId.get("a")!;
    const b = byId.get("b")!;
    const label = byId.get("te")!;

    expect(label.width).toBe(Math.ceil(2 * 16 * TEXT_WIDTH_FACTOR));
    expect(b.x - (a.x + a.width)).toBeGreaterThanOrEqual(MIN_LABELED_ARROW_GAP);
  });

  it("uses tight exact font metrics when a renderer Canvas 2D measurer is provided while keeping container and arrow spacing padding", () => {
    const input: LayoutElementLike[] = [
      makeRect("node-preload", 0, 0, 140, 60),
      makeBoundText("text-preload", "node-preload", "Preload Bridge\n(src/preload)", {
        width: 226,
        height: 54,
        autoResize: false,
      }),
      makeRect("node-main", 260, 0, 140, 60),
      makeBoundText("text-main", "node-main", "Electron Main\n(src/main)", {
        width: 212,
        height: 54,
        autoResize: false,
      }),
      makeArrow("arrow-ipc", "node-preload", "node-main", 141, 30, 259, 30),
      makeBoundText("label-ipc", "arrow-ipc", "Typed IPC\n(src/shared)", {
        width: 197,
        height: 54,
        autoResize: false,
      }),
    ];

    // Simulated exact Excalifont Canvas 2D metrics (~0.52 * fontSize per char on longest line).
    const normalized = normalizeBoardLayout(input, {
      measureText: ({ text, fontSize }) => {
        const lines = text.split("\n");
        const longest = Math.max(...lines.map((l) => l.length));
        return {
          width: Math.ceil(longest * fontSize * 0.52),
          height: Math.ceil(lines.length * fontSize * 1.25),
        };
      },
    });

    const byId = new Map(normalized.map((el) => [el.id, el]));
    const preload = byId.get("node-preload")!;
    const preloadText = byId.get("text-preload")!;
    const main = byId.get("node-main")!;
    const ipcLabel = byId.get("label-ipc")!;

    // Arrow label shrinks cleanly from inflated 197px to tight exact rendered width (125px)
    // so it does not over-mask the arrow shaft.
    expect(ipcLabel.width).toBe(Math.ceil("(src/shared)".length * 20 * 0.52));
    expect(ipcLabel.height).toBe(50);
    expect(ipcLabel.autoResize).toBe(true);

    // Box label also uses tight exact width while the rectangle keeps >= 40px horizontal / 28px vertical padding.
    expect(preloadText.width).toBe(Math.ceil("Preload Bridge".length * 20 * 0.52));
    expect(preload.width).toBeGreaterThanOrEqual(preloadText.width + CONTAINER_HORIZONTAL_PADDING);
    expect(preload.height).toBeGreaterThanOrEqual(preloadText.height + CONTAINER_VERTICAL_PADDING);

    // Connected nodes still keep generous gap >= Math.max(120, exactLabelWidth + 64).
    const nodeGap = main.x - (preload.x + preload.width);
    expect(nodeGap).toBeGreaterThanOrEqual(
      Math.max(MIN_LABELED_ARROW_GAP, ipcLabel.width + LABELED_ARROW_PADDING),
    );
  });

  it("restores originalText before measuring so narrow pre-wrapped box labels expand to a clean single line", () => {
    const input: LayoutElementLike[] = [
      makeRect("box", 0, 0, 120, 76),
      {
        id: "box-text",
        type: "text",
        containerId: "box",
        text: "Streamable\nHTTP\nServer",
        originalText: "Streamable HTTP Server",
        fontSize: 20,
        x: 10,
        y: 10,
        width: 100,
        height: 75,
        autoResize: false,
      },
    ];

    const normalized = normalizeBoardLayout(input);
    const byId = new Map(normalized.map((el) => [el.id, el]));
    const box = byId.get("box")!;
    const text = byId.get("box-text")!;

    expect(text.text).toBe("Streamable HTTP Server");
    expect(text.autoResize).toBe(true);
    const expected = measureConservativeText("Streamable HTTP Server", 20);
    expect(text.width).toBe(expected.width);
    expect(box.width).toBeGreaterThanOrEqual(expected.width + CONTAINER_HORIZONTAL_PADDING);
  });

  it("refits enclosing subgraph rectangles and keeps elbow arrows orthogonal", () => {
    const input: LayoutElementLike[] = [
      makeRect("sub", 0, 0, 260, 120),
      {
        id: "sub__title",
        type: "rectangle",
        x: 10,
        y: 0,
        width: 120,
        height: 30,
        strokeColor: "transparent",
        backgroundColor: "transparent",
      },
      makeBoundText("sub-title-text", "sub__title", "Desktop Shell", { width: 90, height: 24 }),
      makeRect("n1", 20, 40, 100, 60),
      makeBoundText("t1", "n1", "Renderer Process"),
      makeRect("n2", 140, 40, 100, 60),
      makeBoundText("t2", "n2", "Main Process"),
      {
        ...makeArrow("arr", "n1", "n2", 121, 70, 139, 70),
        elbowed: true,
        points: [
          [0, 0],
          [9, 0],
          [9, 10],
          [18, 10],
        ],
      },
      makeBoundText("arr-label", "arr", "Typed IPC Bridge"),
    ];

    const normalized = normalizeBoardLayout(input);
    const byId = new Map(normalized.map((el) => [el.id, el]));
    const sub = byId.get("sub")!;
    const n1 = byId.get("n1")!;
    const n2 = byId.get("n2")!;
    const arr = byId.get("arr")!;

    expect(sub.x).toBeLessThanOrEqual(n1.x);
    expect(sub.x + sub.width).toBeGreaterThanOrEqual(n2.x + n2.width);
    expect(sub.y + sub.height).toBeGreaterThanOrEqual(n2.y + n2.height);

    // Every segment of an elbowed arrow remains strictly horizontal or vertical.
    const pts = arr.points!;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const dx = Math.abs(pts[i + 1]![0] - pts[i]![0]);
      const dy = Math.abs(pts[i + 1]![1] - pts[i]![1]);
      expect(Math.min(dx, dy)).toBeLessThan(0.01);
    }
  });
});
