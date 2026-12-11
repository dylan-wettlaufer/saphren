import { diffLines } from "diff";
import type { DiffLine } from "@shared/workspace-types";

/** Splits text into lines, stripping a single trailing newline while preserving blank lines. */
export function splitLines(chunk: string): string[] {
  if (chunk.length === 0) {
    return [];
  }
  // Strip a single trailing line terminator so we don't append a phantom empty
  // line while still preserving intentional blank lines.
  const withoutTrailingNewline = chunk.endsWith("\r\n")
    ? chunk.slice(0, -2)
    : chunk.endsWith("\n")
      ? chunk.slice(0, -1)
      : chunk;
  return withoutTrailingNewline.split(/\r?\n/);
}

/**
 * Computes a line-by-line diff between `oldText` and `newText` using `diffLines`.
 */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const changes = diffLines(oldText, newText);
  const result: DiffLine[] = [];

  for (const change of changes) {
    const type: DiffLine["type"] = change.added ? "added" : change.removed ? "removed" : "context";
    for (const line of splitLines(change.value)) {
      result.push({ type, value: line });
    }
  }

  return result;
}

/** Counts added and removed lines in a `DiffLine` sequence. */
export function countLineDiffChanges(lines: readonly DiffLine[]): {
  readonly added: number;
  readonly removed: number;
} {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.type === "added") {
      added += 1;
    } else if (line.type === "removed") {
      removed += 1;
    }
  }
  return { added, removed };
}
