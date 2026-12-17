import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type TransactionSpec } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

export type InsertBlockId =
  | "paragraph"
  | "heading1"
  | "heading2"
  | "heading3"
  | "heading4"
  | "heading5"
  | "bullet-list"
  | "ordered-list"
  | "task-list"
  | "code"
  | "blockquote"
  | "horizontal-rule";

export interface InsertBlockOption {
  readonly id: InsertBlockId;
  readonly label: string;
  readonly description: string;
  readonly keywords: readonly string[];
}

export interface ActiveEmptyLine {
  readonly lineNumber: number;
  readonly from: number;
}

export interface SlashCommandMatch {
  readonly lineNumber: number;
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

const SLASH_COMMAND_RE = /^\/([a-zA-Z0-9 ]{0,24})$/;
const PREV_ORDERED_LINE_RE = /^(\d+)([.)])\s/;

const INSERT_BLOCK_OPTIONS: readonly InsertBlockOption[] = [
  {
    id: "paragraph",
    label: "Text",
    description: "Plain paragraph",
    keywords: ["text", "paragraph", "plain", "p", "body"],
  },
  {
    id: "heading1",
    label: "Heading 1",
    description: "Large section heading",
    keywords: ["h1", "heading", "title", "#"],
  },
  {
    id: "heading2",
    label: "Heading 2",
    description: "Medium section heading",
    keywords: ["h2", "heading", "subtitle", "##"],
  },
  {
    id: "heading3",
    label: "Heading 3",
    description: "Small section heading",
    keywords: ["h3", "heading", "###"],
  },
  {
    id: "heading4",
    label: "Heading 4",
    description: "Subheading",
    keywords: ["h4", "heading", "####"],
  },
  {
    id: "heading5",
    label: "Heading 5",
    description: "Minor heading",
    keywords: ["h5", "heading", "#####"],
  },
  {
    id: "bullet-list",
    label: "Bullet list",
    description: "Unordered list item",
    keywords: ["bullet", "list", "ul", "unordered", "-"],
  },
  {
    id: "ordered-list",
    label: "Numbered list",
    description: "Ordered list item",
    keywords: ["numbered", "ordered", "list", "ol", "1"],
  },
  {
    id: "task-list",
    label: "Todo list",
    description: "Checkable task item",
    keywords: ["todo", "task", "checkbox", "check", "[]"],
  },
  {
    id: "code",
    label: "Code block",
    description: "Fenced code snippet",
    keywords: ["code", "fence", "snippet", "pre", "```"],
  },
  {
    id: "blockquote",
    label: "Quote",
    description: "Callout or citation",
    keywords: ["quote", "blockquote", "callout", ">"],
  },
  {
    id: "horizontal-rule",
    label: "Divider",
    description: "Horizontal rule",
    keywords: ["divider", "hr", "rule", "line", "separator", "---"],
  },
];

function isPositionInsideFencedCode(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  let node: SyntaxNode | null = tree.resolveInner(pos, 1);
  if (node.name === "Document" && pos > 0) {
    node = tree.resolveInner(pos, -1);
  }
  while (node) {
    if (node.name === "FencedCode") {
      return true;
    }
    node = node.parent;
  }
  return false;
}

/**
 * Detects when the editor has a single collapsed caret on an empty line outside a code block.
 */
export function detectActiveEmptyLine(state: EditorState): ActiveEmptyLine | null {
  if (state.selection.ranges.length !== 1) {
    return null;
  }
  const main = state.selection.main;
  if (!main.empty) {
    return null;
  }
  const line = state.doc.lineAt(main.head);
  if (line.length !== 0) {
    return null;
  }
  if (isPositionInsideFencedCode(state, line.from)) {
    return null;
  }
  return { lineNumber: line.number, from: line.from };
}

/**
 * Detects an active `/query` slash command typed at the beginning of an empty line.
 */
export function detectSlashCommand(state: EditorState): SlashCommandMatch | null {
  if (state.selection.ranges.length !== 1) {
    return null;
  }
  const main = state.selection.main;
  if (!main.empty) {
    return null;
  }
  const line = state.doc.lineAt(main.head);
  if (main.head !== line.to) {
    return null;
  }
  if (isPositionInsideFencedCode(state, line.from)) {
    return null;
  }
  const match = SLASH_COMMAND_RE.exec(line.text);
  if (!match) {
    return null;
  }
  return {
    lineNumber: line.number,
    from: line.from,
    to: line.to,
    query: match[1] ?? "",
  };
}

/**
 * Filters insertable block options by a slash-command query string.
 */
export function filterInsertBlockOptions(query: string): readonly InsertBlockOption[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) {
    return INSERT_BLOCK_OPTIONS;
  }
  return INSERT_BLOCK_OPTIONS.filter((option) => {
    if (option.label.toLowerCase().includes(normalized)) {
      return true;
    }
    if (option.description.toLowerCase().includes(normalized)) {
      return true;
    }
    return option.keywords.some((kw) => kw.includes(normalized));
  });
}

function resolveOrderedInsertPrefix(state: EditorState, lineNumber: number): string {
  if (lineNumber > 1) {
    const prevText = state.doc.line(lineNumber - 1).text;
    const match = PREV_ORDERED_LINE_RE.exec(prevText);
    if (match) {
      const nextNum = Number.parseInt(match[1]!, 10) + 1;
      return `${nextNum}${match[2]!} `;
    }
  }
  return "1. ";
}

/**
 * Builds an atomic transaction inserting the selected block template at an empty line
 * or replacing an active `/query` slash command.
 */
export function buildInsertBlockTransaction(
  state: EditorState,
  range: { readonly from: number; readonly to: number },
  target: InsertBlockId,
): TransactionSpec {
  const lineNumber = state.doc.lineAt(range.from).number;
  let insert = "";
  let cursorOffset = 0;

  switch (target) {
    case "paragraph":
      insert = "";
      cursorOffset = 0;
      break;
    case "heading1":
      insert = "# ";
      cursorOffset = insert.length;
      break;
    case "heading2":
      insert = "## ";
      cursorOffset = insert.length;
      break;
    case "heading3":
      insert = "### ";
      cursorOffset = insert.length;
      break;
    case "heading4":
      insert = "#### ";
      cursorOffset = insert.length;
      break;
    case "heading5":
      insert = "##### ";
      cursorOffset = insert.length;
      break;
    case "bullet-list":
      insert = "- ";
      cursorOffset = insert.length;
      break;
    case "ordered-list":
      insert = resolveOrderedInsertPrefix(state, lineNumber);
      cursorOffset = insert.length;
      break;
    case "task-list":
      insert = "- [ ] ";
      cursorOffset = insert.length;
      break;
    case "code":
      insert = "```\n\n```";
      cursorOffset = 4;
      break;
    case "blockquote":
      insert = "> ";
      cursorOffset = insert.length;
      break;
    case "horizontal-rule":
      insert = "---\n";
      cursorOffset = insert.length;
      break;
  }

  return {
    changes: { from: range.from, to: range.to, insert },
    selection: EditorSelection.cursor(range.from + cursorOffset),
    userEvent: "input.format",
  };
}
