/** Vertical split between Features and Bodies in the Component tree. */

export const BODIES_HEIGHT = {
  default: 168,
  min: 88,
  /** Features keeps at least this much of the tree. */
  minFeatures: 120,
};

const STEP = 16;
const STEP_LARGE = 64;

export function clampBodiesHeight(height: number, treeHeight: number): number {
  const max = Math.max(BODIES_HEIGHT.min, treeHeight - BODIES_HEIGHT.minFeatures);
  return Math.round(Math.min(max, Math.max(BODIES_HEIGHT.min, height)));
}

/** ArrowUp shrinks Bodies (splitter moves up). Home/End are the smallest and largest. */
export function keyBodiesHeight(key: string, shift: boolean, height: number, treeHeight: number): number | null {
  const step = shift ? STEP_LARGE : STEP;
  if (key === "ArrowUp") return clampBodiesHeight(height - step, treeHeight);
  if (key === "ArrowDown") return clampBodiesHeight(height + step, treeHeight);
  if (key === "Home") return clampBodiesHeight(BODIES_HEIGHT.min, treeHeight);
  if (key === "End") return clampBodiesHeight(treeHeight, treeHeight);
  return null;
}
