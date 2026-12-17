import { EditorView, WidgetType } from "@codemirror/view";

const BULLET_GLYPHS = ["•", "◦", "▪"] as const;

export class BulletWidget extends WidgetType {
  constructor(private readonly depth: number) {
    super();
  }

  override eq(other: BulletWidget): boolean {
    return this.depth === other.depth;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-bullet";
    span.setAttribute("aria-hidden", "true");
    const index = Math.min(Math.max(this.depth, 0), BULLET_GLYPHS.length - 1);
    span.textContent = BULLET_GLYPHS[index]!;
    return span;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

export class CheckboxWidget extends WidgetType {
  constructor(
    private readonly checked: boolean,
    private readonly markerFrom: number,
    private readonly markerTo: number,
  ) {
    super();
  }

  override eq(other: CheckboxWidget): boolean {
    return (
      this.checked === other.checked &&
      this.markerFrom === other.markerFrom &&
      this.markerTo === other.markerTo
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = this.checked;
    input.className = "cm-lp-checkbox";
    input.setAttribute("aria-label", this.checked ? "Mark task incomplete" : "Mark task complete");

    // Prevent CodeMirror from moving the caret onto the raw `[ ]` marker when toggling.
    input.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });

    input.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const nextText = this.checked ? "[ ]" : "[x]";
      view.dispatch({
        changes: {
          from: this.markerFrom,
          to: this.markerTo,
          insert: nextText,
        },
      });
    });

    return input;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

export class HorizontalRuleWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  override toDOM(): HTMLElement {
    const hr = document.createElement("span");
    hr.className = "cm-lp-hr";
    hr.setAttribute("aria-hidden", "true");
    return hr;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

export class EmptyLinePlaceholderWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-empty-placeholder";
    span.setAttribute("aria-hidden", "true");
    span.textContent = "Type / to insert content";
    return span;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

export class CodeBlockHeaderWidget extends WidgetType {
  constructor(
    private readonly language: string,
    private readonly codeFrom: number,
    private readonly codeTo: number,
  ) {
    super();
  }

  override eq(other: CodeBlockHeaderWidget): boolean {
    return (
      this.language === other.language &&
      this.codeFrom === other.codeFrom &&
      this.codeTo === other.codeTo
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("span");
    wrapper.className = "cm-lp-code-header";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "cm-lp-code-copy";
    copyBtn.textContent = "Copy";
    copyBtn.setAttribute("aria-label", "Copy code block");

    let resetTimer: number | null = null;

    copyBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });

    copyBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const code =
        this.codeTo >= this.codeFrom ? view.state.sliceDoc(this.codeFrom, this.codeTo) : "";
      void navigator.clipboard?.writeText(code).then(() => {
        copyBtn.textContent = "Copied";
        if (resetTimer !== null) {
          window.clearTimeout(resetTimer);
        }
        resetTimer = window.setTimeout(() => {
          copyBtn.textContent = "Copy";
          resetTimer = null;
        }, 1400);
      });
    });

    wrapper.appendChild(copyBtn);

    if (this.language.length > 0) {
      const label = document.createElement("span");
      label.className = "cm-lp-code-lang";
      label.textContent = this.language;
      wrapper.appendChild(label);
    }

    return wrapper;
  }

  override ignoreEvent(event: Event): boolean {
    const target = event.target as HTMLElement | null;
    return Boolean(target?.closest(".cm-lp-code-copy"));
  }
}
