/**
 * Numbers typed where nothing takes them are typing, not shortcuts.
 *
 * Outside a field the digits are hotkeys (1–5 choose the selection filter), Space is push to talk and
 * single letters are tools. Coordinates typed a moment too early (the sketch still opening, no tool
 * armed) used to fire those one by one: "30,20" set the Edge filter, then Space opened voice, and the
 * workbook run read it as "the filter snaps back to Edge after every operation".
 *
 * So a digit's shortcut waits `DEFER_MS` for a next key. A next printable key in that time makes the
 * keys a typing run: the run (and every key that follows within `GAP_MS`) runs no shortcut, and when it
 * ends the user is told it went nowhere. A digit alone still runs its shortcut, `DEFER_MS` late; a
 * pointer press runs it at once, so a click right after it sees it done.
 *
 * Pure (clock and timers injected), so vitest covers it; dispatcher.ts feeds it.
 */

/** How long a digit's shortcut waits for a next key. Human typing is 100–200 ms per key. */
export const DEFER_MS = 250;
/** The longest pause inside one run. */
export const GAP_MS = 700;

export interface TypingKey {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

export interface TypingClock {
  now(): number;
  schedule(fn: () => void, ms: number): unknown;
  cancel(timer: unknown): void;
}

/** What the dispatcher does with a key: run it as usual, or stop it here (swallowed or deferred). */
export type TypingVerdict = "pass" | "stop";

const DIGIT = /^[0-9]$/;

export class TypingRun {
  private pending: { text: string; at: number; run: (() => void) | null; timer: unknown } | null = null;
  private run: { text: string; last: number; timer: unknown } | null = null;

  constructor(private clock: TypingClock, private onSwallowed: (text: string) => void) {}

  /** A run is under way: keys that would be shortcuts are typing (push to talk asks this too). */
  active(): boolean {
    return !!this.run && this.clock.now() - this.run.last <= GAP_MS;
  }

  /**
   * One keydown that no component or field handled. `command` runs the shortcut the key matches (null:
   * none). Returns "stop" when the key is swallowed or its shortcut deferred.
   */
  key(e: TypingKey, command: (() => void) | null): TypingVerdict {
    const now = this.clock.now();
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (this.run && now - this.run.last <= GAP_MS) {
      if (printable || e.key === "Backspace") {
        this.run.text = e.key === "Backspace" ? this.run.text.slice(0, -1) : this.run.text + e.key;
        this.extend(now);
        return "stop";
      }
      // Enter would have placed the point: it ends the run and is part of it. Esc, arrows and chords end it and act.
      const enter = e.key === "Enter";
      this.end();
      return enter ? "stop" : "pass";
    }
    if (this.run) this.end();
    const p = this.pending;
    if (p && now - p.at <= DEFER_MS && printable) {
      this.clock.cancel(p.timer);
      this.pending = null;
      this.run = { text: p.text + e.key, last: now, timer: null };
      this.extend(now);
      return "stop";
    }
    if (p) this.flush();
    if (printable && DIGIT.test(e.key)) {
      const timer = this.clock.schedule(() => this.flush(), DEFER_MS);
      this.pending = { text: e.key, at: now, run: command, timer };
      return command ? "stop" : "pass";
    }
    return "pass";
  }

  /** Runs a deferred shortcut now (a pointer press: the click must see it done). */
  flush(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.clock.cancel(p.timer);
    p.run?.();
  }

  private extend(now: number) {
    const r = this.run!;
    r.last = now;
    if (r.timer != null) this.clock.cancel(r.timer);
    r.timer = this.clock.schedule(() => this.end(), GAP_MS + 1);
  }

  private end() {
    const r = this.run;
    if (!r) return;
    this.run = null;
    if (r.timer != null) this.clock.cancel(r.timer);
    const text = r.text.trim();
    if (text) this.onSwallowed(text);
  }
}

/** The app's run (dispatcher.ts installs it; pushToTalk.ts reads `active`). */
let shared: TypingRun | null = null;
export function sharedTypingRun(): TypingRun | null {
  return shared;
}
export function setSharedTypingRun(r: TypingRun | null): void {
  shared = r;
}
