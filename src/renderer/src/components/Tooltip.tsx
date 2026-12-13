import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";

const OPEN_DELAY_MS = 350;
const OFFSET_PX = 6;
const VIEWPORT_PADDING_PX = 8;

type TooltipSide = "top" | "bottom" | "left" | "right";

interface TooltipTriggerProps {
  onMouseEnter?: (event: MouseEvent<HTMLElement>) => void;
  onMouseLeave?: (event: MouseEvent<HTMLElement>) => void;
  onFocus?: (event: FocusEvent<HTMLElement>) => void;
  onBlur?: (event: FocusEvent<HTMLElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
  "aria-describedby"?: string;
}

interface TooltipProps {
  readonly label: string;
  readonly shortcut?: string;
  readonly side?: TooltipSide;
  readonly disabled?: boolean;
  readonly children: ReactElement<TooltipTriggerProps>;
}

interface TooltipCoords {
  readonly top: number;
  readonly left: number;
}

function computeTooltipPosition(
  anchor: DOMRect,
  tip: DOMRect,
  preferredSide: TooltipSide,
): TooltipCoords {
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const trySide = (side: TooltipSide): { top: number; left: number; fits: boolean } => {
    switch (side) {
      case "top": {
        const top = anchor.top - tip.height - OFFSET_PX;
        const left = anchor.left + (anchor.width - tip.width) / 2;
        return { top, left, fits: top >= VIEWPORT_PADDING_PX };
      }
      case "bottom": {
        const top = anchor.bottom + OFFSET_PX;
        const left = anchor.left + (anchor.width - tip.width) / 2;
        return { top, left, fits: top + tip.height <= vh - VIEWPORT_PADDING_PX };
      }
      case "left": {
        const top = anchor.top + (anchor.height - tip.height) / 2;
        const left = anchor.left - tip.width - OFFSET_PX;
        return { top, left, fits: left >= VIEWPORT_PADDING_PX };
      }
      case "right": {
        const top = anchor.top + (anchor.height - tip.height) / 2;
        const left = anchor.right + OFFSET_PX;
        return { top, left, fits: left + tip.width <= vw - VIEWPORT_PADDING_PX };
      }
    }
  };

  const opposite: Record<TooltipSide, TooltipSide> = {
    top: "bottom",
    bottom: "top",
    left: "right",
    right: "left",
  };

  const primary = trySide(preferredSide);
  const chosen = primary.fits ? primary : trySide(opposite[preferredSide]);
  const fallback = chosen.fits ? chosen : primary;

  const maxLeft = Math.max(VIEWPORT_PADDING_PX, vw - tip.width - VIEWPORT_PADDING_PX);
  const maxTop = Math.max(VIEWPORT_PADDING_PX, vh - tip.height - VIEWPORT_PADDING_PX);

  return {
    top: Math.min(Math.max(fallback.top, VIEWPORT_PADDING_PX), maxTop),
    left: Math.min(Math.max(fallback.left, VIEWPORT_PADDING_PX), maxLeft),
  };
}

export function Tooltip({
  label,
  shortcut,
  side = "bottom",
  disabled = false,
  children,
}: TooltipProps) {
  const tooltipId = useId();
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<TooltipCoords | null>(null);
  const anchorElRef = useRef<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<number | null>(null);

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);

  const close = useCallback(() => {
    clearOpenTimer();
    setOpen(false);
    setCoords(null);
  }, [clearOpenTimer]);

  useEffect(() => {
    if (disabled || !label) {
      close();
    }
  }, [disabled, label, close]);

  useEffect(() => {
    return () => {
      clearOpenTimer();
    };
  }, [clearOpenTimer]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open, close]);

  useLayoutEffect(() => {
    if (!open || !anchorElRef.current || !tooltipRef.current) {
      return;
    }
    const anchorRect = anchorElRef.current.getBoundingClientRect();
    const tipRect = tooltipRef.current.getBoundingClientRect();
    setCoords(computeTooltipPosition(anchorRect, tipRect, side));
  }, [open, label, shortcut, side]);

  const handleMouseEnter = (event: MouseEvent<HTMLElement>) => {
    children.props.onMouseEnter?.(event);
    if (disabled || !label) {
      return;
    }
    anchorElRef.current = event.currentTarget;
    clearOpenTimer();
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setOpen(true);
    }, OPEN_DELAY_MS);
  };

  const handleMouseLeave = (event: MouseEvent<HTMLElement>) => {
    children.props.onMouseLeave?.(event);
    close();
  };

  const handleFocus = (event: FocusEvent<HTMLElement>) => {
    children.props.onFocus?.(event);
    if (disabled || !label) {
      return;
    }
    // Avoid showing a tooltip on programmatic or mouse-click focus.
    if (!event.currentTarget.matches(":focus-visible")) {
      return;
    }
    anchorElRef.current = event.currentTarget;
    clearOpenTimer();
    setOpen(true);
  };

  const handleBlur = (event: FocusEvent<HTMLElement>) => {
    children.props.onBlur?.(event);
    close();
  };

  const handlePointerDown = (event: PointerEvent<HTMLElement>) => {
    children.props.onPointerDown?.(event);
    close();
  };

  const existingDescribedBy = children.props["aria-describedby"];
  const describedBy = open
    ? existingDescribedBy
      ? `${existingDescribedBy} ${tooltipId}`
      : tooltipId
    : existingDescribedBy;

  const trigger = cloneElement(children, {
    onMouseEnter: handleMouseEnter,
    onMouseLeave: handleMouseLeave,
    onFocus: handleFocus,
    onBlur: handleBlur,
    onPointerDown: handlePointerDown,
    "aria-describedby": describedBy,
  });

  return (
    <>
      {trigger}
      {open &&
        !disabled &&
        label &&
        createPortal(
          <div
            ref={tooltipRef}
            id={tooltipId}
            role="tooltip"
            style={
              coords
                ? { top: `${coords.top}px`, left: `${coords.left}px` }
                : { top: 0, left: 0, visibility: "hidden" }
            }
            className="tooltip-enter pointer-events-none fixed z-[60] flex max-w-64 items-center gap-1.5 rounded-[6px] border border-border-control bg-surface-elevated px-2 py-1 text-[11.5px]/[15px] font-medium whitespace-nowrap text-text-primary shadow-md select-none"
          >
            <span className="truncate">{label}</span>
            {shortcut && (
              <kbd className="shrink-0 rounded-[4px] border border-border-subtle bg-surface-sidebar px-1 py-px font-mono text-[10.5px]/[13px] font-normal text-text-secondary">
                {shortcut}
              </kbd>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
