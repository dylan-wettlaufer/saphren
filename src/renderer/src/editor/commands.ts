import { markdownKeymap } from "@codemirror/lang-markdown";
import { EditorSelection, type ChangeSpec } from "@codemirror/state";
import type { Command, KeyBinding } from "@codemirror/view";

const TASK_LINE_RE = /^(\s*)([-*+])\s+\[([ xX])\](?:\s+(.*))?$/;
const URL_LIKE_RE = /^(https?:\/\/|mailto:)\S+$/i;

function toggleInlineMarker(marker: string): Command {
  const len = marker.length;

  return (view) => {
    const { state } = view;
    const changes: ChangeSpec[] = [];
    const nextRanges: ReturnType<typeof EditorSelection.range>[] = [];
    let delta = 0;

    for (const range of state.selection.ranges) {
      const { from, to } = range;
      const before = from >= len ? state.sliceDoc(from - len, from) : "";
      const after = to + len <= state.doc.length ? state.sliceDoc(to, to + len) : "";

      if (before === marker && after === marker) {
        // Unwrap markers immediately surrounding the selection/cursor.
        changes.push({ from: from - len, to: from, insert: "" });
        changes.push({ from: to, to: to + len, insert: "" });
        const newFrom = from - len + delta;
        const newTo = to - len + delta;
        nextRanges.push(EditorSelection.range(newFrom, newTo));
        delta -= len * 2;
        continue;
      }

      if (!range.empty) {
        const selected = state.sliceDoc(from, to);
        if (
          selected.length >= len * 2 &&
          selected.startsWith(marker) &&
          selected.endsWith(marker)
        ) {
          // Unwrap markers included inside the selection.
          const unwrapped = selected.slice(len, selected.length - len);
          changes.push({ from, to, insert: unwrapped });
          const newFrom = from + delta;
          nextRanges.push(EditorSelection.range(newFrom, newFrom + unwrapped.length));
          delta -= len * 2;
          continue;
        }

        const wrapped = `${marker}${selected}${marker}`;
        changes.push({ from, to, insert: wrapped });
        const newFrom = from + len + delta;
        nextRanges.push(EditorSelection.range(newFrom, newFrom + selected.length));
        delta += len * 2;
        continue;
      }

      // Empty selection: insert paired markers with cursor centered inside.
      changes.push({ from, to, insert: `${marker}${marker}` });
      const cursor = from + len + delta;
      nextRanges.push(EditorSelection.cursor(cursor));
      delta += len * 2;
    }

    view.dispatch({
      changes,
      selection: EditorSelection.create(nextRanges, state.selection.mainIndex),
      userEvent: "input.format",
    });
    return true;
  };
}

const insertMarkdownLink: Command = (view) => {
  const { state } = view;
  const main = state.selection.main;
  const selected = state.sliceDoc(main.from, main.to);

  if (!main.empty && URL_LIKE_RE.test(selected.trim())) {
    const url = selected.trim();
    const insert = `[](${url})`;
    view.dispatch({
      changes: { from: main.from, to: main.to, insert },
      selection: EditorSelection.cursor(main.from + 1),
      userEvent: "input.format",
    });
    return true;
  }

  if (!main.empty) {
    const insert = `[${selected}](url)`;
    const urlStart = main.from + selected.length + 3;
    view.dispatch({
      changes: { from: main.from, to: main.to, insert },
      selection: EditorSelection.range(urlStart, urlStart + 3),
      userEvent: "input.format",
    });
    return true;
  }

  const insert = "[](url)";
  view.dispatch({
    changes: { from: main.from, to: main.to, insert },
    selection: EditorSelection.cursor(main.from + 1),
    userEvent: "input.format",
  });
  return true;
};

const continueTaskListOnEnter: Command = (view) => {
  const { state } = view;
  if (state.selection.ranges.length !== 1) {
    return false;
  }

  const range = state.selection.main;
  if (!range.empty) {
    return false;
  }

  const line = state.doc.lineAt(range.head);
  const match = TASK_LINE_RE.exec(line.text);
  if (!match) {
    return false;
  }

  const indent = match[1] ?? "";
  const bullet = match[2] ?? "-";
  const body = match[4] ?? "";
  const prefixLength = indent.length + bullet.length + 5; // e.g. `- [ ]`

  if (range.head - line.from < prefixLength) {
    return false;
  }

  // Pressing Enter on an empty task item clears the prefix and exits the list.
  if (body.trim().length === 0 && range.head === line.to) {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: "" },
      selection: EditorSelection.cursor(line.from),
      userEvent: "input",
    });
    return true;
  }

  const nextPrefix = `\n${indent}${bullet} [ ] `;
  view.dispatch({
    changes: { from: range.head, to: range.head, insert: nextPrefix },
    selection: EditorSelection.cursor(range.head + nextPrefix.length),
    userEvent: "input",
  });
  return true;
};

export const markdownEditingKeymap: readonly KeyBinding[] = [
  { key: "Mod-b", run: toggleInlineMarker("**") },
  { key: "Mod-i", run: toggleInlineMarker("*") },
  { key: "Mod-Shift-x", run: toggleInlineMarker("~~") },
  { key: "Mod-`", run: toggleInlineMarker("`") },
  { key: "Mod-k", run: insertMarkdownLink },
  { key: "Enter", run: continueTaskListOnEnter },
  ...markdownKeymap,
];
