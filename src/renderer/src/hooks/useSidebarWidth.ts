import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

export const DEFAULT_SIDEBAR_WIDTH = 248;
export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 480;

const MIN_MAIN_WIDTH = 320;
const KEYBOARD_STEP = 16;
const KEYBOARD_SHIFT_STEP = 48;
const SIDEBAR_WIDTH_STORAGE_KEY = "saphren:sidebar-width";

function getMaxSidebarWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return MAX_SIDEBAR_WIDTH;
  }
  return Math.max(
    MIN_SIDEBAR_WIDTH,
    Math.min(MAX_SIDEBAR_WIDTH, viewportWidth - MIN_MAIN_WIDTH),
  );
}

function clampSidebarWidth(width: number, maxWidth = MAX_SIDEBAR_WIDTH): number {
  if (!Number.isFinite(width)) {
    return DEFAULT_SIDEBAR_WIDTH;
  }
  return Math.min(Math.max(Math.round(width), MIN_SIDEBAR_WIDTH), maxWidth);
}

function loadInitialSidebarWidth(): number {
  try {
    const stored = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (stored !== null) {
      const parsed = Number(stored);
      if (Number.isFinite(parsed)) {
        return clampSidebarWidth(parsed);
      }
    }
  } catch {
    // Ignore storage access errors and fall back to the default width.
  }
  return DEFAULT_SIDEBAR_WIDTH;
}

function persistSidebarWidth(width: number): void {
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width));
  } catch {
    // Ignore storage write errors.
  }
}

export interface SidebarResizeState {
  readonly width: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly isResizing: boolean;
  readonly isHandleHovered: boolean;
  readonly onResizePointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onResizeDoubleClick: () => void;
  readonly onResizeKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly onHandleHoverChange: (hovered: boolean) => void;
}

export function useSidebarWidth(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
): SidebarResizeState {
  const [preferredWidth, setPreferredWidth] = useState<number>(loadInitialSidebarWidth);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window === "undefined" ? 1200 : window.innerWidth,
  );
  const [isResizing, setIsResizing] = useState(false);
  const [isHandleHovered, setIsHandleHovered] = useState(false);

  const maxWidth = getMaxSidebarWidth(viewportWidth);
  const width = clampSidebarWidth(preferredWidth, maxWidth);

  const widthRef = useRef(width);
  widthRef.current = width;

  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const handleWindowResize = () => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener("resize", handleWindowResize);
    return () => {
      window.removeEventListener("resize", handleWindowResize);
    };
  }, []);

  useEffect(() => {
    if (!active) {
      dragCleanupRef.current?.();
      setIsHandleHovered(false);
    }
  }, [active]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const commitWidth = useCallback(
    (nextPreferred: number) => {
      const clampedPreferred = clampSidebarWidth(nextPreferred);
      const effectiveWidth = clampSidebarWidth(
        clampedPreferred,
        getMaxSidebarWidth(window.innerWidth),
      );
      containerRef.current?.style.setProperty("--sidebar-width", `${effectiveWidth}px`);
      setPreferredWidth(clampedPreferred);
      persistSidebarWidth(clampedPreferred);
    },
    [containerRef],
  );

  const onResizeDoubleClick = useCallback(() => {
    commitWidth(DEFAULT_SIDEBAR_WIDTH);
  }, [commitWidth]);

  const onResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();

      dragCleanupRef.current?.();

      const target = event.currentTarget;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startWidth = widthRef.current;
      let currentWidth = startWidth;
      let didMove = false;

      try {
        target.setPointerCapture(pointerId);
      } catch {
        // Ignore if pointer capture is unavailable.
      }

      document.documentElement.classList.add("is-resizing-sidebar");
      setIsResizing(true);

      // Update the CSS custom property directly during drag so pointer movement
      // avoids full React tree re-renders on every frame.
      const handlePointerMove = (moveEvent: PointerEvent) => {
        const currentMax = getMaxSidebarWidth(window.innerWidth);
        const nextWidth = clampSidebarWidth(
          startWidth + (moveEvent.clientX - startX),
          currentMax,
        );
        if (nextWidth !== currentWidth) {
          currentWidth = nextWidth;
          didMove = true;
          containerRef.current?.style.setProperty("--sidebar-width", `${nextWidth}px`);
        }
      };

      const finishDrag = (commit: boolean) => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerUp);
        window.removeEventListener("blur", handlePointerUp);
        window.removeEventListener("keydown", handleEscapeKey);
        document.documentElement.classList.remove("is-resizing-sidebar");

        try {
          if (target.hasPointerCapture(pointerId)) {
            target.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore pointer capture release errors.
        }

        dragCleanupRef.current = null;
        setIsResizing(false);

        if (!target.matches(":hover")) {
          setIsHandleHovered(false);
        }

        if (!commit) {
          containerRef.current?.style.setProperty("--sidebar-width", `${startWidth}px`);
          return;
        }

        if (didMove) {
          setPreferredWidth(currentWidth);
          persistSidebarWidth(currentWidth);
        }
      };

      const handlePointerUp = () => {
        finishDrag(true);
      };

      const handleEscapeKey = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === "Escape") {
          keyEvent.preventDefault();
          finishDrag(false);
        }
      };

      dragCleanupRef.current = () => finishDrag(false);
      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerUp);
      window.addEventListener("blur", handlePointerUp);
      window.addEventListener("keydown", handleEscapeKey);
    },
    [containerRef],
  );

  const onResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      const currentMax = getMaxSidebarWidth(window.innerWidth);
      const step = event.shiftKey ? KEYBOARD_SHIFT_STEP : KEYBOARD_STEP;

      if (event.key === "ArrowLeft") {
        event.preventDefault();
        commitWidth(clampSidebarWidth(widthRef.current - step, currentMax));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        commitWidth(clampSidebarWidth(widthRef.current + step, currentMax));
      } else if (event.key === "Home") {
        event.preventDefault();
        commitWidth(MIN_SIDEBAR_WIDTH);
      } else if (event.key === "End") {
        event.preventDefault();
        commitWidth(currentMax);
      } else if (event.key === "Enter") {
        event.preventDefault();
        commitWidth(DEFAULT_SIDEBAR_WIDTH);
      }
    },
    [commitWidth],
  );

  const onHandleHoverChange = useCallback((hovered: boolean) => {
    setIsHandleHovered(hovered);
  }, []);

  return {
    width,
    minWidth: MIN_SIDEBAR_WIDTH,
    maxWidth,
    isResizing,
    isHandleHovered,
    onResizePointerDown,
    onResizeDoubleClick,
    onResizeKeyDown,
    onHandleHoverChange,
  };
}
