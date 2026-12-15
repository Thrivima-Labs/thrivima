/**
 * The Trim tool's gesture: a click trims the piece under the pointer; a press
 * dragged across the sketch is a power trim that removes every piece the
 * stroke crosses, live, and lands as one undo step on release.
 */
import type { Pt } from "./curves";
import type { Sketch } from "./sketchModel";
import { trimAlong, trimAt } from "./trim";

/** Pixels the pointer travels before a press becomes a stroke. */
const STROKE_PX = 4;
/** The trail drawn behind the pointer, in plane points. */
const TRAIL = 256;

export interface TrimOutcome {
  sketch: Sketch;
  /** Construction marks after the trim: new pieces inherit their entity's. */
  construction: Set<string>;
}

export class TrimStroke {
  /** The sketch as the stroke goes: trimmed already, not yet an undo step. */
  sketch: Sketch;
  construction: Set<string>;
  readonly before: Sketch;
  readonly beforeConstruction: string[];
  trail: Pt[];
  moved = false;
  private readonly client: { x: number; y: number };

  constructor(sketch: Sketch, construction: ReadonlySet<string>, at: Pt, client: { x: number; y: number }) {
    this.sketch = this.before = sketch;
    this.construction = new Set(construction);
    this.beforeConstruction = [...construction];
    this.trail = [at];
    this.client = client;
  }

  /** The pointer moved to `at`: false while it is still a click; otherwise whether the sketch changed. */
  move(at: Pt, client: { x: number; y: number }): boolean {
    if (!this.moved && Math.hypot(client.x - this.client.x, client.y - this.client.y) < STROKE_PX) return false;
    this.moved = true;
    const from = this.trail[this.trail.length - 1];
    this.trail = [...this.trail.slice(-TRAIL), at];
    const r = trimAlong(this.sketch, from, at);
    if (!r) return false;
    this.sketch = r.sketch;
    this.inherit(r.added);
    return true;
  }

  /** Whether the stroke has trimmed anything. */
  get changed(): boolean {
    return this.sketch !== this.before;
  }

  private inherit(added: { id: string; from: string }[]) {
    for (const a of added) if (this.construction.has(a.from)) this.construction.add(a.id);
  }
}

/** A click with Trim on entity `id` at `at`, or null when nothing there can be trimmed. */
export function trimClick(sketch: Sketch, construction: ReadonlySet<string>, id: string, at: Pt): TrimOutcome | null {
  const r = trimAt(sketch, id, at);
  if (!r) return null;
  const cons = new Set(construction);
  for (const a of r.added) if (cons.has(a.from)) cons.add(a.id);
  return { sketch: r.sketch, construction: cons };
}
