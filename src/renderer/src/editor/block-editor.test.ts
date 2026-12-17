import { history, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { codeFolding } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { computePopoverPosition } from "../components/BlockActionPopover";
import {
  buildToggleHeadingFoldTransaction,
  detectBlockAtLine,
  getHeadingFoldInfo,
} from "./block-detect";
import {
  buildInsertBlockTransaction,
  detectActiveEmptyLine,
  detectSlashCommand,
  filterInsertBlockOptions,
} from "./block-insert";
import { selectedBlockField, setSelectedBlockEffect } from "./block-selection";
import {
  buildAddBelowTransaction,
  buildDeleteBlockTransaction,
  buildIndentTransaction,
  buildOutdentTransaction,
  buildTurnIntoTransaction,
  canOutdentBlock,
} from "./block-transforms";

function createTestState(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      history(),
      markdown({ base: markdownLanguage }),
      codeFolding(),
      selectedBlockField,
    ],
  });
}

function collectLineClasses(state: EditorState): Array<{ line: number; cls: string }> {
  const result: Array<{ line: number; cls: string }> = [];
  const decos = state.field(selectedBlockField);
  const iter = decos.iter();
  while (iter.value) {
    const spec = iter.value.spec as { class?: string };
    result.push({
      line: state.doc.lineAt(iter.from).number,
      cls: spec.class ?? "",
    });
    iter.next();
  }
  return result;
}

describe("detectBlockAtLine", () => {
  it("detects ATX headings 1-6, paragraphs, lists, tasks, code, blockquotes, hr, and hides blank lines", () => {
    const doc = [
      "# H1",
      "## H2",
      "### H3",
      "#### H4",
      "##### H5",
      "###### H6",
      "",
      "Para line 1",
      "Para line 2",
      "",
      "- Bullet parent",
      "  - Nested bullet",
      "- [ ] Todo open",
      "- [x] Todo done",
      "1. Ordered item",
      "",
      "```ts",
      "const a = 1;",
      "",
      "const b = 2;",
      "```",
      "",
      "> Quote 1",
      "> Quote 2",
      "",
      "---",
    ].join("\n");

    const state = createTestState(doc);

    expect(detectBlockAtLine(state, 1)).toMatchObject({ type: "heading1", headingLevel: 1 });
    expect(detectBlockAtLine(state, 2)).toMatchObject({ type: "heading2", headingLevel: 2 });
    expect(detectBlockAtLine(state, 3)).toMatchObject({ type: "heading3", headingLevel: 3 });
    expect(detectBlockAtLine(state, 4)).toMatchObject({ type: "heading4", headingLevel: 4 });
    expect(detectBlockAtLine(state, 5)).toMatchObject({ type: "heading5", headingLevel: 5 });
    expect(detectBlockAtLine(state, 6)).toMatchObject({ type: "heading6", headingLevel: 6 });

    expect(detectBlockAtLine(state, 7)).toBeNull();

    expect(detectBlockAtLine(state, 8)).toMatchObject({
      type: "paragraph",
      firstLineNumber: 8,
      lastLineNumber: 9,
    });
    expect(detectBlockAtLine(state, 9)).toMatchObject({
      type: "paragraph",
      firstLineNumber: 8,
      lastLineNumber: 9,
    });

    // Parent and nested list items are independent blocks.
    expect(detectBlockAtLine(state, 11)).toMatchObject({
      type: "bullet-list",
      firstLineNumber: 11,
      lastLineNumber: 11,
    });
    expect(detectBlockAtLine(state, 12)).toMatchObject({
      type: "bullet-list",
      firstLineNumber: 12,
      lastLineNumber: 12,
    });
    expect(detectBlockAtLine(state, 13)).toMatchObject({ type: "task-list" });
    expect(detectBlockAtLine(state, 14)).toMatchObject({ type: "task-list" });
    expect(detectBlockAtLine(state, 15)).toMatchObject({ type: "ordered-list" });

    // Blank line inside fenced code still resolves to the code block.
    expect(detectBlockAtLine(state, 17)).toMatchObject({
      type: "code",
      firstLineNumber: 17,
      lastLineNumber: 21,
    });
    expect(detectBlockAtLine(state, 19)).toMatchObject({
      type: "code",
      firstLineNumber: 17,
      lastLineNumber: 21,
    });

    expect(detectBlockAtLine(state, 22)).toBeNull();
    expect(detectBlockAtLine(state, 23)).toMatchObject({
      type: "blockquote",
      firstLineNumber: 23,
      lastLineNumber: 24,
    });
    expect(detectBlockAtLine(state, 26)).toMatchObject({
      type: "horizontal-rule",
      firstLineNumber: 26,
      lastLineNumber: 26,
    });
  });
});

describe("heading folding", () => {
  it("folds and unfolds a heading section via foldEffect / unfoldEffect and moves caret out of fold", () => {
    const doc = ["# Section", "Body line", "# Sibling"].join("\n");
    let state = createTestState(doc);
    // Place caret inside the section body.
    state = state.update({ selection: EditorSelection.cursor(state.doc.line(2).from + 2) }).state;

    const heading = detectBlockAtLine(state, 1)!;
    const initialFold = getHeadingFoldInfo(state, heading);
    expect(initialFold.canFold).toBe(true);
    expect(initialFold.isFolded).toBe(false);

    const foldSpec = buildToggleHeadingFoldTransaction(state, heading);
    expect(foldSpec).not.toBeNull();
    state = state.update(foldSpec!).state;

    expect(getHeadingFoldInfo(state, heading).isFolded).toBe(true);
    expect(state.selection.main.head).toBe(state.doc.line(1).to);

    const unfoldSpec = buildToggleHeadingFoldTransaction(state, heading);
    expect(unfoldSpec).not.toBeNull();
    state = state.update(unfoldSpec!).state;
    expect(getHeadingFoldInfo(state, heading).isFolded).toBe(false);

    // Sibling heading with no content below is not foldable.
    const sibling = detectBlockAtLine(state, 3)!;
    expect(getHeadingFoldInfo(state, sibling).canFold).toBe(false);
    expect(buildToggleHeadingFoldTransaction(state, sibling)).toBeNull();
  });
});

describe("selectedBlockField", () => {
  it("applies cm-selected-block with -first and -last classes and isolates state per editor", () => {
    const doc = ["Line 1", "Line 2", "Line 3", "", "Single"].join("\n");
    let stateA = createTestState(doc);
    const stateB = createTestState(doc);

    const multi = detectBlockAtLine(stateA, 1)!;
    stateA = stateA.update({
      effects: setSelectedBlockEffect.of({ from: multi.from, to: multi.to }),
    }).state;

    expect(collectLineClasses(stateA)).toEqual([
      { line: 1, cls: "cm-selected-block cm-selected-block-first" },
      { line: 2, cls: "cm-selected-block" },
      { line: 3, cls: "cm-selected-block cm-selected-block-last" },
    ]);
    expect(collectLineClasses(stateB)).toEqual([]);

    const single = detectBlockAtLine(stateA, 5)!;
    stateA = stateA.update({
      effects: setSelectedBlockEffect.of({ from: single.from, to: single.to }),
    }).state;
    expect(collectLineClasses(stateA)).toEqual([
      { line: 5, cls: "cm-selected-block cm-selected-block-first cm-selected-block-last" },
    ]);

    stateA = stateA.update({ effects: setSelectedBlockEffect.of(null) }).state;
    expect(collectLineClasses(stateA)).toEqual([]);
  });
});

describe("block transforms", () => {
  it("converts blocks to/from fenced code cleanly and undoes atomically in one step", () => {
    const initial = "const x = 42;";
    let state = createTestState(initial);
    const para = detectBlockAtLine(state, 1)!;

    const toCode = buildTurnIntoTransaction(state, para, "code")!;
    state = state.update(toCode).state;
    expect(state.doc.toString()).toBe("```\nconst x = 42;\n```");

    // Undo in one step via CodeMirror history.
    undo({
      state,
      dispatch(tr) {
        state = tr.state;
      },
    });
    expect(state.doc.toString()).toBe(initial);

    // Converting from fenced code with language tag strips fences cleanly.
    const codeDoc = "```ts\nline one\nline two\n```";
    const codeState = createTestState(codeDoc);
    const codeBlock = detectBlockAtLine(codeState, 1)!;

    const toParagraph = buildTurnIntoTransaction(codeState, codeBlock, "paragraph")!;
    expect(codeState.update(toParagraph).state.doc.toString()).toBe("line one\nline two");

    const toBullet = buildTurnIntoTransaction(codeState, codeBlock, "bullet-list")!;
    expect(codeState.update(toBullet).state.doc.toString()).toBe("- line one\n- line two");

    const toHeading = buildTurnIntoTransaction(codeState, codeBlock, "heading2")!;
    expect(codeState.update(toHeading).state.doc.toString()).toBe("## line one line two");
  });

  it("preserves list indentation across list type conversions and continues ordered numbering", () => {
    const doc = ["1. First", "  - [ ] Nested task"].join("\n");
    const state = createTestState(doc);
    const nested = detectBlockAtLine(state, 2)!;

    const toBullet = buildTurnIntoTransaction(state, nested, "bullet-list")!;
    expect(state.update(toBullet).state.doc.toString()).toBe("1. First\n  - Nested task");

    const toOrdered = buildTurnIntoTransaction(state, nested, "ordered-list")!;
    expect(state.update(toOrdered).state.doc.toString()).toBe("1. First\n  1. Nested task");
  });

  it("indents, outdents, deletes, and adds blocks below cleanly", () => {
    const doc = ["- Item", "", "Middle", "", "Last"].join("\n");
    let state = createTestState(doc);

    const item = detectBlockAtLine(state, 1)!;
    expect(canOutdentBlock(state, item)).toBe(false);

    state = state.update(buildIndentTransaction(state, item)!).state;
    expect(state.doc.line(1).text).toBe("  - Item");

    const indentedItem = detectBlockAtLine(state, 1)!;
    expect(canOutdentBlock(state, indentedItem)).toBe(true);
    state = state.update(buildOutdentTransaction(state, indentedItem)!).state;
    expect(state.doc.line(1).text).toBe("- Item");

    // Deleting a middle block surrounded by blank lines collapses the extra blank line.
    const middle = detectBlockAtLine(state, 3)!;
    const afterDelete = state.update(buildDeleteBlockTransaction(state, middle)).state;
    expect(afterDelete.doc.toString()).toBe("- Item\n\nLast");

    // Add below a paragraph at EOF inserts a clean blank separator.
    const last = detectBlockAtLine(afterDelete, 3)!;
    const afterAddBelow = afterDelete.update(buildAddBelowTransaction(afterDelete, last)).state;
    expect(afterAddBelow.doc.toString()).toBe("- Item\n\nLast\n\n");
    expect(afterAddBelow.selection.main.head).toBe(afterAddBelow.doc.length);
  });
});

describe("computePopoverPosition", () => {
  it("flips upward near the bottom edge and clamps horizontally on narrow viewports", () => {
    const normal = computePopoverPosition(
      { top: 100, bottom: 124, left: 60, right: 90 },
      { width: 236, height: 280 },
      { width: 1200, height: 800 },
    );
    expect(normal).toEqual({ top: 130, left: 60, placement: "bottom" });

    const nearBottom = computePopoverPosition(
      { top: 680, bottom: 704, left: 60, right: 90 },
      { width: 236, height: 280 },
      { width: 1200, height: 800 },
    );
    expect(nearBottom).toEqual({ top: 394, left: 60, placement: "top" });

    const narrow = computePopoverPosition(
      { top: 100, bottom: 124, left: 250, right: 280 },
      { width: 236, height: 280 },
      { width: 390, height: 800 },
    );
    expect(narrow.left).toBe(390 - 236 - 12);
    expect(narrow.placement).toBe("bottom");
  });
});

describe("empty-line insert and slash commands", () => {
  it("detects empty lines outside fenced code blocks and ignores blank lines inside code blocks", () => {
    const doc = ["# Title", "", "```ts", "", "```"].join("\n");
    let state = createTestState(doc);

    // Caret on empty line 2 -> active empty line.
    state = state.update({ selection: EditorSelection.cursor(state.doc.line(2).from) }).state;
    expect(detectActiveEmptyLine(state)).toEqual({
      lineNumber: 2,
      from: state.doc.line(2).from,
    });

    // Caret on non-empty line 1 -> null.
    state = state.update({ selection: EditorSelection.cursor(state.doc.line(1).from) }).state;
    expect(detectActiveEmptyLine(state)).toBeNull();

    // Caret on blank line 4 inside fenced code -> null.
    state = state.update({ selection: EditorSelection.cursor(state.doc.line(4).from) }).state;
    expect(detectActiveEmptyLine(state)).toBeNull();
  });

  it("detects and filters slash commands and inserts blocks atomically", () => {
    const doc = ["1. First", "/co"].join("\n");
    let state = createTestState(doc);
    const line2 = state.doc.line(2);
    state = state.update({ selection: EditorSelection.cursor(line2.to) }).state;

    const match = detectSlashCommand(state);
    expect(match).toEqual({
      lineNumber: 2,
      from: line2.from,
      to: line2.to,
      query: "co",
    });

    const filtered = filterInsertBlockOptions(match!.query);
    expect(filtered.map((item) => item.id)).toContain("code");

    const codeTx = buildInsertBlockTransaction(
      state,
      { from: match!.from, to: match!.to },
      "code",
    );
    const afterCode = state.update(codeTx).state;
    expect(afterCode.doc.toString()).toBe("1. First\n```\n\n```");
    expect(afterCode.selection.main.head).toBe(line2.from + 4);

    // Inserting an ordered list item below `1. First` continues numbering at `2. `.
    const orderedTx = buildInsertBlockTransaction(
      state,
      { from: match!.from, to: match!.to },
      "ordered-list",
    );
    expect(state.update(orderedTx).state.doc.toString()).toBe("1. First\n2. ");
  });
});
