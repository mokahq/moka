import { useCallback, useEffect, useState } from "react";
import { cn } from "./ui";

function load(key: string, fallback: number): number {
  try {
    const n = Number(localStorage.getItem(key));
    if (Number.isFinite(n) && n > 0) return n;
  } catch {
    // storage blocked
  }
  return fallback;
}

/**
 * A panel width the user drags, remembered per browser. `max` is worked out
 * from the window each time, so a width saved on a big screen still fits.
 */
export function usePanelWidth(key: string, fallback: number, min: number, max: () => number) {
  const [width, setWidth] = useState(() => load(key, fallback));
  const [, redraw] = useState(0);
  useEffect(() => {
    const onResize = () => redraw((n) => n + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const clamp = useCallback((w: number) => Math.round(Math.min(Math.max(min, max()), Math.max(min, w))), [min, max]);
  const save = useCallback(
    (w: number) => {
      try {
        localStorage.setItem(key, String(w));
      } catch {
        // storage blocked
      }
    },
    [key],
  );
  const reset = useCallback(() => {
    setWidth(fallback);
    try {
      localStorage.removeItem(key);
    } catch {
      // storage blocked
    }
  }, [key, fallback]);
  return { width: clamp(width), setWidth: (w: number) => setWidth(clamp(w)), save, reset, clamp };
}

/**
 * The edge you drag to resize a panel. `side`: which edge of the panel it sits on
 * ("right" for a left sidebar, "left" for a right-hand panel). Double-click resets.
 */
export function ResizeHandle({ side, width, onWidth, onDone, onReset, label }: { side: "left" | "right"; width: number; onWidth: (w: number) => void; onDone: (w: number) => void; onReset: () => void; label: string }) {
  const [dragging, setDragging] = useState(false);
  const start = (down: React.PointerEvent) => {
    down.preventDefault();
    const startX = down.clientX;
    let last = width;
    setDragging(true);
    const move = (e: PointerEvent) => {
      last = width + (side === "right" ? e.clientX - startX : startX - e.clientX);
      onWidth(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.removeProperty("cursor");
      document.body.style.removeProperty("user-select");
      setDragging(false);
      onDone(last);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const onKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 48 : 16;
    const grow = side === "right" ? "ArrowRight" : "ArrowLeft";
    const shrink = side === "right" ? "ArrowLeft" : "ArrowRight";
    if (e.key !== grow && e.key !== shrink) return;
    e.preventDefault();
    const next = width + (e.key === grow ? step : -step);
    onWidth(next);
    onDone(next);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={start}
      onDoubleClick={onReset}
      onKeyDown={onKey}
      className={cn("group absolute inset-y-0 z-20 w-2 cursor-col-resize outline-none", side === "right" ? "-right-1" : "-left-1")}
    >
      <span className={cn("absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors", dragging ? "bg-accent" : "bg-transparent group-hover:bg-accent/60 group-focus-visible:bg-accent")} />
    </div>
  );
}
