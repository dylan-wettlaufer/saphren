import {
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type TransactionSpec,
} from "@codemirror/state";
import type { DetectedBlock, HeadingLevel } from "./block-detect";

export type TurnIntoTarget =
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
  | "blockquote";

export type BlockAction = "indent" | "outdent" | "copy" | "cut" | "delete" | "add-below";

const INDENT_STEP = "  ";
const OPENING_FENCE_RE = /^\s*(`{3,}|~{3,})/;
const CLOSING_FENCE_RE = /^\s*(`{3,}|~{3,})\s*$/;
const ATX_HEADING_PREFIX_RE = /^\s*#{1,6}(?:[ \t]+|$)/;
const ATX_CLOSING_HASHES_RE = /[ \t]+#+[ \t]*$/;
const SETEXT_UNDERLINE_RE = /^\s*(=+|-+)\s*$/;
const TASK_LIST_PREFIX_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+\[[ xX]\](?:\s+|$)/;
const BULLET_LIST_PREFIX_RE = /^(\s*)[-*+](?:\s+|$)/;
const ORDERED_LIST_PREFIX_RE = /^(\s*)\d+[.)](?:\s+|$)/;
const ORDERED_LINE_MATCH_RE = /^(\s*)(\d+)([.)])\s/;
const QUOTE_ALL_PREFIX_RE = /^\s*(?:>[ \t]?)+/;
const QUOTE_SINGLE_PREFIX_RE = /^(\s*)>[ \t]?/;

const TARGET_HEADING_LEVEL: Partial<Record<TurnIntoTarget, HeadingLevel>> = {
  heading1: 1,
  heading2: 2,
  heading3: 3,
  heading4: 4,
  heading5: 5,
};

function isListBlockType(type: DetectedBlock["type"]): boolean {
  return type === "bullet-list" || type === "ordered-list" || type === "task-list";
}

function getBlockLines(state: EditorState, block: DetectedBlock): string[] {
  const lines: string[] = [];
  for (let lineNum = block.firstLineNumber; lineNum <= block.lastLineNumber; lineNum += 1) {
    lines.push(state.doc.line(lineNum).text);
  }
  return lines;
}

interface ExtractedBlockContent {
  readonly lines: string[];
  readonly listIndent: string;
  readonly wasList: boolean;
}

function extractBlockContent(state: EditorState, block: DetectedBlock): ExtractedBlockContent {
  const rawLines = getBlockLines(state, block);

  if (block.type === "code") {
    let startIdx = 0;
    let endIdx = rawLines.length;
    if (startIdx < endIdx && OPENING_FENCE_RE.test(rawLines[startIdx]!)) {
      startIdx += 1;
    }
    if (endIdx > startIdx && CLOSING_FENCE_RE.test(rawLines[endIdx - 1]!)) {
      endIdx -= 1;
    }
    const inner = rawLines.slice(startIdx, endIdx);
    return {
      lines: inner.length > 0 ? inner : [""],
      listIndent: "",
      wasList: false,
    };
  }

  if (block.type === "horizontal-rule") {
    return { lines: [""], listIndent: "", wasList: false };
  }

  if (block.headingLevel !== null) {
    const contentLines =
      rawLines.length >= 2 && SETEXT_UNDERLINE_RE.test(rawLines[rawLines.length - 1]!)
        ? rawLines.slice(0, -1)
        : rawLines;
    const stripped = contentLines.map((line, index) =>
      index === 0
        ? line.replace(ATX_HEADING_PREFIX_RE, "").replace(ATX_CLOSING_HASHES_RE, "")
        : line.trim(),
    );
    return { lines: stripped, listIndent: "", wasList: false };
  }

  if (block.type === "task-list") {
    return extractListContent(rawLines, TASK_LIST_PREFIX_RE, 2);
  }

  if (block.type === "bullet-list") {
    return extractListContent(rawLines, BULLET_LIST_PREFIX_RE, 2);
  }

  if (block.type === "ordered-list") {
    return extractListContent(rawLines, ORDERED_LIST_PREFIX_RE, 3);
  }

  if (block.type === "blockquote") {
    const stripped = rawLines.map((line) => line.replace(QUOTE_ALL_PREFIX_RE, ""));
    return { lines: stripped, listIndent: "", wasList: false };
  }

  return { lines: rawLines, listIndent: "", wasList: false };
}

function extractListContent(
  rawLines: readonly string[],
  prefixRe: RegExp,
  continuationOffset: number,
): ExtractedBlockContent {
  const first = rawLines[0] ?? "";
  const match = prefixRe.exec(first);
  const listIndent = match?.[1] ?? "";
  const firstBody = match ? first.slice(match[0].length) : first.trimStart();
  const rest = rawLines
    .slice(1)
    .map((line) => stripLeadingIndentUpTo(line, listIndent.length + continuationOffset));
  return { lines: [firstBody, ...rest], listIndent, wasList: true };
}

function stripLeadingIndentUpTo(line: string, maxSpaces: number): string {
  let removed = 0;
  let index = 0;
  while (index < line.length && removed < maxSpaces) {
    const ch = line[index];
    if (ch === " ") {
      removed += 1;
      index += 1;
    } else if (ch === "\t") {
      removed += 2;
      index += 1;
    } else {
      break;
    }
  }
  return line.slice(index);
}

function resolveNextOrderedPrefix(state: EditorState, firstLineNumber: number, indent: string): string {
  if (firstLineNumber > 1) {
    const prevText = state.doc.line(firstLineNumber - 1).text;
    const match = ORDERED_LINE_MATCH_RE.exec(prevText);
    if (match && match[1] === indent) {
      const nextNum = Number.parseInt(match[2]!, 10) + 1;
      return `${nextNum}${match[3]!} `;
    }
  }
  return "1. ";
}

function chooseCodeFence(lines: readonly string[]): string {
  let maxBackticks = 2;
  for (const line of lines) {
    const matches = line.match(/`+/g);
    if (!matches) {
      continue;
    }
    for (const run of matches) {
      if (run.length > maxBackticks) {
        maxBackticks = run.length;
      }
    }
  }
  return "`".repeat(maxBackticks + 1);
}

/**
 * Builds a single atomic transaction converting a Markdown block into another block type.
 * Properly wraps and unwraps fenced code blocks so Cmd+Z undoes cleanly in one step.
 */
export function buildTurnIntoTransaction(
  state: EditorState,
  block: DetectedBlock,
  target: TurnIntoTarget,
): TransactionSpec | null {
  if (block.type === target) {
    return null;
  }

  const { lines, listIndent, wasList } = extractBlockContent(state, block);
  let replacement = "";
  let cursorOffset = 0;

  const targetHeadingLevel = TARGET_HEADING_LEVEL[target];

  if (target === "paragraph") {
    replacement = lines.join("\n");
    cursorOffset = replacement.length;
  } else if (targetHeadingLevel !== undefined) {
    const hashes = "#".repeat(targetHeadingLevel);
    const joined = lines
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join(" ");
    replacement = joined.length > 0 ? `${hashes} ${joined}` : `${hashes} `;
    cursorOffset = replacement.length;
  } else if (target === "bullet-list") {
    if (wasList) {
      const [first = "", ...rest] = lines;
      replacement = [
        `${listIndent}- ${first}`,
        ...rest.map((line) => (line.length > 0 ? `${listIndent}  ${line}` : "")),
      ].join("\n");
    } else {
      replacement = lines.map((line) => `- ${line}`).join("\n");
    }
    cursorOffset = replacement.length;
  } else if (target === "ordered-list") {
    if (wasList) {
      const prefix = resolveNextOrderedPrefix(state, block.firstLineNumber, listIndent);
      const [first = "", ...rest] = lines;
      const continuationPad = " ".repeat(prefix.length);
      replacement = [
        `${listIndent}${prefix}${first}`,
        ...rest.map((line) => (line.length > 0 ? `${listIndent}${continuationPad}${line}` : "")),
      ].join("\n");
    } else {
      replacement = lines.map((line, index) => `${index + 1}. ${line}`).join("\n");
    }
    cursorOffset = replacement.length;
  } else if (target === "task-list") {
    if (wasList) {
      const [first = "", ...rest] = lines;
      replacement = [
        `${listIndent}- [ ] ${first}`,
        ...rest.map((line) => (line.length > 0 ? `${listIndent}  ${line}` : "")),
      ].join("\n");
    } else {
      replacement = lines.map((line) => `- [ ] ${line}`).join("\n");
    }
    cursorOffset = replacement.length;
  } else if (target === "blockquote") {
    replacement = lines.map((line) => (line.length > 0 ? `> ${line}` : ">")).join("\n");
    cursorOffset = replacement.length;
  } else if (target === "code") {
    const fence = chooseCodeFence(lines);
    const body = lines.join("\n");
    replacement = `${fence}\n${body}\n${fence}`;
    cursorOffset = fence.length + 1 + (lines[0]?.length ?? 0);
  }

  return {
    changes: { from: block.from, to: block.to, insert: replacement },
    selection: EditorSelection.cursor(block.from + cursorOffset),
    userEvent: "input.format",
  };
}

/**
 * Checks whether outdenting the block would modify at least one line.
 */
export function canOutdentBlock(state: EditorState, block: DetectedBlock): boolean {
  for (let lineNum = block.firstLineNumber; lineNum <= block.lastLineNumber; lineNum += 1) {
    const text = state.doc.line(lineNum).text;
    if (text.startsWith(" ") || text.startsWith("\t")) {
      return true;
    }
    if (block.type === "blockquote" && QUOTE_SINGLE_PREFIX_RE.test(text)) {
      return true;
    }
  }
  return false;
}

/**
 * Builds a single atomic transaction indenting every line of the block by one level.
 */
export function buildIndentTransaction(
  state: EditorState,
  block: DetectedBlock,
): TransactionSpec | null {
  const changes: ChangeSpec[] = [];
  const prefix = block.type === "blockquote" ? "> " : INDENT_STEP;
  let firstLineDelta = 0;

  for (let lineNum = block.firstLineNumber; lineNum <= block.lastLineNumber; lineNum += 1) {
    const line = state.doc.line(lineNum);
    changes.push({ from: line.from, to: line.from, insert: prefix });
    if (lineNum === block.firstLineNumber) {
      firstLineDelta = prefix.length;
    }
  }

  if (changes.length === 0) {
    return null;
  }

  const firstLine = state.doc.line(block.firstLineNumber);
  return {
    changes,
    selection: EditorSelection.cursor(firstLine.to + firstLineDelta),
    userEvent: "input.indent",
  };
}

/**
 * Builds a single atomic transaction outdenting every line of the block by one level.
 */
export function buildOutdentTransaction(
  state: EditorState,
  block: DetectedBlock,
): TransactionSpec | null {
  const changes: ChangeSpec[] = [];
  let firstLineDelta = 0;

  let hasLeadingWhitespace = false;
  for (let lineNum = block.firstLineNumber; lineNum <= block.lastLineNumber; lineNum += 1) {
    const text = state.doc.line(lineNum).text;
    if (text.startsWith(" ") || text.startsWith("\t")) {
      hasLeadingWhitespace = true;
      break;
    }
  }

  for (let lineNum = block.firstLineNumber; lineNum <= block.lastLineNumber; lineNum += 1) {
    const line = state.doc.line(lineNum);
    let removeLen = 0;

    if (hasLeadingWhitespace) {
      if (line.text.startsWith("\t")) {
        removeLen = 1;
      } else if (line.text.startsWith("  ")) {
        removeLen = 2;
      } else if (line.text.startsWith(" ")) {
        removeLen = 1;
      }
      if (removeLen > 0) {
        changes.push({ from: line.from, to: line.from + removeLen, insert: "" });
      }
    } else if (block.type === "blockquote") {
      const match = QUOTE_SINGLE_PREFIX_RE.exec(line.text);
      if (match) {
        const leadingLen = match[1]?.length ?? 0;
        removeLen = match[0].length - leadingLen;
        changes.push({
          from: line.from + leadingLen,
          to: line.from + match[0].length,
          insert: "",
        });
      }
    }

    if (lineNum === block.firstLineNumber) {
      firstLineDelta = -removeLen;
    }
  }

  if (changes.length === 0) {
    return null;
  }

  const firstLine = state.doc.line(block.firstLineNumber);
  return {
    changes,
    selection: EditorSelection.cursor(Math.max(firstLine.from, firstLine.to + firstLineDelta)),
    userEvent: "input.dedent",
  };
}

/**
 * Builds a single atomic transaction deleting the block and cleaning up adjacent newline seams.
 */
export function buildDeleteBlockTransaction(
  state: EditorState,
  block: DetectedBlock,
  userEvent = "delete",
): TransactionSpec {
  const doc = state.doc;
  let deleteFrom = block.from;
  let deleteTo = block.to;

  if (block.from === 0 && block.to === doc.length) {
    deleteFrom = 0;
    deleteTo = doc.length;
  } else if (block.to < doc.length) {
    deleteTo = block.to + 1;
    const prevBlank =
      block.firstLineNumber > 1 && doc.line(block.firstLineNumber - 1).text.trim().length === 0;
    const nextBlank =
      block.lastLineNumber < doc.lines && doc.line(block.lastLineNumber + 1).text.trim().length === 0;
    if (prevBlank && nextBlank) {
      const nextLine = doc.line(block.lastLineNumber + 1);
      deleteTo = nextLine.to < doc.length ? nextLine.to + 1 : nextLine.to;
    }
  } else if (block.from > 0) {
    deleteFrom = block.from - 1;
  }

  const nextCursor = Math.max(0, Math.min(deleteFrom, doc.length - (deleteTo - deleteFrom)));
  return {
    changes: { from: deleteFrom, to: deleteTo, insert: "" },
    selection: EditorSelection.cursor(nextCursor),
    userEvent,
  };
}

/**
 * Builds a single atomic transaction inserting an empty block below the target block
 * and placing the cursor on the new line.
 */
export function buildAddBelowTransaction(
  state: EditorState,
  block: DetectedBlock,
): TransactionSpec {
  const doc = state.doc;
  const needsBlankSeparator = block.type === "paragraph" || block.type === "blockquote";
  const hasNextLine = block.lastLineNumber < doc.lines;
  const nextLine = hasNextLine ? doc.line(block.lastLineNumber + 1) : null;
  const nextLineIsBlank = nextLine !== null && nextLine.text.trim().length === 0;

  if (needsBlankSeparator) {
    if (!hasNextLine) {
      return {
        changes: { from: block.to, to: block.to, insert: "\n\n" },
        selection: EditorSelection.cursor(block.to + 2),
        userEvent: "input",
      };
    }

    if (nextLineIsBlank && nextLine) {
      return {
        changes: { from: nextLine.from, to: nextLine.from, insert: "\n\n" },
        selection: EditorSelection.cursor(nextLine.from + 1),
        userEvent: "input",
      };
    }

    return {
      changes: { from: block.to, to: block.to, insert: "\n\n\n" },
      selection: EditorSelection.cursor(block.to + 2),
      userEvent: "input",
    };
  }

  if (isListBlockType(block.type) || !hasNextLine || nextLineIsBlank) {
    return {
      changes: { from: block.to, to: block.to, insert: "\n" },
      selection: EditorSelection.cursor(block.to + 1),
      userEvent: "input",
    };
  }

  return {
    changes: { from: block.to, to: block.to, insert: "\n\n" },
    selection: EditorSelection.cursor(block.to + 1),
    userEvent: "input",
  };
}
