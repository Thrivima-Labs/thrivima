/**
 * The "Select other" label beside the pointer: what a click takes there
 * ("Sketch 3 – Line 2"), where a cycle is ("2 of 4") and how to step on.
 *
 * Hovering, it waits until the pointer rests (a tooltip's delay), so it never
 * chases the cursor across the model; after a click that started or stepped a
 * cycle it shows at once. It follows the pointer through its own listener,
 * without re-rendering the Component on every move.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface PickLabelContent {
  title: string;
  detail: string;
  /** Shown at once (a cycle step), not after the hover delay. */
  now?: boolean;
}

/** How long the pointer rests before the hover label shows, ms. */
export const PICK_LABEL_DELAY_MS = 450;
const OFFSET = 16;

export function PickLabel({ dom, content }: { dom: HTMLElement | null; content: PickLabelContent | null }) {
  const el = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [rested, setRested] = useState(false);

  const place = (clientX: number, clientY: number) => {
    const node = el.current;
    if (!dom || !node) return;
    const box = dom.getBoundingClientRect();
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    let x = clientX - box.left + OFFSET;
    let y = clientY - box.top + OFFSET;
    if (x + w > box.width - 4) x = clientX - box.left - OFFSET - w;
    if (y + h > box.height - 4) y = clientY - box.top - OFFSET - h;
    x = Math.max(4, Math.min(x, Math.max(4, box.width - w - 4)));
    y = Math.max(4, Math.min(y, Math.max(4, box.height - h - 4)));
    node.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  };

  useEffect(() => {
    if (!dom) return;
    let timer = 0;
    const move = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
      place(e.clientX, e.clientY);
      setRested(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setRested(true), PICK_LABEL_DELAY_MS);
    };
    const leave = () => {
      window.clearTimeout(timer);
      setRested(false);
    };
    dom.addEventListener("pointermove", move);
    dom.addEventListener("pointerleave", leave);
    dom.addEventListener("pointerdown", leave);
    return () => {
      window.clearTimeout(timer);
      dom.removeEventListener("pointermove", move);
      dom.removeEventListener("pointerleave", leave);
      dom.removeEventListener("pointerdown", leave);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dom]);
  const shown = !!content && (content.now || rested);
  // Re-clamp once visible so offsetWidth/offsetHeight reflect the real box instead of 0 while hidden.
  useLayoutEffect(() => {
    if (shown && pointer.current) place(pointer.current.x, pointer.current.y);
  });
  return (
    <div ref={el} className="ps-pick-label" hidden={!shown} role="status" aria-live="polite">
      {content && (
        <>
          <span className="ps-pick-label-title">{content.title}</span>
          <span className="ps-pick-label-detail">{content.detail}</span>
        </>
      )}
    </div>
  );
}
