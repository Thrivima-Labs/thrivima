/**
 * A coach mark (plan M3 task 9, PS-24): a ring round the real control a
 * lesson step needs, and a callout beside it with what to do. It follows the
 * control as the layout moves and never takes a click, so the control under
 * it, and everything near it, works as usual.
 */
import { phrase } from "../i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type Box, type CoachTarget, placeCallout } from "./coach";

const RING_PAD = 4;
const SLOW_READ_MS = 250;

export interface CoachMarkProps {
  target: HTMLElement;
  index: number;
  total: number;
  title: string;
  hint: string;
  side?: CoachTarget["side"];
}

const sameBox = (a: Box | null, b: Box) => !!a && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

export function CoachMark({ target, index, total, title, hint, side }: CoachMarkProps) {
  const [box, setBox] = useState<Box | null>(null);
  const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
  const callout = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 280, h: 80 });

  // The control moves when the layout does (a dock opens, the window resizes, a list scrolls), not
  // every frame: its box is read then, and on a slow timer for anything else, never in a busy frame.
  useLayoutEffect(() => {
    let last: Box | null = null;
    let raf = 0;
    const read = () => {
      raf = 0;
      if (!target.isConnected) return;
      const r = target.getBoundingClientRect();
      const b = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
      if (!sameBox(last, b)) {
        last = b;
        setBox(b);
      }
    };
    const soon = () => {
      if (!raf) raf = requestAnimationFrame(read);
    };
    read();
    const ro = new ResizeObserver(soon);
    ro.observe(target);
    ro.observe(document.body);
    const onResize = () => {
      setView({ w: window.innerWidth, h: window.innerHeight });
      soon();
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", soon, true);
    const t = window.setInterval(soon, SLOW_READ_MS);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", soon, true);
      window.clearInterval(t);
    };
  }, [target]);

  useLayoutEffect(() => {
    const el = callout.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (w !== size.w || h !== size.h) setSize({ w, h });
  });

  if (!box) return null;
  const ring = { x: box.x - RING_PAD, y: box.y - RING_PAD, w: box.w + RING_PAD * 2, h: box.h + RING_PAD * 2 };
  const at = placeCallout(ring, size, view, side);
  return createPortal(
    <div className="sh-coach">
      <div className="sh-coach-ring" style={{ transform: `translate(${ring.x}px, ${ring.y}px)`, width: ring.w, height: ring.h }} />
      <div ref={callout} className="sh-coach-callout" data-side={at.side} role="note" aria-label={`Step ${index + 1} of ${total}: ${title}`} style={{ transform: `translate(${at.x}px, ${at.y}px)` }}>
        <span className="sh-coach-step">
          {phrase("Step")} {index + 1} of {total}
        </span>
        <strong className="sh-coach-title">{phrase(title)}</strong>
        <span className="sh-coach-hint">{phrase(hint)}</span>
      </div>
    </div>,
    document.body,
  );
}
