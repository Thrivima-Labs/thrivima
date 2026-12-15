/**
 * Numbered comment pins over the model (plan 4.10 task 5, CO-6): one per open
 * thread anchored to a point in the open tab, drawn in the active viewport's
 * overlay (C1 `project`, `onCameraChange`; C11 `getActiveViewport`). A pin is
 * a button: it opens its thread in the Comments panel. Positions follow the
 * camera by writing transforms, so orbiting re-renders no React.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getActiveViewport } from "../viewport/active";
import type { OverlayContext, Vec3 } from "../viewport/types";
import { cx } from "./cx";

export interface Pin {
  id: string;
  n: number;
  point: Vec3;
  /** The thread in a few words, for the pin's name. */
  text: string;
}

/** The overlay of the viewport showing `tabId` on `branch`, tracked across remounts and active viewport switches. */
function useOverlay(tabId: string | undefined, branch?: string): OverlayContext | null {
  const [ctx, setCtx] = useState<OverlayContext | null>(null);
  useEffect(() => {
    let alive = true;
    let frames = 0;
    let raf = 0;
    const sync = () => {
      if (!alive) return false;
      const o = getActiveViewport()?.overlay() ?? null;
      const valid = o && o.dom.isConnected ? o : null;
      setCtx((cur) => {
        if (cur && !cur.dom.isConnected) return valid;
        return cur === valid ? cur : valid;
      });
      return !!valid;
    };
    setCtx((cur) => (cur && !cur.dom.isConnected ? null : cur));
    const step = () => {
      if (!sync() && frames++ < 120) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    const poll = setInterval(sync, 250);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      clearInterval(poll);
    };
  }, [tabId, branch]);
  return ctx;
}

export function CommentPins({ pins, tabId, branch, active, onOpen }: { pins: Pin[]; tabId: string | undefined; branch?: string; active: string | null; onOpen: (id: string) => void }) {
  const ctx = useOverlay(tabId, branch);
  const host = useMemo(() => {
    if (!ctx?.dom.parentElement) return null;
    const el = document.createElement("div");
    el.className = "co-pins";
    return el;
  }, [ctx]);
  useEffect(() => {
    if (!host || !ctx?.dom.parentElement) return;
    ctx.dom.parentElement.appendChild(host);
    return () => host.remove();
  }, [host, ctx]);

  const refs = useRef(new Map<string, HTMLButtonElement>());
  const key = pins.map((p) => `${p.id}:${p.point.join(",")}`).join("|");
  useEffect(() => {
    if (!ctx) return;
    const place = () => {
      for (const p of pins) {
        const el = refs.current.get(p.id);
        if (!el) continue;
        const at = ctx.project(p.point);
        el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
        el.hidden = !at.visible;
      }
    };
    place();
    return ctx.onCameraChange(place);
    // `key` stands for the pins' ids and points.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, key]);

  if (!host || !pins.length) return null;
  return createPortal(
    pins.map((p) => (
      <button
        key={p.id}
        type="button"
        className={cx("co-pin", active === p.id && "is-active")}
        ref={(el) => {
          if (el) refs.current.set(p.id, el);
          else refs.current.delete(p.id);
        }}
        aria-label={`Comment ${p.n}: ${p.text}`}
        title={p.text}
        onClick={() => onOpen(p.id)}
      >
        <span className="co-pin-n">{p.n}</span>
      </button>
    )),
    host,
  );
}
