/**
 * Dragging a value on the model (plan §4.6 item 19, RS-10): the extrude
 * depth along its arrow, a fillet radius or chamfer distance sideways. The
 * pointer's travel is measured along the arrow as drawn on screen, so a drag
 * that follows the arrow changes the value by the distance the arrow's tip
 * moves; a value without a direction follows the pointer across the screen.
 */
type V2 = { x: number; y: number };

/** Millimetres for a pointer move of `dx, dy` px, given the arrow's screen px per mm (or none), and mm per px. */
export function dragDelta(dx: number, dy: number, pxPerMm: V2 | null, mmPerPx: number): number {
  if (pxPerMm) {
    const l2 = pxPerMm.x * pxPerMm.x + pxPerMm.y * pxPerMm.y;
    // An arrow pointing at the viewer moves too little on screen to follow: fall back to sideways.
    if (l2 >= 0.04) return (dx * pxPerMm.x + dy * pxPerMm.y) / l2;
  }
  return dx * mmPerPx;
}

/** A dragged value, kept positive and on a step that suits the zoom: 1 mm, 0.1 mm with Shift, or coarser when far out. */
export function snapValue(v: number, mmPerPx: number, fine: boolean): number {
  const step = fine ? 0.1 : mmPerPx > 2 ? 5 : mmPerPx > 0.5 ? 1 : 0.5;
  const snapped = Math.round(v / step) * step;
  return Math.max(step, Number(snapped.toFixed(3)));
}

/**
 * A dragged depth that may cross its start plane: `v` is signed along the
 * arrow as it was when the drag began, so pulling past the plane reverses
 * the direction (`reversed`) and the depth grows again on the other side.
 */
export function snapSigned(v: number, mmPerPx: number, fine: boolean): { mm: number; reversed: boolean } {
  return { mm: snapValue(Math.abs(v), mmPerPx, fine), reversed: v < 0 };
}
