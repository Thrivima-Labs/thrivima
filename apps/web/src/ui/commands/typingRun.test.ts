import { describe, expect, it } from "vitest";
import { DEFER_MS, GAP_MS, TypingRun } from "./typingRun";

function rig() {
  let t = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let id = 0;
  const swallowed: string[] = [];
  const ran: string[] = [];
  const run = new TypingRun({ now: () => t, schedule: (fn, ms) => (timers.set(++id, { at: t + ms, fn }), id), cancel: (i) => timers.delete(i as number) }, (s) => swallowed.push(s));
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      t = next[1].at;
      next[1].fn();
    }
    t = end;
  };
  /** Types `text` a key every `gap` ms; digits 1–5 are filter shortcuts, Space push to talk, letters tools. */
  const type = (text: string, gap = 40) => {
    const verdicts: string[] = [];
    for (const ch of text) {
      const k = ch === "\n" ? "Enter" : ch;
      const cmd = /^[1-5]$/.test(k) ? () => ran.push(`filter ${k}`) : /^[a-z ]$/i.test(k) ? () => ran.push(`key ${k}`) : null;
      const v = run.key({ key: k }, cmd);
      if (v === "pass") cmd?.();
      verdicts.push(v);
      advance(gap);
    }
    return verdicts;
  };
  return { run, advance, type, swallowed, ran };
}

describe("typing run (usability run: digits typed too early set the Edge filter)", () => {
  it("swallows coordinates typed where nothing takes them, and says so once", () => {
    const r = rig();
    r.type("30, 20");
    expect(r.ran).toEqual([]);
    expect(r.run.active()).toBe(true);
    r.advance(GAP_MS + 10);
    expect(r.run.active()).toBe(false);
    expect(r.swallowed).toEqual(["30, 20"]);
  });
  it("a digit alone still chooses its filter, a moment later", () => {
    const r = rig();
    r.type("3");
    expect(r.ran).toEqual([]);
    r.advance(DEFER_MS);
    expect(r.ran).toEqual(["filter 3"]);
    expect(r.swallowed).toEqual([]);
  });
  it("a pointer press runs the deferred shortcut at once", () => {
    const r = rig();
    r.run.key({ key: "4" }, () => r.ran.push("filter 4"));
    r.run.flush();
    expect(r.ran).toEqual(["filter 4"]);
    r.advance(DEFER_MS * 2);
    expect(r.ran).toEqual(["filter 4"]);
  });
  it("keys pressed slowly are shortcuts each", () => {
    const r = rig();
    r.type("31", DEFER_MS + 50);
    expect(r.ran).toEqual(["filter 3", "filter 1"]);
  });
  it("letters and Space inside a run are typing, not tools or push to talk; Enter ends it", () => {
    const r = rig();
    const v = r.type("10 e5\n");
    expect(r.ran).toEqual([]);
    expect(v.at(-1)).toBe("stop");
    expect(r.swallowed).toEqual(["10 e5"]);
    // After the run, a letter is a tool again.
    r.type("l");
    expect(r.ran).toEqual(["key l"]);
  });
  it("Esc ends a run and still acts", () => {
    const r = rig();
    r.type("12");
    expect(r.run.key({ key: "Escape" }, null)).toBe("pass");
    expect(r.swallowed).toEqual(["12"]);
  });
  it("a run starts only on a digit", () => {
    const r = rig();
    r.type("ab");
    expect(r.ran).toEqual(["key a", "key b"]);
    expect(r.run.active()).toBe(false);
  });
});
