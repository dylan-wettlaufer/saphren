import { foldable, foldedRanges, foldEffect, syntaxTree, unfoldEffect } from "@codemirror/language";
import { EditorSelection, type EditorState, type TransactionSpec } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export type BlockType =
  | "paragraph"
  | "heading1"
  | "heading2"
  | "heading3"
  | "heading4"
  | "heading5"
  | "heading6"
  | "bullet-list"
  | "ordered-list"
  | "task-list"
  | "code"
  | "blockquote"
  | "horizontal-rule";

export interface DetectedBlock {
  readonly type: BlockType;
  /** Document offset of the start of the block's first line. */
  readonly from: number;
  /** Document offset of the end of the block's last line. */
  readonly to: number;
  /** 1-based line number of the block's first line. */
  readonly firstLineNumber: number;
  /** 1-based line number of the block's last line. */
  readonly lastLineNumber: number;
  /** Heading level (1-6) when the block is a heading, otherwise null. */
  readonly headingLevel: HeadingLevel | null;
}

export interface HeadingFoldInfo {
  readonly isFolded: boolean;
  readonly canFold: boolean;
  readonly range: { readonly from: number; readonly to: number } | null;
}

const HEADING_NODE_TO_LEVEL: Record<string, HeadingLevel> = {
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
  ATXHeading4: 4,
  ATXHeading5: 5,
  ATXHeading6: 6,
  SetextHeading1: 1,
  SetextHeading2: 2,
};

const LIST_CHILD_STOP_NODES = new Set(["BulletList", "OrderedList", "FencedCode"]);

function headingTypeForLevel(level: HeadingLevel): BlockType {
  return `heading${level}`;
}

function makeBlock(
  state: EditorState,
  type: BlockType,
  firstLineNumber: number,
  lastLineNumber: number,
  headingLevel: HeadingLevel | null = null,
): DetectedBlock {
  const clampedFirst = Math.max(1, Math.min(firstLineNumber, state.doc.lines));
  const clampedLast = Math.max(clampedFirst, Math.min(lastLineNumber, state.doc.lines));
  return {
    type,
    from: state.doc.line(clampedFirst).from,
    to: state.doc.line(clampedLast).to,
    firstLineNumber: clampedFirst,
    lastLineNumber: clampedLast,
    headingLevel,
  };
}

function isTaskListItem(listItem: SyntaxNode, state: EditorState, firstLineNumber: number): boolean {
  const taskNode = listItem.getChild("Task") ?? listItem.getChild("Paragraph")?.getChild("Task");
  const marker = taskNode?.getChild("TaskMarker");
  if (!marker) {
    return false;
  }
  return state.doc.lineAt(marker.from).number === firstLineNumber;
}

function resolveListItemType(
  listItem: SyntaxNode,
  state: EditorState,
  firstLineNumber: number,
): "bullet-list" | "ordered-list" | "task-list" {
  if (isTaskListItem(listItem, state, firstLineNumber)) {
    return "task-list";
  }

  const listMark = listItem.getChild("ListMark");
  if (listMark) {
    const mark = state.doc.sliceString(listMark.from, listMark.to);
    if (mark === "-" || mark === "*" || mark === "+") {
      return "bullet-list";
    }
    return "ordered-list";
  }

  return listItem.parent?.name === "OrderedList" ? "ordered-list" : "bullet-list";
}

function resolveListItemLastLine(listItem: SyntaxNode, state: EditorState, firstLineNumber: number): number {
  let lastLineNumber = state.doc.lineAt(listItem.to).number;

  // Exclude nested sub-lists or fenced code blocks so each list item acts as an independent block.
  let child = listItem.firstChild;
  while (child) {
    if (LIST_CHILD_STOP_NODES.has(child.name)) {
      const childStartLine = state.doc.lineAt(child.from).number;
      if (childStartLine > firstLineNumber) {
        lastLineNumber = Math.min(lastLineNumber, childStartLine - 1);
        break;
      }
    }
    child = child.nextSibling;
  }

  while (lastLineNumber > firstLineNumber && state.doc.line(lastLineNumber).text.trim().length === 0) {
    lastLineNumber -= 1;
  }

  return lastLineNumber;
}

/**
 * Detects the Markdown block covering the given 1-based line number using Lezer's syntax tree.
 * Returns null on blank lines (except blank lines inside fenced code blocks) or unsupported blocks.
 */
export function detectBlockAtLine(state: EditorState, lineNumber: number): DetectedBlock | null {
  if (lineNumber < 1 || lineNumber > state.doc.lines) {
    return null;
  }

  const line = state.doc.line(lineNumber);
  const firstNonWs = line.text.search(/\S/);
  const isBlankLine = firstNonWs === -1;
  const probePos = isBlankLine ? line.from : line.from + firstNonWs;

  const tree = syntaxTree(state);
  let node: SyntaxNode | null = tree.resolveInner(probePos, 1);
  if (node.name === "Document" && probePos > line.from) {
    node = tree.resolveInner(probePos, -1);
  }

  let headingNode: { node: SyntaxNode; level: HeadingLevel } | null = null;
  let fencedCodeNode: SyntaxNode | null = null;
  let horizontalRuleNode: SyntaxNode | null = null;
  let listItemNode: SyntaxNode | null = null;
  let blockquoteNode: SyntaxNode | null = null;
  let paragraphNode: SyntaxNode | null = null;

  let cursor: SyntaxNode | null = node;
  while (cursor) {
    const { name } = cursor;
    const headingLevel = HEADING_NODE_TO_LEVEL[name];
    if (headingLevel !== undefined && !headingNode) {
      headingNode = { node: cursor, level: headingLevel };
    } else if (name === "FencedCode" && !fencedCodeNode) {
      fencedCodeNode = cursor;
    } else if (name === "HorizontalRule" && !horizontalRuleNode) {
      horizontalRuleNode = cursor;
    } else if (name === "ListItem" && !listItemNode) {
      listItemNode = cursor;
    } else if (name === "Blockquote") {
      // Keep climbing to the outermost Blockquote so nested quotes highlight as one block.
      blockquoteNode = cursor;
    } else if (name === "Paragraph" && !paragraphNode) {
      paragraphNode = cursor;
    }
    cursor = cursor.parent;
  }

  if (fencedCodeNode) {
    const first = state.doc.lineAt(fencedCodeNode.from).number;
    const last = state.doc.lineAt(fencedCodeNode.to).number;
    return makeBlock(state, "code", first, last);
  }

  if (isBlankLine) {
    return null;
  }

  if (headingNode) {
    const first = state.doc.lineAt(headingNode.node.from).number;
    const last = state.doc.lineAt(headingNode.node.to).number;
    return makeBlock(state, headingTypeForLevel(headingNode.level), first, last, headingNode.level);
  }

  if (horizontalRuleNode) {
    const hrLine = state.doc.lineAt(horizontalRuleNode.from).number;
    return makeBlock(state, "horizontal-rule", hrLine, hrLine);
  }

  if (listItemNode) {
    const first = state.doc.lineAt(listItemNode.from).number;
    const last = resolveListItemLastLine(listItemNode, state, first);
    const listType = resolveListItemType(listItemNode, state, first);
    return makeBlock(state, listType, first, last);
  }

  if (blockquoteNode) {
    const first = state.doc.lineAt(blockquoteNode.from).number;
    const last = state.doc.lineAt(blockquoteNode.to).number;
    return makeBlock(state, "blockquote", first, last);
  }

  if (paragraphNode) {
    const first = state.doc.lineAt(paragraphNode.from).number;
    const last = state.doc.lineAt(paragraphNode.to).number;
    return makeBlock(state, "paragraph", first, last);
  }

  return null;
}

/**
 * Inspects CodeMirror's fold state and Markdown foldable range for a heading block.
 */
export function getHeadingFoldInfo(state: EditorState, block: DetectedBlock): HeadingFoldInfo {
  if (block.headingLevel === null) {
    return { isFolded: false, canFold: false, range: null };
  }

  const line = state.doc.line(block.firstLineNumber);

  let existingRange: { from: number; to: number } | null = null;
  foldedRanges(state).between(line.from, line.to, (from, to) => {
    if (existingRange === null && from >= line.from && from <= line.to) {
      existingRange = { from, to };
    }
  });

  if (existingRange !== null) {
    return { isFolded: true, canFold: true, range: existingRange };
  }

  const nextRange = foldable(state, line.from, line.to);
  if (nextRange) {
    return { isFolded: false, canFold: true, range: nextRange };
  }

  return { isFolded: false, canFold: false, range: null };
}

/**
 * Builds an atomic CodeMirror transaction that folds or unfolds a heading section via
 * @codemirror/language foldEffect / unfoldEffect.
 */
export function buildToggleHeadingFoldTransaction(
  state: EditorState,
  block: DetectedBlock,
): TransactionSpec | null {
  const info = getHeadingFoldInfo(state, block);
  if (!info.range) {
    return null;
  }

  if (info.isFolded) {
    return {
      effects: unfoldEffect.of(info.range),
    };
  }

  const { from, to } = info.range;
  const selectionInsideFold = state.selection.ranges.some((r) => r.from > from && r.from <= to);

  return {
    effects: foldEffect.of(info.range),
    ...(selectionInsideFold ? { selection: EditorSelection.cursor(from) } : {}),
  };
}
