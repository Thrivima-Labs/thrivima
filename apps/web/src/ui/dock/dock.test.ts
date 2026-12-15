import { describe, expect, it, vi } from "vitest";
import { clampWidth, DOCK_SIZES, dragWidth, KEY_STEP, KEY_STEP_LARGE, keyResize } from "./resize";
import { DockStore } from "./store";
import type { DockPanelDef } from "./types";

const Icon = () => null;
const panel = (id: string, group: DockPanelDef["group"], order: number, extra: Partial<DockPanelDef> = {}): DockPanelDef => ({
  id,
  label: id,
  icon: Icon,
  group,
  order,
  render: () => null,
  ...extra,
});

describe("DockStore", () => {
  it("lists tab panels above document panels, each by order", () => {
    const s = new DockStore();
    s.register("comments", () => panel("Comments", "document", 40));
    s.register("variables", () => panel("Variables", "tab", 10));
    s.register("history", () => panel("Versions & history", "document", 10));
    s.register("properties", () => panel("Properties", "tab", 30));
    expect(s.list().map((p) => p.id)).toEqual(["Variables", "Properties", "Versions & history", "Comments"]);
  });

  it("opens, toggles and closes one panel at a time", () => {
    const s = new DockStore();
    s.register("a", () => panel("a", "tab", 1));
    s.register("b", () => panel("b", "document", 1));
    s.open("a");
    expect(s.active).toBe("a");
    s.toggle("b");
    expect(s.active).toBe("b");
    s.toggle("b");
    expect(s.active).toBeNull();
    s.open("a");
    s.close();
    expect(s.active).toBeNull();
  });

  it("asks the host to move focus once per open", () => {
    const s = new DockStore();
    s.register("a", () => panel("a", "tab", 1));
    s.open("a");
    expect(s.focusRequest).toBe("a");
    s.focusRequest = null; // the host consumed it
    s.open("a"); // already open: no new request
    expect(s.focusRequest).toBeNull();
    s.close();
    expect(s.focusRequest).toBeNull();
  });

  it("keeps the user's choice while its panel is away and shows it again on return", () => {
    const s = new DockStore();
    const off = s.register("variables", () => panel("variables", "tab", 1));
    s.open("variables");
    off(); // the Component tab unmounted
    expect(s.active).toBeNull();
    s.register("variables", () => panel("variables", "tab", 1));
    expect(s.active).toBe("variables");
  });

  it("opening a panel that registers later shows it when it arrives", () => {
    const s = new DockStore();
    s.open("comments");
    expect(s.active).toBeNull();
    s.register("comments", () => panel("comments", "document", 1));
    expect(s.active).toBe("comments");
  });

  it("an old registration's cleanup does not remove a newer one", () => {
    const s = new DockStore();
    const off = s.register("a", () => panel("a", "tab", 1));
    s.register("a", () => panel("a", "tab", 2));
    off();
    expect(s.get("a")?.order).toBe(2);
  });

  it("notifies subscribers and reads the latest definition", () => {
    const s = new DockStore();
    const listener = vi.fn();
    const unsubscribe = s.subscribe(listener);
    let count = 1;
    s.register("r", () => panel("r", "document", 1, { badge: () => count }));
    expect(listener).toHaveBeenCalledTimes(1);
    count = 3;
    s.notify();
    expect(s.get("r")?.badge?.()).toBe(3);
    expect(listener).toHaveBeenCalledTimes(2);
    const v = s.getVersion();
    unsubscribe();
    s.notify();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(s.getVersion()).toBe(v + 1);
  });
});

describe("splitter arithmetic", () => {
  const { min, max, width } = DOCK_SIZES.left;

  it("uses the plan's dock sizes", () => {
    expect(DOCK_SIZES).toEqual({ left: { width: 264, min: 200, max: 480 }, right: { width: 320, min: 280, max: 560 } });
  });

  it("arrows move the splitter: into the canvas grows the dock", () => {
    expect(keyResize("ArrowRight", false, "left", width, min, max)).toBe(width + KEY_STEP);
    expect(keyResize("ArrowLeft", false, "left", width, min, max)).toBe(width - KEY_STEP);
    expect(keyResize("ArrowLeft", false, "right", 320, 280, 560)).toBe(320 + KEY_STEP);
    expect(keyResize("ArrowRight", true, "right", 400, 280, 560)).toBe(400 - KEY_STEP_LARGE);
    expect(KEY_STEP).toBe(16);
    expect(KEY_STEP_LARGE).toBe(64);
  });

  it("clamps to the limits, Home and End jump to them, other keys do nothing", () => {
    expect(keyResize("ArrowLeft", true, "left", 210, min, max)).toBe(min);
    expect(keyResize("ArrowRight", true, "left", 470, min, max)).toBe(max);
    expect(keyResize("Home", false, "left", 300, min, max)).toBe(min);
    expect(keyResize("End", false, "right", 300, 280, 560)).toBe(560);
    expect(keyResize("ArrowUp", false, "left", 300, min, max)).toBeNull();
    expect(keyResize("a", false, "left", 300, min, max)).toBeNull();
  });

  it("drags follow the pointer on either side and collapse past the slop", () => {
    expect(dragWidth("left", 264, 40, min, max)).toEqual({ width: 304, collapse: false });
    expect(dragWidth("right", 320, 40, 280, 560)).toEqual({ width: 280, collapse: false });
    expect(dragWidth("right", 320, -100, 280, 560)).toEqual({ width: 420, collapse: false });
    // 48 px of slop past the 200 px minimum: 152 is the edge.
    expect(dragWidth("left", 264, -120, min, max)).toEqual({ width: min, collapse: true });
    expect(dragWidth("left", 264, -100, min, max)).toEqual({ width: min, collapse: false });
  });

  it("rounds to whole pixels", () => {
    expect(clampWidth(300.4, 200, 480)).toBe(300);
    expect(clampWidth(Number.NaN, 200, 480)).toBeNaN();
  });
});
