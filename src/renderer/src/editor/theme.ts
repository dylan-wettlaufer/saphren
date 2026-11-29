import { HighlightStyle } from "@codemirror/language";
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
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--color-accent)",
    borderLeftWidth: "1.5px",
  },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    {
      backgroundColor: "var(--color-accent-selection)",
    },
  ".cm-activeLine, .cm-activeLineGutter": {
    backgroundColor: "transparent",
  },
};

export const sourceEditorTheme = EditorView.theme(
  {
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
      color: "var(--color-text-faint)",
      paddingRight: "24px",
      userSelect: "none",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      minWidth: "40px",
      padding: "0",
      textAlign: "right",
      fontSize: "12px",
      lineHeight: "24px",
      color: "var(--color-text-faint)",
    },
  },
  { dark: true },
);

export const livePreviewEditorTheme = EditorView.theme(
  {
    ...sharedBaseStyles,
    "&": {
      ...sharedBaseStyles["&"],
      fontFamily: "var(--font-sans)",
      fontSize: "15px",
      lineHeight: "1.6",
    },
    ".cm-scroller": {
      ...sharedBaseStyles[".cm-scroller"],
      fontFamily: "var(--font-sans)",
    },
    ".cm-line": {
      padding: "1px 0",
    },

    /* Headings */
    ".cm-lp-heading": {
      color: "var(--color-text-primary)",
      fontWeight: "600",
      letterSpacing: "-0.015em",
    },
    ".cm-lp-h1": {
      fontSize: "1.6em",
      lineHeight: "1.3",
      paddingTop: "8px",
      paddingBottom: "4px",
    },
    ".cm-lp-h2": {
      fontSize: "1.35em",
      lineHeight: "1.35",
      paddingTop: "10px",
      paddingBottom: "4px",
    },
    ".cm-lp-h3": {
      fontSize: "1.16em",
      lineHeight: "1.4",
      paddingTop: "8px",
      paddingBottom: "2px",
    },
    ".cm-lp-h4": {
      fontSize: "1.06em",
      lineHeight: "1.45",
      paddingTop: "6px",
      paddingBottom: "2px",
    },
    ".cm-lp-h5": {
      fontSize: "1em",
      lineHeight: "1.5",
      color: "var(--color-text-secondary)",
      paddingTop: "4px",
    },
    ".cm-lp-h6": {
      fontSize: "0.92em",
      lineHeight: "1.5",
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
      fontSize: "0.88em",
      color: "var(--color-code-text)",
      backgroundColor: "var(--color-code-inline-bg)",
      borderRadius: "3px",
      padding: "1px 4px",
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
      fontSize: "0.85em",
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
      color: "var(--color-text-faint)",
      userSelect: "none",
      fontSize: "0.9em",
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
      borderRadius: "3px",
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
      paddingLeft: "14px",
      color: "var(--color-text-reason)",
    },
    ".cm-lp-blockquote-nested": {
      borderLeft: "2px solid var(--color-border-control-hover)",
      paddingLeft: "26px",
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
      backgroundColor: "var(--color-border)",
      margin: "8px 0",
      userSelect: "none",
    },

    /* Fenced code blocks: flat neutral surface with top-right language label */
    ".cm-lp-code-line": {
      fontFamily: "var(--font-mono)",
      fontSize: "13.5px",
      lineHeight: "1.52",
      color: "var(--color-code-text)",
      backgroundColor: "var(--color-code-bg)",
      paddingLeft: "18px",
      paddingRight: "18px",
    },
    ".cm-lp-code-open": {
      borderTopLeftRadius: "4px",
      borderTopRightRadius: "4px",
      paddingTop: "8px",
      paddingBottom: "0px",
      marginTop: "6px",
    },
    ".cm-lp-code-close": {
      borderBottomLeftRadius: "4px",
      borderBottomRightRadius: "4px",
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
      borderRadius: "3px",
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
  },
  { dark: true },
);

export const saphrenHighlightStyle = HighlightStyle.define([
  /* Markdown tokens */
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
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: "var(--color-syntax-keyword)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--color-syntax-string)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--color-syntax-number)" },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: "var(--color-syntax-function)",
  },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--color-syntax-type)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--color-syntax-property)" },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: "var(--color-syntax-operator)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--color-syntax-comment)", fontStyle: "italic" },
  { tag: [tags.tagName, tags.labelName], color: "var(--color-syntax-tag)" },
]);
