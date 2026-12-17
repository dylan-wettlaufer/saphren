import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { BlockType } from "../editor/block-detect";
import type { BlockAction, TurnIntoTarget } from "../editor/block-transforms";
import {
  BlockquoteSvg,
  BulletListSvg,
  CodeBracesSvg,
  CopySvg,
  IndentSvg,
  OrderedListSvg,
  OutdentSvg,
  PlusSquareSvg,
  ScissorsSvg,
  TodoListSvg,
  TrashSvg,
} from "./Icons";

export interface PopoverAnchorRect {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export interface PopoverPosition {
  readonly top: number;
  readonly left: number;
  readonly placement: "bottom" | "top";
}

interface BlockActionPopoverProps {
  readonly popoverRef: RefObject<HTMLDivElement | null>;
  readonly pillRef: RefObject<HTMLDivElement | null>;
  readonly scrollContainerRef: RefObject<HTMLDivElement | null>;
  readonly anchorRect: PopoverAnchorRect;
  readonly currentBlockType: BlockType;
  readonly canOutdent: boolean;
  readonly onTurnInto: (target: TurnIntoTarget) => void;
  readonly onAction: (action: BlockAction) => void;
  readonly onClose: (options?: { readonly restoreFocus?: boolean }) => void;
}

interface TurnIntoOption {
  readonly target: TurnIntoTarget;
  readonly label: string;
  readonly content: ReactNode;
}

const HEADING_ROW_OPTIONS: readonly TurnIntoOption[] = [
  { target: "paragraph", label: "Text", content: "T" },
  { target: "heading1", label: "Heading 1", content: "H1" },
  { target: "heading2", label: "Heading 2", content: "H2" },
  { target: "heading3", label: "Heading 3", content: "H3" },
  { target: "heading4", label: "Heading 4", content: "H4" },
  { target: "heading5", label: "Heading 5", content: "H5" },
];

const BLOCK_ROW_OPTIONS: readonly TurnIntoOption[] = [
  {
    target: "ordered-list",
    label: "Numbered list",
    content: <OrderedListSvg size={15} strokeWidth={1.7} />,
  },
  {
    target: "bullet-list",
    label: "Bullet list",
    content: <BulletListSvg size={15} strokeWidth={1.7} />,
  },
  {
    target: "task-list",
    label: "Todo list",
    content: <TodoListSvg size={15} strokeWidth={1.7} />,
  },
  {
    target: "code",
    label: "Code block",
    content: <CodeBracesSvg size={15} strokeWidth={1.7} />,
  },
  {
    target: "blockquote",
    label: "Quote",
    content: <BlockquoteSvg size={15} strokeWidth={1.7} />,
  },
];

const VIEWPORT_MARGIN = 12;
const ANCHOR_GAP = 6;
const ESTIMATED_POPOVER_WIDTH = 236;
const ESTIMATED_POPOVER_HEIGHT = 296;

/**
 * Computes clamped viewport coordinates for the block popover, flipping upward near the bottom edge.
 */
export function computePopoverPosition(
  anchor: PopoverAnchorRect,
  popover: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
  margin = VIEWPORT_MARGIN,
  gap = ANCHOR_GAP,
): PopoverPosition {
  const belowTop = anchor.bottom + gap;
  const aboveTop = anchor.top - gap - popover.height;

  let top: number;
  let placement: "bottom" | "top";

  if (belowTop + popover.height <= viewport.height - margin) {
    top = belowTop;
    placement = "bottom";
  } else if (aboveTop >= margin) {
    top = aboveTop;
    placement = "top";
  } else {
    const spaceBelow = viewport.height - anchor.bottom;
    const spaceAbove = anchor.top;
    placement = spaceAbove > spaceBelow ? "top" : "bottom";
    top = Math.max(margin, Math.min(belowTop, viewport.height - popover.height - margin));
  }

  const maxLeft = Math.max(margin, viewport.width - popover.width - margin);
  const left = Math.max(margin, Math.min(anchor.left, maxLeft));

  return { top, left, placement };
}

export function BlockActionPopover({
  popoverRef,
  pillRef,
  scrollContainerRef,
  anchorRect,
  currentBlockType,
  canOutdent,
  onTurnInto,
  onAction,
  onClose,
}: BlockActionPopoverProps) {
  const [position, setPosition] = useState<PopoverPosition>(() =>
    computePopoverPosition(
      anchorRect,
      { width: ESTIMATED_POPOVER_WIDTH, height: ESTIMATED_POPOVER_HEIGHT },
      { width: window.innerWidth, height: window.innerHeight },
    ),
  );

  const reposition = useCallback(
    (rect: PopoverAnchorRect) => {
      const el = popoverRef.current;
      const measured = el?.getBoundingClientRect();
      const width = measured && measured.width > 0 ? measured.width : ESTIMATED_POPOVER_WIDTH;
      const height = measured && measured.height > 0 ? measured.height : ESTIMATED_POPOVER_HEIGHT;

      setPosition(
        computePopoverPosition(
          rect,
          { width, height },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      );
    },
    [popoverRef],
  );

  useLayoutEffect(() => {
    reposition(anchorRect);
  }, [anchorRect, reposition]);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target) || pillRef.current?.contains(target)) {
        return;
      }
      onClose();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose({ restoreFocus: true });
      }
    };

    const handleViewportChange = () => {
      const livePillRect = pillRef.current?.getBoundingClientRect();
      if (!livePillRect) {
        onClose();
        return;
      }
      if (livePillRect.bottom < 0 || livePillRect.top > window.innerHeight) {
        onClose();
        return;
      }
      reposition(livePillRect);
    };

    const scrollContainer = scrollContainerRef.current;
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleViewportChange);
    scrollContainer?.addEventListener("scroll", handleViewportChange, { passive: true });

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleViewportChange);
      scrollContainer?.removeEventListener("scroll", handleViewportChange);
    };
  }, [onClose, pillRef, popoverRef, reposition, scrollContainerRef]);

  const renderTurnIntoButton = (option: TurnIntoOption) => {
    const isActive = currentBlockType === option.target;
    return (
      <button
        key={option.target}
        type="button"
        role="menuitemradio"
        aria-checked={isActive}
        aria-label={option.label}
        title={option.label}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onTurnInto(option.target)}
        className={`flex h-8 items-center justify-center rounded-[7px] text-[13px]/none font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
          isActive
            ? "bg-surface-selected text-accent"
            : "text-text-primary hover:bg-surface-hover"
        }`}
      >
        {option.content}
      </button>
    );
  };

  return createPortal(
    <div
      ref={popoverRef}
      role="menu"
      aria-label="Block actions"
      data-placement={position.placement}
      style={{ top: position.top, left: position.left }}
      className="tooltip-enter fixed z-50 max-h-[calc(100vh-24px)] w-[236px] overflow-y-auto rounded-xl border border-border-control bg-surface-elevated p-1.5 shadow-lg"
    >
      <div role="group" aria-label="Turn into" className="flex flex-col gap-0.5">
        <div className="grid grid-cols-6 gap-0.5">
          {HEADING_ROW_OPTIONS.map(renderTurnIntoButton)}
        </div>
        <div className="grid grid-cols-6 gap-0.5">
          {BLOCK_ROW_OPTIONS.map(renderTurnIntoButton)}
        </div>
      </div>

      <div className="my-1.5 border-t border-border-subtle" />

      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          role="menuitem"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onAction("indent")}
          className="flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px]/4 text-text-body transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <IndentSvg size={15} strokeWidth={1.7} className="shrink-0 text-text-secondary" />
          <span className="grow">Indent</span>
        </button>

        <button
          type="button"
          role="menuitem"
          disabled={!canOutdent}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onAction("outdent")}
          className={
            canOutdent
              ? "flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px]/4 text-text-body transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              : "flex h-8 w-full cursor-not-allowed items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px]/4 text-text-muted opacity-50"
          }
        >
          <OutdentSvg size={15} strokeWidth={1.7} className="shrink-0 text-text-secondary" />
          <span className="grow">Outdent</span>
        </button>
      </div>

      <div className="my-1.5 border-t border-border-subtle" />

      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          role="menuitem"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onAction("cut")}
          className="flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px]/4 text-text-body transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <ScissorsSvg size={15} strokeWidth={1.7} className="shrink-0 text-text-secondary" />
          <span className="grow">Cut</span>
        </button>

        <button
          type="button"
          role="menuitem"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onAction("copy")}
          className="flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px]/4 text-text-body transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <CopySvg size={15} strokeWidth={1.7} className="shrink-0 text-text-secondary" />
          <span className="grow">Copy</span>
        </button>

        <button
          type="button"
          role="menuitem"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onAction("delete")}
          className="flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px]/4 text-text-body transition-colors duration-150 hover:bg-danger-bg hover:text-danger-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <TrashSvg size={15} strokeWidth={1.7} className="shrink-0" />
          <span className="grow">Delete</span>
        </button>
      </div>

      <div className="my-1.5 border-t border-border-subtle" />

      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          role="menuitem"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onAction("add-below")}
          className="flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px]/4 text-text-body transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <PlusSquareSvg size={15} strokeWidth={1.7} className="shrink-0 text-text-secondary" />
          <span className="grow">Add below</span>
        </button>
      </div>
    </div>,
    document.body,
  );
}
