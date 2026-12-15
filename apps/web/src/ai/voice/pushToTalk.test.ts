import { describe, expect, it, vi } from "vitest";
import type { KeyLike } from "../../ui/commands/keys";
import { onPushToTalk, requestPushToTalk } from "./launch";
import { holdToTalkText, pttBinding, pttBlocked, pttKeyDown, pttKeyUp, PushToTalkState, type PttKeyState, type PttSession, type PttTarget } from "./pushToTalk";

const press = (key: string, o: Partial<KeyLike> & { repeat?: boolean; defaultPrevented?: boolean } = {}) => ({
  key, code: o.code ?? (key === " " ? "Space" : ""), ctrlKey: !!o.ctrlKey, metaKey: !!o.metaKey, altKey: !!o.altKey, shiftKey: !!o.shiftKey, repeat: o.repeat, defaultPrevented: o.defaultPrevented,
});
const state = (o: Partial<PttKeyState> = {}): PttKeyState => ({ held: false, enabled: true, binding: "Space", platform: "other", blocked: () => false, ...o });

describe("the push-to-talk key", () => {
  it("holds on Space and lets go on its key-up", () => {
    expect(pttKeyDown(press(" "), state())).toBe("hold");
    expect(pttKeyUp(press(" "), state({ held: true }))).toBe("release");
    expect(pttKeyUp(press(" "), state({ held: false }))).toBe("ignore");
    expect(pttKeyUp(press("a", { code: "KeyA" }), state({ held: true }))).toBe("ignore");
  });

  it("swallows the key's auto-repeat while held, and never starts on a repeat", () => {
    expect(pttKeyDown(press(" ", { repeat: true }), state({ held: true }))).toBe("swallow");
    expect(pttKeyDown(press(" ", { repeat: true }), state())).toBe("ignore");
  });

  it("leaves the key to fields, dialogs and menus, and to whoever handled it first", () => {
    const blocked = vi.fn(() => true);
    expect(pttKeyDown(press(" "), state({ blocked }))).toBe("ignore");
    expect(blocked).toHaveBeenCalledOnce();
    expect(pttKeyDown(press(" ", { defaultPrevented: true }), state())).toBe("ignore");
    // Only asked when the key is ours: typing other keys costs no DOM query.
    const unasked = vi.fn(() => true);
    pttKeyDown(press("a", { code: "KeyA" }), state({ blocked: unasked }));
    expect(unasked).not.toHaveBeenCalled();
  });

  it("ignores Space with a modifier unless the binding has it", () => {
    expect(pttKeyDown(press(" ", { ctrlKey: true }), state())).toBe("ignore");
    expect(pttKeyDown(press(" ", { shiftKey: true }), state())).toBe("ignore");
    expect(pttKeyDown(press(" ", { ctrlKey: true }), state({ binding: "Mod+Space" }))).toBe("hold");
    // Letting go of Ctrl first does not matter: the key-up of Space ends it.
    expect(pttKeyUp(press(" "), state({ held: true, binding: "Mod+Space" }))).toBe("release");
  });

  it("follows a rebinding, and does nothing when off or unbound", () => {
    expect(pttKeyDown(press("t", { altKey: true, code: "KeyT" }), state({ binding: "Alt+T" }))).toBe("hold");
    expect(pttKeyDown(press(" "), state({ binding: "Alt+T" }))).toBe("ignore");
    expect(pttKeyUp(press("t", { code: "KeyT" }), state({ held: true, binding: "Alt+T" }))).toBe("release");
    expect(pttKeyDown(press(" "), state({ enabled: false }))).toBe("ignore");
    expect(pttKeyDown(press(" "), state({ binding: null }))).toBe("ignore");
  });

  it("reads its key from the keymap", () => {
    expect(pttBinding({})).toBe("Space");
    expect(pttBinding({ "voice.pushToTalk": ["Alt+T"] })).toBe("Alt+T");
    expect(pttBinding({ "voice.pushToTalk": [] })).toBeNull();
    expect(holdToTalkText("Space", "other")).toBe("Hold Space to talk");
    expect(holdToTalkText("Alt+T", "mac")).toBe("Hold ⌥T to talk");
  });
});

describe("what blocks push to talk", () => {
  // Enough of an element for `closest`: a tag, a role and a parent.
  interface Fake { tag: string; role?: string; parent?: Fake }
  const el = (tag: string, role?: string, parent?: Fake) => {
    const self: Fake & { closest(sel: string): Fake | null } = {
      tag, role, parent,
      closest(sel: string) {
        const parts = sel.split(",").map((s) => s.trim());
        for (let n: Fake | undefined = self; n; n = n.parent)
          if (parts.some((p) => p === n!.tag || (n!.role && p === `[role="${n!.role}"]`))) return n;
        return null;
      },
    };
    return self as unknown as EventTarget & Fake;
  };
  const noOverlay = { querySelector: () => null } as unknown as Document;

  it("a text field, a select or the code editor keep Space", () => {
    expect(pttBlocked(el("input"), noOverlay)).toBe(true);
    expect(pttBlocked(el("textarea"), noOverlay)).toBe(true);
    expect(pttBlocked(el("select"), noOverlay)).toBe(true);
  });

  it("so do dialogs and menus, focused or just open", () => {
    expect(pttBlocked(el("button", undefined, el("div", "dialog")), noOverlay)).toBe(true);
    expect(pttBlocked(el("div", "menu"), noOverlay)).toBe(true);
    expect(pttBlocked(el("canvas"), { querySelector: () => ({}) } as unknown as Document)).toBe(true);
  });

  it("the 3D view and toolbar buttons do not", () => {
    expect(pttBlocked(el("canvas"), noOverlay)).toBe(false);
    expect(pttBlocked(el("button", undefined, el("div", "toolbar")), noOverlay)).toBe(false);
    expect(pttBlocked(null, noOverlay)).toBe(false);
  });
});

class FakeSession implements PttSession {
  calls: boolean[] = [];
  hold(h: boolean) {
    this.calls.push(h);
  }
}

function target() {
  let s: FakeSession | null = null;
  const start = vi.fn();
  const t: PttTarget = { session: () => s, start };
  return { t, start, attach: () => (s = new FakeSession()), get: () => s };
}

describe("push to talk and the voice session", () => {
  it("a hold with no session starts one, which reads whether the key is still down", () => {
    const x = target();
    const p = new PushToTalkState();
    p.hold(x.t);
    expect(x.start).toHaveBeenCalledOnce();
    expect(p.held).toBe(true);
    // Let go before the session exists: nothing to tell; the starter sees held false and opens voice muted.
    p.release(x.t);
    expect(p.held).toBe(false);
  });

  it("a running session gets the hold and the release, whatever its microphone was", () => {
    const x = target();
    const p = new PushToTalkState();
    const s = x.attach();
    p.hold(x.t);
    p.release(x.t);
    p.hold(x.t);
    expect(s.calls).toEqual([true, false, true]);
    expect(x.start).not.toHaveBeenCalled();
  });
});

describe("the push-to-talk link to the lazy voice bar", () => {
  it("a hold made before the bar mounts waits for it while the key is down", () => {
    requestPushToTalk("hold");
    const got: string[] = [];
    const off = onPushToTalk((p) => void got.push(p));
    expect(got).toEqual(["hold"]);
    requestPushToTalk("release");
    expect(got).toEqual(["hold", "release"]);
    off();
  });

  it("a tap before the bar mounts starts nothing", () => {
    requestPushToTalk("hold");
    requestPushToTalk("release");
    const got: string[] = [];
    const off = onPushToTalk((p) => void got.push(p));
    expect(got).toEqual([]);
    off();
  });
});
