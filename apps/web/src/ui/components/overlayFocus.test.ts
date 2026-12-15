import { afterEach, describe, expect, it, vi } from "vitest";
import { escapeLeftToField, fieldOwnsEscape, leaveEscapeToField } from "./escapeOwner";
import { noteOverlayClosed, overlayJustClosed, popupOpenFrom } from "./focusReturn";

interface FakeEl {
  attrs: Record<string, string>;
  parent?: FakeEl;
  getAttribute(n: string): string | null;
  closest(sel: string): FakeEl | null;
}

/** Enough of an element for these helpers: attributes and closest() over a parent chain. */
function el(attrs: Record<string, string> = {}, parent?: FakeEl): FakeEl {
  const self: FakeEl = {
    attrs,
    parent,
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    closest(sel) {
      const name = /^\[([\w-]+)\]$/.exec(sel)?.[1];
      for (let n: FakeEl | undefined = self; n; n = n.parent) if (name && name in n.attrs) return n;
      return null;
    },
  };
  return self;
}

describe("Esc goes to a field with an edit first", () => {
  it("finds the mark on the focused element or an ancestor", () => {
    const row = el({ "data-ui-escape": "" });
    expect(fieldOwnsEscape(el({}, row) as unknown as Element)).toBe(true);
    expect(fieldOwnsEscape(el() as unknown as Element)).toBe(false);
    expect(fieldOwnsEscape(null)).toBe(false);
  });

  it("prevents the overlay's close and tells the field it may still act", () => {
    const e = new Event("keydown", { cancelable: true });
    expect(escapeLeftToField(e)).toBe(false);
    leaveEscapeToField(e);
    expect(e.defaultPrevented).toBe(true);
    expect(escapeLeftToField(e)).toBe(true);
    const other = new Event("keydown", { cancelable: true });
    other.preventDefault();
    expect(escapeLeftToField(other)).toBe(false);
  });
});

describe("tooltips stay shut around overlays", () => {
  afterEach(() => vi.useRealTimers());

  it("knows when an overlay closed a moment ago", () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    noteOverlayClosed();
    expect(overlayJustClosed()).toBe(true);
    vi.advanceTimersByTime(700);
    expect(overlayJustClosed()).toBe(false);
    expect(overlayJustClosed(1000)).toBe(true);
  });

  it("sees a trigger whose own menu or popover is open", () => {
    expect(popupOpenFrom(el({ "aria-haspopup": "menu", "aria-expanded": "true" }) as unknown as Element)).toBe(true);
    expect(popupOpenFrom(el({ "aria-haspopup": "dialog", "aria-expanded": "false" }) as unknown as Element)).toBe(false);
    // An expanded disclosure (a tree row, a dock rail button) is not a popup: its tooltip may show.
    expect(popupOpenFrom(el({ "aria-expanded": "true" }) as unknown as Element)).toBe(false);
    expect(popupOpenFrom(el({ "aria-haspopup": "false", "aria-expanded": "true" }) as unknown as Element)).toBe(false);
    expect(popupOpenFrom(null)).toBe(false);
  });
});
