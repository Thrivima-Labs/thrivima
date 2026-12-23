/** Before a request is made and paid for, the design's screen has to be sure to come. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Site } from "../../ui/lib/parts";

const site = vi.hoisted(() => ({ says: "same" as string, held: 0 }));
vi.mock("../../ui/lib/parts", () => ({
  askSite: vi.fn(async (): Promise<Site> => site.says as Site),
  holdUp: () => (site.held++, () => void site.held--),
  lineOrWait: () => new Promise((f) => setTimeout(() => f(false), 1000)),
  lineLost: () => false,
  part: (load: () => unknown) => load,
}));
vi.mock("../../kernel/local", () => ({ loadLocalKernel: vi.fn(async () => undefined) }));

let warm: typeof import("./warm");
let making: typeof import("./making");
let age: number;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  site.says = "same";
  site.held = 0;
  age = 100_000;
  vi.stubGlobal("navigator", { onLine: true });
  vi.spyOn(performance, "now").mockImplementation(() => age);
  making = await import("./making");
  warm = await import("./warm");
  making.beginMaking("a hook", "Hook");
});
afterEach(() => {
  making.endMaking();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const asked = async () => vi.mocked((await import("../../ui/lib/parts")).askSite).mock.calls.length;

describe("the design's screen", () => {
  it("is not asked about on a young page, and is on an old one", async () => {
    const before = await asked();
    age = 5000;
    expect(await warm.screenWillCome()).toBe(true);
    expect(await asked()).toBe(before);
    age = 100_000;
    expect(await warm.screenWillCome()).toBe(true);
    expect(await asked()).toBe(before + 1);
  });

  it("does not come where a new version is out", async () => {
    site.says = "new";
    expect(await warm.screenWillCome()).toBe(false);
  });

  it("is waited for while nothing gets through", async () => {
    site.says = "silent";
    const said = vi.fn();
    void warm.screenWillCome().then(said);
    await vi.advanceTimersByTimeAsync(30_000);
    expect([said.mock.calls.length, site.held]).toEqual([0, 1]);
    site.says = "same";
    await vi.advanceTimersByTimeAsync(1000);
    expect([said.mock.calls[0], site.held]).toEqual([[true], 0]);
  });

  it("is waited for no longer once it was stopped", async () => {
    site.says = "silent";
    const said = vi.fn();
    void warm.screenWillCome().then(said);
    await vi.advanceTimersByTimeAsync(5000);
    making.stopMaking();
    await vi.advanceTimersByTimeAsync(0);
    expect(said).toHaveBeenCalledOnce();
    // Another one begun at once is not mixed up with it.
    making.beginMaking("a cup", "Cup");
    await vi.advanceTimersByTimeAsync(5000);
    expect(site.held).toBe(0);
  });
});
