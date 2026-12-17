import { HighlightStyle } from "@codemirror/language";
import { type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const sharedBaseStyles = {
  "&": {
    backgroundColor: "transparent",
    color: "var(--color-text-body)",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    overflow: "visible",
  },
  ".cm-content": {
    padding: "0",
    caretColor: "var(--color-accent)",
    minHeight: "360px",
  },
  ".cm-content ::selection, .cm-content *::selection": {
    backgroundColor: "var(--color-accent)",
    color: "var(--color-accent-ink)",
  },
  "&:not(.cm-focused) .cm-content ::selection, &:not(.cm-focused) .cm-content *::selection": {
    backgroundColor: "var(--color-accent-selection)",
    color: "inherit",
  },
  ".cm-activeLine, .cm-activeLineGutter": {
    backgroundColor: "transparent",
  },
};

const sourceThemeSpec = {
  ...sharedBaseStyles,
  "&": {
    ...sharedBaseStyles["&"],
    fontFamily: "var(--font-mono)",
    fontSize: "14px",
    lineHeight: "24px",
  },
  ".cm-scroller": {
    ...sharedBaseStyles[".cm-scroller"],
    fontFamily: "var(--font-mono)",
  },
  ".cm-line": {
    padding: "0",
    lineHeight: "24px",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    borderRight: "none",
    color: "var(--color-text-muted)",
    paddingRight: "24px",
    userSelect: "none",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    minWidth: "40px",
    padding: "0",
    textAlign: "right",
    fontSize: "12px",
    lineHeight: "24px",
    color: "var(--color-text-muted)",
  },
};

const livePreviewThemeSpec = {
  ...sharedBaseStyles,
  "&": {
    ...sharedBaseStyles["&"],
    fontFamily: "var(--font-sans)",
    fontSize: "16px",
    lineHeight: "1.68",
  },
  ".cm-scroller": {
    ...sharedBaseStyles[".cm-scroller"],
    fontFamily: "var(--font-sans)",
  },
  ".cm-line": {
    padding: "2px 0",
  },

  /* Headings (matched to Paper calm editorial type scale) */
  ".cm-lp-heading": {
    color: "var(--color-text-primary)",
    fontWeight: "600",
    letterSpacing: "-0.015em",
  },
  ".cm-lp-h1": {
    fontSize: "1.65rem",
    fontWeight: "650",
    lineHeight: "1.3",
    letterSpacing: "-0.02em",
    paddingTop: "16px",
    paddingBottom: "6px",
  },
  ".cm-lp-h1:first-child": {
    paddingTop: "2px",
  },
  ".cm-lp-h2": {
    fontSize: "1.3rem",
    fontWeight: "600",
    lineHeight: "1.35",
    letterSpacing: "-0.015em",
    paddingTop: "14px",
    paddingBottom: "4px",
  },
  ".cm-lp-h3": {
    fontSize: "1.1rem",
    fontWeight: "600",
    lineHeight: "1.4",
    letterSpacing: "-0.01em",
    paddingTop: "10px",
    paddingBottom: "2px",
  },
  ".cm-lp-h4": {
    fontSize: "16px",
    fontWeight: "600",
    lineHeight: "24px",
    paddingTop: "6px",
    paddingBottom: "2px",
  },
  ".cm-lp-h5": {
    fontSize: "15px",
    fontWeight: "600",
    lineHeight: "23px",
    color: "var(--color-text-secondary)",
    paddingTop: "4px",
  },
  ".cm-lp-h6": {
    fontSize: "14px",
    fontWeight: "600",
    lineHeight: "22px",
    color: "var(--color-text-muted)",
    paddingTop: "4px",
  },

  /* Inline styles */
  ".cm-lp-strong": {
    color: "var(--color-text-primary)",
    fontWeight: "600",
  },
  ".cm-lp-emphasis": {
    fontStyle: "italic",
  },
  ".cm-lp-strike": {
    textDecoration: "line-through",
    color: "var(--color-text-muted)",
  },
  ".cm-lp-inline-code": {
    fontFamily: "var(--font-mono)",
    fontSize: "0.84em",
    color: "var(--color-code-text)",
    backgroundColor: "var(--color-code-inline-bg)",
    border: "1px solid var(--color-border-subtle)",
    borderRadius: "5px",
    padding: "2px 6px",
  },
  ".cm-lp-inline-code::selection, .cm-lp-inline-code *::selection": {
    backgroundColor: "var(--color-accent)",
    color: "var(--color-accent-ink)",
  },
  ".cm-lp-link": {
    color: "var(--color-accent)",
    textDecoration: "underline",
    textDecorationColor: "var(--color-border-control-hover)",
    textUnderlineOffset: "3px",
    transition: "color 150ms ease, text-decoration-color 150ms ease",
  },
  ".cm-lp-link:hover": {
    color: "var(--color-accent-hover)",
    textDecorationColor: "var(--color-accent)",
  },
  "&.cm-mod-down .cm-lp-link": {
    cursor: "pointer",
  },
  ".cm-lp-syntax-muted": {
    fontFamily: "var(--font-mono)",
    fontSize: "0.82em",
    color: "var(--color-syntax-marker)",
    fontWeight: "400",
    fontStyle: "normal",
  },

  /* Lists & task items */
  ".cm-lp-bullet": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "1.1em",
    color: "var(--color-text-muted)",
    userSelect: "none",
    fontSize: "0.95em",
    lineHeight: "1",
  },
  ".cm-lp-ordered-mark": {
    color: "var(--color-text-muted)",
    fontVariantNumeric: "tabular-nums",
  },
  ".cm-lp-checkbox": {
    appearance: "none",
    WebkitAppearance: "none",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "15px",
    height: "15px",
    margin: "0 2px 0 0",
    verticalAlign: "-2px",
    borderRadius: "4px",
    border: "1px solid var(--color-border-control-hover)",
    backgroundColor: "transparent",
    cursor: "pointer",
    transition: "background-color 150ms ease, border-color 150ms ease",
    position: "relative",
  },
  ".cm-lp-checkbox:hover": {
    borderColor: "var(--color-accent)",
  },
  ".cm-lp-checkbox:checked": {
    backgroundColor: "var(--color-accent)",
    borderColor: "var(--color-accent)",
  },
  ".cm-lp-checkbox:checked::after": {
    content: '""',
    position: "absolute",
    width: "8px",
    height: "5px",
    borderLeft: "1.5px solid var(--color-accent-ink)",
    borderBottom: "1.5px solid var(--color-accent-ink)",
    transform: "rotate(-45deg) translate(0.5px, -0.5px)",
  },
  ".cm-lp-task-done": {
    color: "var(--color-text-muted)",
    textDecoration: "line-through",
    textDecorationColor: "var(--color-text-faint)",
  },

  /* Blockquotes */
  ".cm-lp-blockquote": {
    borderLeft: "2px solid var(--color-blockquote-border)",
    paddingLeft: "16px",
    fontStyle: "italic",
    color: "var(--color-text-secondary)",
  },
  ".cm-lp-blockquote-nested": {
    borderLeft: "2px solid var(--color-border-control-hover)",
    paddingLeft: "28px",
    fontStyle: "italic",
    color: "var(--color-text-secondary)",
  },

  /* Horizontal rule */
  ".cm-lp-hr-line": {
    paddingTop: "8px",
    paddingBottom: "8px",
  },
  ".cm-lp-hr": {
    display: "block",
    width: "100%",
    height: "1px",
    backgroundColor: "var(--color-border-strong)",
    margin: "8px 0",
    userSelect: "none",
  },

  /* Fenced code blocks */
  ".cm-lp-code-line": {
    fontFamily: "var(--font-mono)",
    fontSize: "13.5px",
    lineHeight: "1.55",
    color: "var(--color-code-text)",
    backgroundColor: "var(--color-code-bg)",
    paddingLeft: "18px",
    paddingRight: "18px",
  },
  ".cm-lp-code-open": {
    borderTopLeftRadius: "6px",
    borderTopRightRadius: "6px",
    paddingTop: "8px",
    paddingBottom: "0px",
    marginTop: "6px",
  },
  ".cm-lp-code-close": {
    borderBottomLeftRadius: "6px",
    borderBottomRightRadius: "6px",
    paddingTop: "4px",
    paddingBottom: "10px",
    marginBottom: "6px",
  },
  ".cm-lp-code-close-collapsed": {
    fontSize: "0px",
    lineHeight: "14px",
    paddingTop: "0",
    paddingBottom: "0",
  },
  ".cm-lp-code-header": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: "8px",
    width: "100%",
    fontFamily: "var(--font-sans)",
    fontSize: "12px",
    lineHeight: "16px",
    color: "var(--color-text-muted)",
    userSelect: "none",
  },
  ".cm-lp-code-lang": {
    fontFamily: "var(--font-sans)",
    fontSize: "11.5px",
    color: "var(--color-text-muted)",
  },
  ".cm-lp-code-copy": {
    background: "transparent",
    border: "none",
    padding: "0 4px",
    borderRadius: "4px",
    fontFamily: "var(--font-sans)",
    fontSize: "11.5px",
    color: "var(--color-text-muted)",
    cursor: "pointer",
    opacity: "0",
    transition: "opacity 150ms ease, color 150ms ease, background-color 150ms ease",
  },
  ".cm-lp-code-open:hover .cm-lp-code-copy, .cm-lp-code-copy:focus-visible": {
    opacity: "1",
  },
  ".cm-lp-code-copy:hover": {
    color: "var(--color-text-primary)",
    backgroundColor: "var(--color-surface-selected)",
  },

  /* Active block selection highlight (when block action popover is open) */
  ".cm-line.cm-selected-block": {
    backgroundColor: "var(--color-accent-block-bg)",
    marginLeft: "-6px",
    marginRight: "-6px",
    paddingLeft: "6px",
    paddingRight: "6px",
    transition: "background-color 120ms ease",
  },
  ".cm-line.cm-selected-block-first": {
    borderTopLeftRadius: "6px",
    borderTopRightRadius: "6px",
  },
  ".cm-line.cm-selected-block-last": {
    borderBottomLeftRadius: "6px",
    borderBottomRightRadius: "6px",
  },
  ".cm-line.cm-lp-blockquote.cm-selected-block": {
    marginLeft: "0",
    paddingLeft: "16px",
  },
  ".cm-line.cm-lp-blockquote-nested.cm-selected-block": {
    marginLeft: "0",
    paddingLeft: "28px",
  },
  ".cm-line.cm-lp-code-line.cm-selected-block": {
    backgroundColor: "color-mix(in srgb, var(--color-code-bg) 82%, var(--color-accent) 18%)",
    marginLeft: "0",
    marginRight: "0",
    paddingLeft: "18px",
    paddingRight: "18px",
  },

  /* Heading fold placeholder */
  ".cm-lp-fold-placeholder": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    marginLeft: "6px",
    padding: "0 6px",
    height: "18px",
    verticalAlign: "middle",
    borderRadius: "9999px",
    border: "1px solid var(--color-border-control)",
    backgroundColor: "var(--color-surface-hover)",
    color: "var(--color-text-muted)",
    fontFamily: "var(--font-sans)",
    fontSize: "12px",
    fontWeight: "500",
    lineHeight: "1",
    cursor: "pointer",
    transition: "background-color 150ms ease, color 150ms ease, border-color 150ms ease",
  },
  ".cm-lp-fold-placeholder:hover": {
    backgroundColor: "var(--color-surface-selected)",
    borderColor: "var(--color-border-control-hover)",
    color: "var(--color-text-primary)",
  },

  /* Empty line placeholder */
  ".cm-lp-empty-placeholder": {
    color: "var(--color-text-muted)",
    pointerEvents: "none",
    userSelect: "none",
  },
};

const sourceThemeLight = EditorView.theme(sourceThemeSpec, { dark: false });
const sourceThemeDark = EditorView.theme(sourceThemeSpec, { dark: true });
const livePreviewThemeLight = EditorView.theme(livePreviewThemeSpec, { dark: false });
const livePreviewThemeDark = EditorView.theme(livePreviewThemeSpec, { dark: true });

export function getSourceEditorTheme(isDark: boolean): Extension {
  return isDark ? sourceThemeDark : sourceThemeLight;
}

export function getLivePreviewEditorTheme(isDark: boolean): Extension {
  return isDark ? livePreviewThemeDark : livePreviewThemeLight;
}

export const saphrenHighlightStyle = HighlightStyle.define([
  /* Markdown tokens */
  { tag: tags.heading1, color: "var(--color-text-primary)", fontWeight: "650" },
  { tag: tags.heading, color: "var(--color-text-primary)", fontWeight: "600" },
  { tag: tags.strong, color: "var(--color-text-primary)", fontWeight: "600" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--color-text-muted)" },
  { tag: tags.quote, color: "var(--color-text-reason)" },
  { tag: tags.monospace, color: "var(--color-code-text)" },
  { tag: [tags.link, tags.url], color: "var(--color-accent)" },
  {
    tag: [tags.processingInstruction, tags.meta, tags.contentSeparator],
    color: "var(--color-syntax-marker)",
    fontWeight: "400",
    fontStyle: "normal",
  },

  /* Fenced code syntax highlighting */
  {
    tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword],
    color: "var(--color-syntax-keyword)",
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp],
    color: "var(--color-syntax-string)",
  },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--color-syntax-number)" },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: "var(--color-syntax-function)",
  },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--color-syntax-type)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--color-syntax-property)" },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: "var(--color-syntax-operator)" },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: "var(--color-syntax-comment)",
    fontStyle: "italic",
  },
  { tag: [tags.tagName, tags.labelName], color: "var(--color-syntax-tag)" },
]);
