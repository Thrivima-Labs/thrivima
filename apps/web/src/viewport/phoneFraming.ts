/**
 * Framing on phones (docs/design/mobile-chat.md §4.5). Pure arithmetic, so
 * the rules are tested without a browser:
 * - a floating card becomes a framing inset: a phone's feature dialog is
 *   docked along the canvas's bottom edge, so it is a bottom inset, not the
 *   side card a desktop dialog is;
 * - the chat's cover (ai/phoneChat.ts) becomes a bottom or right inset;
 * - the corner furniture (triad, status chip) is lifted clear of the cover;
 * - an Assistant run fits the view at its first body and at its end, unless
 *   the person moved the camera meanwhile;
 * - the simple view offers "See all of it" only once the design has strayed.
 */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const NONE: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
const px = (v: number) => Math.max(0, Math.round(v));

/**
 * The inset a floating card leaves the canvas, `gap` px clear of it. With
 * `docked` (phones), a card on the bottom edge spanning most of the width is
 * a bottom inset; any other card covers the side its centre is on. Read as a
 * side card, a full-width card's centre is the canvas's own, so it took the
 * whole width and Fit zoomed out to nothing.
 */
export function cardInsets(canvas: Box, card: Box, docked: boolean, gap = 12): Insets {
  const w = canvas.right - canvas.left;
  // Within 24 px of the bottom: the docked card keeps a hairline margin there.
  if (docked && card.right - card.left >= 0.8 * w && card.bottom >= canvas.bottom - 24) {
    return { ...NONE, bottom: px(canvas.bottom - card.top + gap) };
  }
  return (card.left + card.right) / 2 < (canvas.left + canvas.right) / 2
    ? { ...NONE, left: px(card.right - canvas.left + gap) }
    : { ...NONE, right: px(canvas.right - card.left + gap) };
}

/** `a` clipped to `b`, or null when they do not meet. */
function clip(a: Box, b: Box): Box | null {
  const c = { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
  return c.right > c.left && c.bottom > c.top ? c : null;
}

/**
 * The chat's cover as a framing inset of the canvas: from the bottom (a
 * portrait status line or sheet) or from the right (the landscape sheet or
 * pill), whichever leaves the larger square to frame in. Null when the cover
 * misses the canvas, or leaves under `minRoom` px (a full-height chat: framing
 * into a sliver would only shrink the model to a dot).
 */
export function coverInsets(canvas: Box, cover: Box | null, gap = 8, minRoom = 120): Insets | null {
  const c = cover && clip(cover, canvas);
  if (!c) return null;
  const w = canvas.right - canvas.left, h = canvas.bottom - canvas.top;
  const bottom = canvas.bottom - c.top + gap, right = canvas.right - c.left + gap;
  const roomBottom = Math.min(w, h - bottom), roomRight = Math.min(w - right, h);
  if (Math.max(roomBottom, roomRight) < minRoom) return null;
  return roomBottom >= roomRight ? { ...NONE, bottom: px(bottom) } : { ...NONE, right: px(right) };
}

/** Each side the larger of the given insets; undefined when none is given. */
export function mergeInsets(...all: (Insets | null | undefined)[]): Insets | undefined {
  const some = all.filter((i): i is Insets => !!i);
  if (!some.length) return undefined;
  if (some.length === 1) return some[0];
  return {
    top: Math.max(...some.map((i) => i.top)),
    right: Math.max(...some.map((i) => i.right)),
    bottom: Math.max(...some.map((i) => i.bottom)),
    left: Math.max(...some.map((i) => i.left)),
  };
}

/**
 * How far above the canvas's bottom edge the cover reaches over the columns
 * `from`..`to` (CSS px from the canvas's left edge): what a bottom-left item
 * (the triad, the status chip) must rise by. 0 when the cover misses those
 * columns, or fills most of the canvas (a full chat sheet: the item may as
 * well stay under it).
 */
export function coverLift(canvas: Box, cover: Box | null, from: number, to: number): number {
  const c = cover && clip(cover, canvas);
  if (!c || c.right <= canvas.left + from || c.left >= canvas.left + to) return 0;
  if (c.bottom - c.top > 0.8 * (canvas.bottom - canvas.top)) return 0;
  return px(canvas.bottom - c.top);
}

/** The part of the canvas the chat leaves free. */
export function freeRoom(canvas: Box, cover: Box | null): Box {
  const i = coverInsets(canvas, cover, 0) ?? NONE;
  return { left: canvas.left + i.left, top: canvas.top + i.top, right: canvas.right - i.right, bottom: canvas.bottom - i.bottom };
}

/**
 * Whether the design has got away from the person: part of it is out of the free room, or it is smaller than a third
 * of the room's width. `slack` px over the edge do not count: the box is drawn round the design, and stands wider.
 */
export function strayed(design: Box, room: Box, slack = 16): boolean {
  if (design.left < room.left - slack || design.right > room.right + slack || design.top < room.top - slack || design.bottom > room.bottom + slack) return true;
  return Math.max(design.right - design.left, design.bottom - design.top) < (room.right - room.left) / 3;
}

/** The width the three origin planes take from the opening direction (60 mm squares, seen from a corner), with air at the sides. */
const PLANES_WIDE_MM = 94;
/** How much of the canvas's height the opening camera shows, mm (navigation.ts EMPTY_VIEW_HEIGHT_MM). */
const OPENING_TALL_MM = 100;

/**
 * How many times farther back an empty part opens in a canvas `w` × `h` px. The opening distance is made for a wide
 * canvas; in a phone's narrow one the planes ran off both sides, and their names stood under the buttons.
 */
export function openingRoom(w: number, h: number): number {
  return w < 1 || h < 1 ? 1 : Math.max(1, (PLANES_WIDE_MM * h) / (OPENING_TALL_MM * w));
}

/** A camera as Viewport's getCamera() gives it: target x, y, z, radius, theta, phi. */
export type Camera = readonly number[];

export const sameCamera = (a: Camera, b: Camera): boolean =>
  a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1e-6 * Math.max(1, Math.abs(v)));

/** The view as a run's fit reads it: the camera, and when the person last moved it by hand (drag, pinch, wheel, keys). */
export interface RunView {
  camera: Camera;
  navigatedAt: number;
}

export interface RunFit {
  /**
   * A run started (Send), at `at` on the clock `navigatedAt` uses. From here
   * the camera is the person's: moved by hand, or anywhere but `view.camera`
   * or where a fit of this run left it, and the run never fits again.
   */
  begin(view: RunView, at: number): void;
  /**
   * The run drew its work so far (`bodies` in it; `before` in the Component
   * when the run began). True when the view should fit now: the run's first
   * body in an empty Component. A run that skipped begin() starts here.
   */
  preview(bodies: number, before: number, view: RunView): boolean;
  /** The run ended; `kept` when its change rebuilds the model. True when the view should fit. */
  end(kept: boolean, view: RunView): boolean;
  /**
   * The view was fitted. Until `camera` (where the fit's animation ended) is
   * known, pass null: the camera then counts as unmoved unless moved by hand.
   */
  fitted(camera: Camera | null): void;
}

/** When an Assistant run frames its work on a phone (§4.5 Auto-fit): never after the person moved the camera. */
export function createRunFit(): RunFit {
  let run: { camera: Camera | null; since: number; empty: boolean | null; first: boolean } | null = null;
  const still = (view: RunView) => !!run && view.navigatedAt <= run.since && (!run.camera || sameCamera(run.camera, view.camera));
  return {
    begin(view, at) {
      run = { camera: view.camera, since: at, empty: null, first: false };
    },
    preview(bodies, before, view) {
      run ??= { camera: view.camera, since: view.navigatedAt, empty: null, first: false };
      run.empty ??= before === 0;
      if (!run.empty || run.first || bodies === 0) return false;
      run.first = true;
      return still(view);
    },
    end(kept, view) {
      const fit = kept && still(view);
      run = null;
      return fit;
    },
    fitted(camera) {
      if (run) run.camera = camera;
    },
  };
}
