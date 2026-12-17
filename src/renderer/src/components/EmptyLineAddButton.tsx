import type { RefObject } from "react";
import { PlusSvg } from "./Icons";

interface EmptyLineAddButtonProps {
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly top: number;
  readonly isMenuOpen: boolean;
  readonly onToggleMenu: (anchorRect: DOMRect) => void;
}

export function EmptyLineAddButton({
  buttonRef,
  top,
  isMenuOpen,
  onToggleMenu,
}: EmptyLineAddButtonProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      style={{ top }}
      data-testid="empty-line-add-button"
      aria-label="Insert block"
      aria-haspopup="menu"
      aria-expanded={isMenuOpen}
      title="Insert block"
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={(event) => {
        event.stopPropagation();
        onToggleMenu(event.currentTarget.getBoundingClientRect());
      }}
      className={`absolute right-[calc(100%+4px)] sm:right-[calc(100%+8px)] z-20 inline-flex size-6 items-center justify-center rounded-[7px] border bg-surface-elevated shadow-xs transition-[border-color,background-color,color] duration-150 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
        isMenuOpen
          ? "border-accent/50 text-accent"
          : "border-border-control text-text-secondary hover:border-border-control-hover hover:text-text-primary"
      }`}
    >
      <PlusSvg size={13} strokeWidth={1.85} />
    </button>
  );
}
