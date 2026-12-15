/**
 * Where the toolbar and status go when the Component has not passed its
 * slots yet (C3 `toolbarHost` / `statusHost`): docked over the studio's own
 * toolbar row and status bar, which a sketch session takes over anyway (plan
 * W3), rather than floating over the canvas. The studio's elements are only
 * measured, never changed. Integration week deletes this once the hosts are
 * passed everywhere.
 */
import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The viewport rectangle of `selector` in the Component around `anchor`, kept current. */
export function useDockedRect(anchor: HTMLElement | null, selector: string, enabled: boolean): Rect | null {
  const [rect, setRect] = useState<Rect | null>(null);
  useLayoutEffect(() => {
    if (!enabled || !anchor) {
      setRect(null);
      return;
    }
    const target = anchor.closest(".studio")?.querySelector<HTMLElement>(selector) ?? null;
    if (!target) {
      setRect(null);
      return;
    }
    const read = () => {
      const r = target.getBoundingClientRect();
      setRect((old) =>
        old && Math.abs(old.left - r.left) < 0.5 && Math.abs(old.top - r.top) < 0.5 && Math.abs(old.width - r.width) < 0.5 && Math.abs(old.height - r.height) < 0.5
          ? old
          : { left: r.left, top: r.top, width: r.width, height: r.height },
      );
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(target);
    ro.observe(document.documentElement);
    window.addEventListener("resize", read);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", read);
    };
  }, [anchor, selector, enabled]);
  return rect;
}

/**
 * Renders `children` into `host` when the Component passed one, else docked
 * over the Component element `selector`, else in place (`fallback`).
 */
export function Slot({ host, docked, className, children, fallback }: { host?: HTMLElement | null; docked: Rect | null; className: string; children: ReactNode; fallback: ReactNode }) {
  if (host) return createPortal(children, host);
  if (docked) {
    return createPortal(
      <div className={`sk-docked ${className}`} style={{ left: docked.left, top: docked.top, width: docked.width, height: docked.height }}>
        {children}
      </div>,
      document.body,
    );
  }
  return <>{fallback}</>;
}
