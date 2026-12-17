import { codeFolding } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

export interface SelectedBlockRange {
  readonly from: number;
  readonly to: number;
}

/**
 * Dispatched to highlight (or clear) the active block's lines when the block popover opens/closes.
 */
export const setSelectedBlockEffect = StateEffect.define<SelectedBlockRange | null>();

function buildSelectedBlockDecorations(
  state: EditorState,
  range: SelectedBlockRange,
): DecorationSet {
  const docLen = state.doc.length;
  const clampedFrom = Math.max(0, Math.min(range.from, docLen));
  const clampedTo = Math.max(clampedFrom, Math.min(range.to, docLen));

  const firstLine = state.doc.lineAt(clampedFrom);
  const lastLine = state.doc.lineAt(clampedTo);
  const decorations: Range<Decoration>[] = [];

  for (let lineNum = firstLine.number; lineNum <= lastLine.number; lineNum += 1) {
    const line = state.doc.line(lineNum);
    const classes = ["cm-selected-block"];
    if (lineNum === firstLine.number) {
      classes.push("cm-selected-block-first");
    }
    if (lineNum === lastLine.number) {
      classes.push("cm-selected-block-last");
    }
    decorations.push(Decoration.line({ class: classes.join(" ") }).range(line.from));
  }

  return Decoration.set(decorations, true);
}

/**
 * Per-editor StateField holding line decorations for the currently selected block.
 */
export const selectedBlockField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    let nextRange: SelectedBlockRange | null | undefined;
    for (const effect of tr.effects) {
      if (effect.is(setSelectedBlockEffect)) {
        nextRange = effect.value;
      }
    }

    if (nextRange !== undefined) {
      return nextRange ? buildSelectedBlockDecorations(tr.state, nextRange) : Decoration.none;
    }

    if (tr.docChanged && decorations !== Decoration.none) {
      return Decoration.none;
    }

    return decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * Creates the Live Preview heading folding extension with a quiet inline expand placeholder.
 */
export function createLivePreviewFoldingExtension(): Extension {
  return codeFolding({
    placeholderDOM(_view, onclick) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cm-lp-fold-placeholder";
      btn.textContent = "…";
      btn.title = "Expand section";
      btn.setAttribute("aria-label", "Expand folded section");
      btn.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        onclick(event);
      });
      return btn;
    },
  });
}
