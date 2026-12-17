import type { RefObject } from "react";
import type { BlockType, DetectedBlock, HeadingFoldInfo } from "../editor/block-detect";
import {
  BlockquoteSvg,
  BulletListSvg,
  ChevronDownSvg,
  CodeBracesSvg,
  HorizontalRuleSvg,
  OrderedListSvg,
  TodoListSvg,
} from "./Icons";

interface BlockHoverPillProps {
  readonly pillRef: RefObject<HTMLDivElement | null>;
  readonly block: DetectedBlock;
  readonly top: number;
  readonly isPopoverOpen: boolean;
  readonly foldInfo: HeadingFoldInfo;
  readonly onTogglePopover: (anchorRect: DOMRect) => void;
  readonly onToggleFold: () => void;
}

const TEXT_BADGE_BY_TYPE: Partial<Record<BlockType, string>> = {
  paragraph: "T",
  heading1: "H1",
  heading2: "H2",
  heading3: "H3",
  heading4: "H4",
  heading5: "H5",
  heading6: "H6",
};

const BLOCK_LABEL_BY_TYPE: Record<BlockType, string> = {
  paragraph: "Text block actions",
  heading1: "Heading 1 actions",
  heading2: "Heading 2 actions",
  heading3: "Heading 3 actions",
  heading4: "Heading 4 actions",
  heading5: "Heading 5 actions",
  heading6: "Heading 6 actions",
  "bullet-list": "Bullet list actions",
  "ordered-list": "Numbered list actions",
  "task-list": "Todo list actions",
  code: "Code block actions",
  blockquote: "Quote block actions",
  "horizontal-rule": "Divider actions",
};

function renderBlockBadge(type: BlockType) {
  const textBadge = TEXT_BADGE_BY_TYPE[type];
  if (textBadge) {
    return (
      <span className="text-[11px]/none font-medium tracking-[-0.02em] select-none">
        {textBadge}
      </span>
    );
  }

  switch (type) {
    case "bullet-list":
      return <BulletListSvg size={13} strokeWidth={1.75} />;
    case "ordered-list":
      return <OrderedListSvg size={13} strokeWidth={1.75} />;
    case "task-list":
      return <TodoListSvg size={13} strokeWidth={1.75} />;
    case "code":
      return <CodeBracesSvg size={13} strokeWidth={1.75} />;
    case "blockquote":
      return <BlockquoteSvg size={13} strokeWidth={1.75} />;
    case "horizontal-rule":
      return <HorizontalRuleSvg size={13} strokeWidth={1.85} />;
    default:
      return (
        <span className="text-[11px]/none font-medium tracking-[-0.02em] select-none">T</span>
      );
  }
}

export function BlockHoverPill({
  pillRef,
  block,
  top,
  isPopoverOpen,
  foldInfo,
  onTogglePopover,
  onToggleFold,
}: BlockHoverPillProps) {
  const showFoldControl = block.headingLevel !== null && (foldInfo.canFold || foldInfo.isFolded);
  const badgeLabel = BLOCK_LABEL_BY_TYPE[block.type];

  return (
    <div
      ref={pillRef}
      style={{ top }}
      data-testid="block-hover-pill"
      className={`absolute right-[calc(100%+4px)] sm:right-[calc(100%+8px)] z-20 inline-flex h-6 items-center rounded-[7px] border bg-surface-elevated shadow-xs transition-[border-color,background-color] duration-150 ${
        isPopoverOpen
          ? "border-accent/50"
          : "border-border-control hover:border-border-control-hover"
      }`}
    >
      <button
        type="button"
        aria-label={badgeLabel}
        aria-haspopup="menu"
        aria-expanded={isPopoverOpen}
        title={badgeLabel}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={(event) => {
          event.stopPropagation();
          const rect =
            pillRef.current?.getBoundingClientRect() ?? event.currentTarget.getBoundingClientRect();
          onTogglePopover(rect);
        }}
        className={`inline-flex h-full min-w-6 items-center justify-center text-accent transition-colors duration-150 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
          showFoldControl ? "rounded-l-[6px] rounded-r-none pl-2 pr-1.5" : "rounded-[6px] px-1.5"
        }`}
      >
        {renderBlockBadge(block.type)}
      </button>

      {showFoldControl && (
        <>
          <span aria-hidden="true" className="h-3 w-px shrink-0 bg-border-subtle" />
          <button
            type="button"
            aria-label={foldInfo.isFolded ? "Expand section" : "Collapse section"}
            aria-expanded={!foldInfo.isFolded}
            title={foldInfo.isFolded ? "Expand section" : "Collapse section"}
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={(event) => {
              event.stopPropagation();
              onToggleFold();
            }}
            className="inline-flex h-full items-center justify-center rounded-r-[6px] pl-1 pr-1.5 text-text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            <ChevronDownSvg
              size={11}
              strokeWidth={2}
              className={`transition-transform duration-150 ${
                foldInfo.isFolded ? "-rotate-90" : "rotate-0"
              }`}
            />
          </button>
        </>
      )}
    </div>
  );
}
