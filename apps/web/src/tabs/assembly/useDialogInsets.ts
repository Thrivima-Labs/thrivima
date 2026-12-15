import { useLayoutEffect, useState, type RefObject } from "react";

export interface Insets { top: number; right: number; bottom: number; left: number }

/**
 * The part of the canvas a floating card covers, as Viewport `insets`: fit,
 * standard views and Zoom to selection then frame the model in the free part,
 * and the view controls step aside, so nothing the user is mating (its
 * triads and their labels) lands under the card. The canvas never resizes.
 */
export function useDialogInsets(box: RefObject<HTMLElement | null>, selector: string, open: boolean): Insets | undefined {
  const [insets, setInsets] = useState<Insets | undefined>(undefined);
  useLayoutEffect(() => {
    const host = box.current;
    const card = open ? host?.querySelector<HTMLElement>(selector) : null;
    if (!host || !card) {
      setInsets(undefined);
      return;
    }
    const measure = () => {
      const next = coveredSide(host.getBoundingClientRect(), card.getBoundingClientRect());
      setInsets((prev) => (prev && sameInsets(prev, next) ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    ro.observe(card);
    // The card can be dragged: a move changes its place without resizing it.
    const mo = new MutationObserver(measure);
    mo.observe(card, { attributes: true, attributeFilter: ["style"] });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [box, selector, open]);
  return insets;
}

/** The side of `host` that `card` sits on, as an inset that clears the card with a 12 px gap. */
export function coveredSide(host: { left: number; right: number; width: number }, card: { left: number; right: number; width: number }): Insets {
  const onLeft = card.left + card.width / 2 < host.left + host.width / 2;
  return onLeft
    ? { top: 0, right: 0, bottom: 0, left: Math.max(0, Math.round(card.right - host.left + 12)) }
    : { top: 0, right: Math.max(0, Math.round(host.right - card.left + 12)), bottom: 0, left: 0 };
}

const sameInsets = (a: Insets, b: Insets) => a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;
