import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { detectActiveEmptyLine } from "./block-insert";
import {
  BulletWidget,
  CheckboxWidget,
  CodeBlockHeaderWidget,
  EmptyLinePlaceholderWidget,
  HorizontalRuleWidget,
} from "./widgets";

export interface LivePreviewOptions {
  readonly onOpenLink?: (url: string) => void;
}

const HEADING_LEVEL_BY_NODE: Record<string, number> = {
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
  ATXHeading4: 4,
  ATXHeading5: 5,
  ATXHeading6: 6,
  SetextHeading1: 1,
  SetextHeading2: 2,
};

const hiddenDecoration = Decoration.replace({});
const strongMark = Decoration.mark({ class: "cm-lp-strong" });
const emphasisMark = Decoration.mark({ class: "cm-lp-emphasis" });
const strikeMark = Decoration.mark({ class: "cm-lp-strike" });
const inlineCodeMark = Decoration.mark({ class: "cm-lp-inline-code" });
const orderedMark = Decoration.mark({ class: "cm-lp-ordered-mark" });
const taskDoneMark = Decoration.mark({ class: "cm-lp-task-done" });
const mutedSyntaxMark = Decoration.mark({ class: "cm-lp-syntax-muted" });
const emptyLinePlaceholderDecoration = Decoration.widget({
  widget: new EmptyLinePlaceholderWidget(),
  side: 1,
});

function selectionIntersectsRange(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

function selectionIntersectsLine(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  return selectionIntersectsRange(state, line.from, line.to);
}

function addLineClass(lineClasses: Map<number, Set<string>>, lineFrom: number, cls: string): void {
  let set = lineClasses.get(lineFrom);
  if (!set) {
    set = new Set<string>();
    lineClasses.set(lineFrom, set);
  }
  set.add(cls);
}

function countLeadingIndentColumns(text: string): number {
  let cols = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === " ") {
      cols += 1;
    } else if (ch === "\t") {
      cols += 2;
    } else {
      break;
    }
  }
  return cols;
}

function findDirectChildren(node: SyntaxNode, name: string): SyntaxNode[] {
  const matches: SyntaxNode[] = [];
  let child = node.firstChild;
  while (child) {
    if (child.name === name) {
      matches.push(child);
    }
    child = child.nextSibling;
  }
  return matches;
}

function buildLivePreviewDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const doc = state.doc;
  const decorations: Range<Decoration>[] = [];
  const lineClasses = new Map<number, Set<string>>();
  // Track quote depth per line so nested blockquotes receive distinct indentation.
  const quoteDepthByLine = new Map<number, number>();
  // Track occupied single-line replacement spans so nested/adjacent rules never overlap.
  const replaceSpans: Array<{ from: number; to: number }> = [];

  const canReplace = (from: number, to: number): boolean => {
    if (from > to) {
      return false;
    }
    // Single-line guard required for ViewPlugin decorations.
    if (doc.lineAt(from).number !== doc.lineAt(to).number) {
      return false;
    }
    for (const span of replaceSpans) {
      if (from < span.to && to > span.from) {
        return false;
      }
    }
    return true;
  };

  const pushReplace = (from: number, to: number, decoration: Decoration): boolean => {
    if (!canReplace(from, to)) {
      return false;
    }
    replaceSpans.push({ from, to });
    decorations.push(decoration.range(from, to));
    return true;
  };

  const tree = syntaxTree(state);

  for (const visible of view.visibleRanges) {
    const visibleStartLine = doc.lineAt(visible.from).number;
    const visibleEndLine = doc.lineAt(visible.to).number;

    tree.iterate({
      from: visible.from,
      to: visible.to,
      enter(nodeRef) {
        const { name, from, to } = nodeRef;
        const node = nodeRef.node;

        /* Fenced code blocks: handle whole block and skip internal Markdown traversal */
        if (name === "FencedCode") {
          const openLine = doc.lineAt(from);
          const closeLine = doc.lineAt(to);
          const codeMarks = findDirectChildren(node, "CodeMark");
          const codeInfo = node.getChild("CodeInfo");
          const hasClosingFence =
            codeMarks.length >= 2 && doc.lineAt(codeMarks[codeMarks.length - 1]!.from).number > openLine.number;
          const isEditingBlock = selectionIntersectsRange(state, from, to);

          const startLine = Math.max(openLine.number, visibleStartLine);
          const endLine = Math.min(closeLine.number, visibleEndLine);

          for (let lineNum = startLine; lineNum <= endLine; lineNum += 1) {
            const line = doc.line(lineNum);
            addLineClass(lineClasses, line.from, "cm-lp-code-line");
            if (lineNum === openLine.number) {
              addLineClass(lineClasses, line.from, "cm-lp-code-open");
            }
            if (lineNum === closeLine.number) {
              addLineClass(lineClasses, line.from, "cm-lp-code-close");
            }
          }

          if (!isEditingBlock) {
            const language = codeInfo ? doc.sliceString(codeInfo.from, codeInfo.to).trim() : "";
            const bodyStartLineNum = Math.min(openLine.number + 1, closeLine.number);
            const bodyEndLineNum = hasClosingFence
              ? Math.max(closeLine.number - 1, openLine.number)
              : closeLine.number;
            const hasBody = bodyEndLineNum >= bodyStartLineNum && bodyStartLineNum > openLine.number;
            const bodyFrom = hasBody ? doc.line(bodyStartLineNum).from : openLine.to;
            const bodyTo = hasBody ? doc.line(bodyEndLineNum).to : openLine.to;

            if (openLine.number >= visibleStartLine && openLine.number <= visibleEndLine) {
              pushReplace(
                openLine.from,
                openLine.to,
                Decoration.replace({
                  widget: new CodeBlockHeaderWidget(language, bodyFrom, bodyTo),
                }),
              );
            }

            if (
              hasClosingFence &&
              closeLine.number >= visibleStartLine &&
              closeLine.number <= visibleEndLine
            ) {
              addLineClass(lineClasses, closeLine.from, "cm-lp-code-close-collapsed");
              pushReplace(closeLine.from, closeLine.to, hiddenDecoration);
            }
          } else {
            for (const mark of codeMarks) {
              if (mark.from < mark.to) {
                decorations.push(mutedSyntaxMark.range(mark.from, mark.to));
              }
            }
            if (codeInfo && codeInfo.from < codeInfo.to) {
              decorations.push(mutedSyntaxMark.range(codeInfo.from, codeInfo.to));
            }
          }

          return false;
        }

        /* Headings */
        const headingLevel = HEADING_LEVEL_BY_NODE[name];
        if (headingLevel !== undefined) {
          const line = doc.lineAt(from);
          addLineClass(lineClasses, line.from, "cm-lp-heading");
          addLineClass(lineClasses, line.from, `cm-lp-h${headingLevel}`);

          const activeLine = view.hasFocus && selectionIntersectsLine(state, from);
          const headerMarks = findDirectChildren(node, "HeaderMark");

          for (const mark of headerMarks) {
            // Only collapse ATX `#` markers on the heading line; leave Setext underlines intact.
            if (doc.lineAt(mark.from).number !== line.number) {
              continue;
            }
            if (activeLine) {
              decorations.push(mutedSyntaxMark.range(mark.from, mark.to));
            } else {
              let hideFrom = mark.from;
              let hideTo = mark.to;
              if (mark.from === line.from || doc.sliceString(mark.to, mark.to + 1) === " ") {
                if (hideTo < line.to && doc.sliceString(hideTo, hideTo + 1) === " ") {
                  hideTo += 1;
                }
              } else if (hideFrom > line.from && doc.sliceString(hideFrom - 1, hideFrom) === " ") {
                hideFrom -= 1;
              }
              pushReplace(hideFrom, hideTo, hiddenDecoration);
            }
          }
          return;
        }

        /* Horizontal rule */
        if (name === "HorizontalRule") {
          const line = doc.lineAt(from);
          addLineClass(lineClasses, line.from, "cm-lp-hr-line");
          if (!selectionIntersectsLine(state, from)) {
            pushReplace(
              from,
              to,
              Decoration.replace({ widget: new HorizontalRuleWidget() }),
            );
          } else {
            decorations.push(mutedSyntaxMark.range(from, to));
          }
          return false;
        }

        /* Blockquote markers */
        if (name === "QuoteMark") {
          const line = doc.lineAt(from);
          const depth = (quoteDepthByLine.get(line.from) ?? 0) + 1;
          quoteDepthByLine.set(line.from, depth);

          if (!selectionIntersectsLine(state, from)) {
            let hideTo = to;
            if (hideTo < line.to && doc.sliceString(hideTo, hideTo + 1) === " ") {
              hideTo += 1;
            }
            pushReplace(from, hideTo, hiddenDecoration);
          } else {
            decorations.push(mutedSyntaxMark.range(from, to));
          }
          return;
        }

        /* List items (bullets, ordered markers, interactive task checkboxes) */
        if (name === "ListItem") {
          const listMark = node.getChild("ListMark");
          if (!listMark) {
            return;
          }

          const line = doc.lineAt(listMark.from);
          const markText = doc.sliceString(listMark.from, listMark.to);
          const taskNode = node.getChild("Task");
          const taskMarker = taskNode?.getChild("TaskMarker") ?? null;

          if (taskNode && taskMarker && doc.lineAt(taskMarker.from).number === line.number) {
            const markerText = doc.sliceString(taskMarker.from, taskMarker.to);
            const checked = markerText.toLowerCase() === "[x]";
            const replaceFrom = listMark.from;
            const replaceTo = taskMarker.to;

            if (!selectionIntersectsRange(state, replaceFrom, replaceTo)) {
              pushReplace(
                replaceFrom,
                replaceTo,
                Decoration.replace({
                  widget: new CheckboxWidget(checked, taskMarker.from, taskMarker.to),
                }),
              );
            } else {
              decorations.push(mutedSyntaxMark.range(replaceFrom, replaceTo));
            }

            if (checked) {
              let textFrom = taskMarker.to;
              if (textFrom < line.to && doc.sliceString(textFrom, textFrom + 1) === " ") {
                textFrom += 1;
              }
              const textTo = Math.min(taskNode.to, line.to);
              if (textFrom < textTo) {
                decorations.push(taskDoneMark.range(textFrom, textTo));
              }
            }
            return;
          }

          // Bullet list item (`-`, `*`, `+`)
          if (markText === "-" || markText === "*" || markText === "+") {
            if (!selectionIntersectsRange(state, listMark.from, listMark.to)) {
              const leading = doc.sliceString(line.from, listMark.from);
              const depth = Math.floor(countLeadingIndentColumns(leading) / 2);
              pushReplace(
                listMark.from,
                listMark.to,
                Decoration.replace({ widget: new BulletWidget(depth) }),
              );
            } else {
              decorations.push(mutedSyntaxMark.range(listMark.from, listMark.to));
            }
          } else {
            // Ordered list marker (`1.`, `2)`, etc.)
            decorations.push(orderedMark.range(listMark.from, listMark.to));
          }
          return;
        }

        /* Strong emphasis (**bold** / __bold__) */
        if (name === "StrongEmphasis") {
          const editing = selectionIntersectsRange(state, from, to);
          decorations.push(strongMark.range(from, to));
          for (const mark of findDirectChildren(node, "EmphasisMark")) {
            if (!editing) {
              pushReplace(mark.from, mark.to, hiddenDecoration);
            } else {
              decorations.push(mutedSyntaxMark.range(mark.from, mark.to));
            }
          }
          return;
        }

        /* Emphasis (*italic* / _italic_) */
        if (name === "Emphasis") {
          const editing = selectionIntersectsRange(state, from, to);
          decorations.push(emphasisMark.range(from, to));
          for (const mark of findDirectChildren(node, "EmphasisMark")) {
            if (!editing) {
              pushReplace(mark.from, mark.to, hiddenDecoration);
            } else {
              decorations.push(mutedSyntaxMark.range(mark.from, mark.to));
            }
          }
          return;
        }

        /* Strikethrough (~~strike~~) */
        if (name === "Strikethrough") {
          const editing = selectionIntersectsRange(state, from, to);
          decorations.push(strikeMark.range(from, to));
          for (const mark of findDirectChildren(node, "StrikethroughMark")) {
            if (!editing) {
              pushReplace(mark.from, mark.to, hiddenDecoration);
            } else {
              decorations.push(mutedSyntaxMark.range(mark.from, mark.to));
            }
          }
          return;
        }

        /* Inline code (`code`) */
        if (name === "InlineCode") {
          const editing = selectionIntersectsRange(state, from, to);
          const marks = findDirectChildren(node, "CodeMark");
          if (marks.length >= 2) {
            const openMark = marks[0]!;
            const closeMark = marks[marks.length - 1]!;
            const innerFrom = openMark.to;
            const innerTo = closeMark.from;
            if (!editing) {
              pushReplace(openMark.from, openMark.to, hiddenDecoration);
              if (innerFrom < innerTo) {
                decorations.push(inlineCodeMark.range(innerFrom, innerTo));
              }
              pushReplace(closeMark.from, closeMark.to, hiddenDecoration);
            } else {
              decorations.push(inlineCodeMark.range(from, to));
              decorations.push(mutedSyntaxMark.range(openMark.from, openMark.to));
              decorations.push(mutedSyntaxMark.range(closeMark.from, closeMark.to));
            }
          } else {
            decorations.push(inlineCodeMark.range(from, to));
          }
          return false;
        }

        /* Inline links ([label](url)) */
        if (name === "Link") {
          const linkMarks = findDirectChildren(node, "LinkMark");
          const urlNode = node.getChild("URL");
          if (linkMarks.length < 3 || !urlNode) {
            return;
          }

          const openBracket = linkMarks.find((m) => doc.sliceString(m.from, m.to) === "[");
          const closeBracket = linkMarks.find((m) => doc.sliceString(m.from, m.to) === "]");
          const openParen = linkMarks.find(
            (m) => m.from >= (closeBracket?.to ?? 0) && doc.sliceString(m.from, m.to) === "(",
          );
          if (!openBracket || !closeBracket || !openParen) {
            return;
          }

          const url = doc.sliceString(urlNode.from, urlNode.to).trim();
          const editing = selectionIntersectsRange(state, from, to);
          const linkMarkDeco = Decoration.mark({
            class: "cm-lp-link",
            attributes: {
              "data-href": url,
              title: url ? `${url} (Cmd/Ctrl+Click to open)` : "",
            },
          });

          if (!editing) {
            pushReplace(openBracket.from, openBracket.to, hiddenDecoration);
            if (openBracket.to < closeBracket.from) {
              decorations.push(linkMarkDeco.range(openBracket.to, closeBracket.from));
            }
            pushReplace(closeBracket.from, to, hiddenDecoration);
          } else {
            if (openBracket.to < closeBracket.from) {
              decorations.push(linkMarkDeco.range(openBracket.to, closeBracket.from));
            }
            decorations.push(mutedSyntaxMark.range(openBracket.from, openBracket.to));
            decorations.push(mutedSyntaxMark.range(closeBracket.from, to));
          }
          return;
        }

        /* Standalone autolink URLs (not inside `[label](url)`) */
        if (name === "URL" && node.parent?.name !== "Link") {
          const url = doc.sliceString(from, to).trim();
          decorations.push(
            Decoration.mark({
              class: "cm-lp-link",
              attributes: {
                "data-href": url,
                title: `${url} (Cmd/Ctrl+Click to open)`,
              },
            }).range(from, to),
          );
        }
      },
    });
  }

  for (const [lineFrom, depth] of quoteDepthByLine) {
    addLineClass(lineClasses, lineFrom, depth > 1 ? "cm-lp-blockquote-nested" : "cm-lp-blockquote");
  }

  for (const [lineFrom, classes] of lineClasses) {
    decorations.push(
      Decoration.line({
        class: Array.from(classes).join(" "),
      }).range(lineFrom),
    );
  }

  if (view.hasFocus) {
    const activeEmptyLine = detectActiveEmptyLine(state);
    if (activeEmptyLine) {
      decorations.push(emptyLinePlaceholderDecoration.range(activeEmptyLine.from));
    }
  }

  return Decoration.set(decorations, true);
}

/**
 * Creates the CodeMirror 6 Live Preview extension that renders Markdown syntax inline
 * and reveals raw syntax tokens when the cursor enters them.
 */
export function createLivePreviewExtension(options: LivePreviewOptions = {}): Extension {
  const onOpenLink = options.onOpenLink;

  const livePreviewPlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private readonly view: EditorView;
      private readonly handleKeyChange: (event: KeyboardEvent) => void;
      private readonly handleWindowBlur: () => void;

      constructor(view: EditorView) {
        this.view = view;
        this.decorations = buildLivePreviewDecorations(view);

        this.handleKeyChange = (event: KeyboardEvent) => {
          const modDown = event.metaKey || event.ctrlKey;
          this.view.dom.classList.toggle("cm-mod-down", modDown);
        };
        this.handleWindowBlur = () => {
          this.view.dom.classList.remove("cm-mod-down");
        };

        window.addEventListener("keydown", this.handleKeyChange);
        window.addEventListener("keyup", this.handleKeyChange);
        window.addEventListener("blur", this.handleWindowBlur);
      }

      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.focusChanged ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = buildLivePreviewDecorations(update.view);
        }
      }

      destroy(): void {
        window.removeEventListener("keydown", this.handleKeyChange);
        window.removeEventListener("keyup", this.handleKeyChange);
        window.removeEventListener("blur", this.handleWindowBlur);
        this.view.dom.classList.remove("cm-mod-down");
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
      eventHandlers: {
        mousedown(event) {
          if (!onOpenLink || !(event.metaKey || event.ctrlKey)) {
            return false;
          }
          const target = event.target as HTMLElement | null;
          const linkEl = target?.closest<HTMLElement>("[data-href]");
          const href = linkEl?.getAttribute("data-href");
          if (href) {
            event.preventDefault();
            onOpenLink(href);
            return true;
          }
          return false;
        },
      },
    },
  );

  return livePreviewPlugin;
}
