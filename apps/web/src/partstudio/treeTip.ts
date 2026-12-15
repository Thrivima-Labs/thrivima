/**
 * When the feature tree's hover card shows (docs/design/feature-icon-language.md).
 *
 * - Hover: after 450 ms of resting on a row. The app's other tooltips wait
 *   400 ms and then skip the delay for the next trigger; in a tall list that
 *   skip makes cards flicker row after row while the pointer crosses the tree
 *   on its way to the view, so here every new row waits again.
 * - Back on the row whose card just closed (within 1.5 s): at once, so
 *   brushing the eye button or the row's edge does not restart the wait.
 * - Keyboard focus: at once; arrows walk the tree and each row says what it
 *   is, as hover would (no hover-only information).
 * - Leaving, a press, a drag or Escape: hides at once, never lingers.
 *
 * Pure apart from the clock, so the timing is unit-tested.
 */
export const TREE_TIP_DELAY = 450;
export const TREE_TIP_REPEAT_MS = 1500;

export interface TipClock {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
  now(): number;
}

const realClock: TipClock = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export class TreeTipTimer {
  private shown: string | null = null;
  private pending: unknown = null;
  private last: { key: string; at: number } | null = null;

  constructor(
    private readonly show: (key: string | null, via: "pointer" | "focus") => void,
    private readonly clock: TipClock = realClock,
  ) {}

  get current(): string | null {
    return this.shown;
  }

  enter(key: string): void {
    if (this.shown === key) return;
    this.cancel();
    const recent = this.last && this.last.key === key && this.clock.now() - this.last.at < TREE_TIP_REPEAT_MS;
    if (recent) this.open(key, "pointer");
    else this.pending = this.clock.set(() => this.open(key, "pointer"), TREE_TIP_DELAY);
  }

  leave(key: string): void {
    this.cancel();
    if (this.shown !== key) return;
    this.last = { key, at: this.clock.now() };
    this.close();
  }

  focus(key: string): void {
    this.cancel();
    this.open(key, "focus");
  }

  blur(key: string): void {
    this.cancel();
    if (this.shown === key) this.close();
  }

  /** A press, a drag, Escape or the list changing under the card. */
  dismiss(): void {
    this.cancel();
    if (this.shown) this.close();
    // A press means the user acted on the row: coming back to it later is a new look.
    this.last = null;
  }

  private open(key: string, via: "pointer" | "focus") {
    this.pending = null;
    this.shown = key;
    this.show(key, via);
  }

  private close() {
    this.shown = null;
    this.show(null, "pointer");
  }

  private cancel() {
    if (this.pending != null) this.clock.clear(this.pending);
    this.pending = null;
  }
}
