import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { InsertBlockId, InsertBlockOption } from "../editor/block-insert";
import {
  computePopoverPosition,
  type PopoverAnchorRect,
  type PopoverPosition,
} from "./BlockActionPopover";
import {
  BlockquoteSvg,
  BulletListSvg,
  CodeBracesSvg,
  HorizontalRuleSvg,
  OrderedListSvg,
  TodoListSvg,
} from "./Icons";

interface BlockInsertPopoverProps {
  readonly popoverRef: RefObject<HTMLDivElement | null>;
  readonly triggerRef: RefObject<HTMLElement | null>;
  readonly scrollContainerRef: RefObject<HTMLDivElement | null>;
  readonly anchorRect: PopoverAnchorRect;
  readonly getLiveAnchorRect?: () => PopoverAnchorRect | null;
  readonly options: readonly InsertBlockOption[];
  readonly onSelect: (target: InsertBlockId) => void;
  readonly onClose: (options?: { readonly restoreFocus?: boolean }) => void;
}

const SHORTCUT_HINT_BY_ID: Record<InsertBlockId, string> = {
  paragraph: "",
  heading1: "#",
  heading2: "##",
  heading3: "###",
  heading4: "####",
  heading5: "#####",
  "bullet-list": "-",
  "ordered-list": "1.",
  "task-list": "[]",
  code: "```",
  blockquote: ">",
  "horizontal-rule": "---",
};

const TEXT_GLYPH_BY_ID: Partial<Record<InsertBlockId, string>> = {
  paragraph: "T",
  heading1: "H1",
  heading2: "H2",
  heading3: "H3",
  heading4: "H4",
  heading5: "H5",
};

const ESTIMATED_WIDTH = 228;
const ESTIMATED_HEIGHT = 312;

function renderInsertGlyph(id: InsertBlockId) {
  const text = TEXT_GLYPH_BY_ID[id];
  if (text) {
    return (
      <span className="text-[11.5px]/none font-medium tracking-[-0.02em] select-none">{text}</span>
    );
  }

  switch (id) {
    case "bullet-list":
      return <BulletListSvg size={14} strokeWidth={1.7} />;
    case "ordered-list":
      return <OrderedListSvg size={14} strokeWidth={1.7} />;
    case "task-list":
      return <TodoListSvg size={14} strokeWidth={1.7} />;
    case "code":
      return <CodeBracesSvg size={14} strokeWidth={1.7} />;
    case "blockquote":
      return <BlockquoteSvg size={14} strokeWidth={1.7} />;
    case "horizontal-rule":
      return <HorizontalRuleSvg size={14} strokeWidth={1.85} />;
    default:
      return null;
  }
}

export function BlockInsertPopover({
  popoverRef,
  triggerRef,
  scrollContainerRef,
  anchorRect,
  getLiveAnchorRect,
  options,
  onSelect,
  onClose,
}: BlockInsertPopoverProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [position, setPosition] = useState<PopoverPosition>(() =>
    computePopoverPosition(
      anchorRect,
      { width: ESTIMATED_WIDTH, height: ESTIMATED_HEIGHT },
      { width: window.innerWidth, height: window.innerHeight },
    ),
  );

  // Clamp selection index whenever filtered options shrink or change.
  const activeIndex = options.length > 0 ? Math.min(selectedIndex, options.length - 1) : 0;

  useEffect(() => {
    setSelectedIndex(0);
  }, [options.length]);

  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const reposition = useCallback(
    (rect: PopoverAnchorRect) => {
      const measured = popoverRef.current?.getBoundingClientRect();
      const width = measured && measured.width > 0 ? measured.width : ESTIMATED_WIDTH;
      const height = measured && measured.height > 0 ? measured.height : ESTIMATED_HEIGHT;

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
  }, [anchorRect, options.length, reposition]);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      onClose();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose({ restoreFocus: true });
        return;
      }

      if (options.length === 0) {
        return;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        setSelectedIndex((prev) => (prev + 1) % options.length);
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        setSelectedIndex((prev) => (prev - 1 + options.length) % options.length);
        return;
      }

      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        const chosen = options[activeIndex];
        if (chosen) {
          onSelect(chosen.id);
        }
      }
    };

    const handleViewportChange = () => {
      const liveRect = getLiveAnchorRect?.() ?? triggerRef.current?.getBoundingClientRect() ?? null;
      if (!liveRect) {
        onClose();
        return;
      }
      if (liveRect.bottom < 0 || liveRect.top > window.innerHeight) {
        onClose();
        return;
      }
      reposition(liveRect);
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
  }, [
    activeIndex,
    getLiveAnchorRect,
    onClose,
    onSelect,
    options,
    popoverRef,
    reposition,
    scrollContainerRef,
    triggerRef,
  ]);

  if (options.length === 0) {
    return null;
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="menu"
      aria-label="Insert block"
      data-placement={position.placement}
      style={{ top: position.top, left: position.left }}
      className="tooltip-enter fixed z-50 max-h-[min(320px,calc(100vh-24px))] w-[228px] overflow-y-auto rounded-xl border border-border-control bg-surface-elevated p-1.5 shadow-lg"
    >
      <div className="flex flex-col gap-0.5">
        {options.map((option, index) => {
          const isSelected = index === activeIndex;
          const hint = SHORTCUT_HINT_BY_ID[option.id];

          return (
            <button
              key={option.id}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              type="button"
              role="menuitem"
              onMouseEnter={() => setSelectedIndex(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSelect(option.id)}
              className={`flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-left text-[13px]/4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                isSelected
                  ? "bg-surface-hover text-text-primary"
                  : "text-text-body hover:bg-surface-hover hover:text-text-primary"
              }`}
            >
              <span className="flex w-5 shrink-0 items-center justify-center text-text-secondary">
                {renderInsertGlyph(option.id)}
              </span>
              <span className="min-w-0 grow truncate">{option.label}</span>
              {hint && (
                <span className="shrink-0 font-mono text-[11px] text-text-muted">{hint}</span>
              )}
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
