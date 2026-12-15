/**
 * Where a point-anchored island goes (UX-E): beside a point given in viewport
 * coordinates, flipped to the other side when it would leave its boundary,
 * then clamped inside it. Pure, so vitest covers it; AnchoredIsland and
 * `positionIsland` apply it to elements.
 */

export interface IslandPoint {
  x: number;
  y: number;
}

export interface IslandRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * "below" and "above" centre the island on the point (dimension labels);
 * "right" and "left" centre it vertically; "center" covers the point; a
 * direction such as [1, -1] puts it in that quadrant off the point (away from
 * a fillet arc, beside the cursor).
 */
export type IslandPlacement = "below" | "above" | "right" | "left" | "center" | readonly [number, number];

export interface PlaceIslandInput {
  anchor: IslandPoint;
  size: { width: number; height: number };
  boundary: IslandRect;
  placement?: IslandPlacement;
  /** Distance from the point, CSS px. Default 12. */
  gap?: number;
  /** Space kept clear inside the boundary, CSS px. Default 8. */
  padding?: number;
  /**
   * Boxes the island must not cover, such as the ViewCube and the Views chip
   * over the canvas: islands sit above the viewport's chrome, so without this
   * a value editor near a corner would hide the cube. Kept `padding` clear.
   */
  avoid?: readonly IslandRect[];
}

export interface IslandPosition {
  left: number;
  top: number;
  /** The side it ended up on after flipping. */
  side: "below" | "above" | "right" | "left" | "center" | "offset";
  flipped: boolean;
  /** Whether the anchor itself lies inside the boundary. */
  anchorInside: boolean;
}

export const ISLAND_GAP = 12;
export const ISLAND_PADDING = 8;

export function placeIsland({ anchor, size, boundary, placement = "below", gap = ISLAND_GAP, padding = ISLAND_PADDING, avoid }: PlaceIslandInput): IslandPosition {
  const { x, y } = anchor;
  const w = size.width;
  const h = size.height;
  const minL = boundary.left + padding;
  const maxR = boundary.right - padding;
  const minT = boundary.top + padding;
  const maxB = boundary.bottom - padding;
  const fitsBelow = y + gap + h <= maxB;
  const fitsAbove = y - gap - h >= minT;
  const fitsRight = x + gap + w <= maxR;
  const fitsLeft = x - gap - w >= minL;

  let left: number;
  let top: number;
  let side: IslandPosition["side"];
  let flipped = false;
  if (placement === "below" || placement === "above") {
    left = x - w / 2;
    const wantBelow = placement === "below";
    // Flip only when the other side has room; otherwise clamping does the rest.
    const below = wantBelow ? fitsBelow || !fitsAbove : !(fitsAbove || !fitsBelow);
    flipped = below !== wantBelow;
    top = below ? y + gap : y - gap - h;
    side = below ? "below" : "above";
  } else if (placement === "right" || placement === "left") {
    top = y - h / 2;
    const wantRight = placement === "right";
    const right = wantRight ? fitsRight || !fitsLeft : !(fitsLeft || !fitsRight);
    flipped = right !== wantRight;
    left = right ? x + gap : x - gap - w;
    side = right ? "right" : "left";
  } else if (placement === "center") {
    left = x - w / 2;
    top = y - h / 2;
    side = "center";
  } else {
    const [dx, dy] = placement;
    const wantRight = dx >= 0;
    const wantBelow = dy >= 0;
    const right = wantRight ? fitsRight || !fitsLeft : !(fitsLeft || !fitsRight);
    const below = wantBelow ? fitsBelow || !fitsAbove : !(fitsAbove || !fitsBelow);
    flipped = right !== wantRight || below !== wantBelow;
    left = right ? x + gap : x - gap - w;
    top = below ? y + gap : y - gap - h;
    side = "offset";
  }
  // Clamp; an island wider or taller than the room left keeps its start edge in view.
  left = Math.max(minL, Math.min(left, maxR - w));
  top = Math.max(minT, Math.min(top, maxB - h));
  if (avoid?.length) [left, top] = clearOf(left, top, w, h, avoid, { left: minL, top: minT, right: maxR, bottom: maxB }, padding);
  const anchorInside = x >= boundary.left && x <= boundary.right && y >= boundary.top && y <= boundary.bottom;
  return { left: Math.round(left), top: Math.round(top), side, flipped, anchorInside };
}

const overlaps = (l: number, t: number, w: number, h: number, o: IslandRect, pad: number) =>
  l < o.right + pad && l + w > o.left - pad && t < o.bottom + pad && t + h > o.top - pad;

/**
 * Moves a placed box off every box in `avoid` by the smallest step that
 * keeps it inside `room` and clear of them all (left of, below, above or
 * right of them), so in-canvas inputs never cover the view cube. Returns the position unchanged when no move fits.
 */
export function clearOf(left: number, top: number, w: number, h: number, avoid: readonly IslandRect[], room: IslandRect, pad = ISLAND_PADDING): [number, number] {
  const hit = avoid.find((o) => overlaps(left, top, w, h, o, pad));
  if (!hit) return [left, top];
  const fits = ([l, t]: [number, number]) =>
    l >= room.left && t >= room.top && l + w <= room.right && t + h <= room.bottom && !avoid.some((o) => overlaps(l, t, w, h, o, pad));
  // Every edge of every box is a place to stop: left of, right of, above or below each, or as it was.
  const xs = [left, ...avoid.flatMap((o) => [o.left - pad - w, o.right + pad])];
  const ys = [top, ...avoid.flatMap((o) => [o.top - pad - h, o.bottom + pad])];
  const candidates = xs.flatMap((x) => ys.map((y): [number, number] => [x, y]));
  const best = candidates.filter(fits).sort((a, b) => Math.hypot(a[0] - left, a[1] - top) - Math.hypot(b[0] - left, b[1] - top))[0];
  return best ? [Math.round(best[0]), Math.round(best[1])] : [left, top];
}

export interface PositionIslandOptions {
  placement?: IslandPlacement;
  gap?: number;
  padding?: number;
  /** The box to stay inside, such as the canvas; default the window. */
  boundary?: IslandRect | Element | null;
  /** Hide the island while its point is outside the boundary (a label whose geometry left the view). */
  hideWhenOutside?: boolean;
  /** Boxes to keep clear of (placeIsland's `avoid`). */
  avoid?: readonly IslandRect[];
}

function rectOf(b: IslandRect | Element | null | undefined): IslandRect {
  if (b && typeof (b as Element).getBoundingClientRect === "function") {
    const r = (b as Element).getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }
  if (b) return b as IslandRect;
  return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
}

/**
 * Places a `position: fixed` element (left 0, top 0) next to `anchor`, for
 * labels built outside React (the sketch annotation layer). It writes only
 * `transform` and `visibility`, so calling it on every pointer move or camera
 * frame costs no React render. A null anchor hides the element.
 */
export function positionIsland(el: HTMLElement, anchor: IslandPoint | null, opts: PositionIslandOptions = {}): IslandPosition | null {
  if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) {
    el.style.visibility = "hidden";
    return null;
  }
  const pos = placeIsland({
    anchor,
    // offsetWidth ignores the transform, so the size does not depend on the last placement.
    size: { width: el.offsetWidth, height: el.offsetHeight },
    boundary: rectOf(opts.boundary),
    placement: opts.placement,
    gap: opts.gap,
    padding: opts.padding,
    avoid: opts.avoid,
  });
  el.style.transform = `translate3d(${pos.left}px, ${pos.top}px, 0)`;
  el.style.visibility = opts.hideWhenOutside && !pos.anchorInside ? "hidden" : "";
  el.dataset.side = pos.side;
  return pos;
}
