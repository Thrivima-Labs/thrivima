/** Parts of the app on a line that comes and goes: asked for until they are here, and one reload where they are gone. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const lost = () => new TypeError("Failed to fetch dynamically imported module: https://x/assets/a.js");
const page = (entry: string) => `<html><script type="module" crossorigin src="/assets/${entry}.js"></script></html>`;

let net: { online: boolean; site: () => Promise<Response>; reloads: number; asked: number };
let events: EventTarget;
let store: Map<string, string>;
let parts: typeof import("./parts");
const online = (on: boolean) => ((net.online = on), events.dispatchEvent(new Event(on ? "online" : "offline")));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  events = new EventTarget();
  store = new Map();
  net = { online: true, site: async () => new Response(page("one")), reloads: 0, asked: 0 };
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  vi.stubGlobal("removeEventListener", events.removeEventListener.bind(events));
  vi.stubGlobal("navigator", { get onLine() { return net.online; } });
  vi.stubGlobal("document", { addEventListener: () => undefined, querySelector: () => ({ getAttribute: () => "/assets/one.js" }) });
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  vi.stubGlobal("location", { reload: () => void net.reloads++ });
  vi.stubGlobal("fetch", () => (net.asked++, net.site()));
  parts = await import("./parts");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a part of the app", () => {
  it("is asked for again after a hiccup, and nobody hears of it", async () => {
    const load = vi.fn().mockRejectedValueOnce(lost()).mockResolvedValue("here");
    const seen: boolean[] = [];
    parts.watchLine(() => seen.push(parts.partsHeldUp()));
    const p = parts.part(load)();
    await vi.advanceTimersByTimeAsync(400);
    await expect(p).resolves.toBe("here");
    expect([load.mock.calls.length, net.asked, seen]).toEqual([2, 0, []]);
  });

  it("waits without internet for as long as it takes, says so, and comes at once when the line is back", async () => {
    online(false);
    const load = vi.fn(async () => (net.online ? "here" : Promise.reject(lost())));
    const p = parts.part(load)();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect([parts.partsHeldUp(), parts.lineLost(), net.asked, net.reloads]).toEqual([true, true, 0, 0]);
    online(true);
    await vi.advanceTimersByTimeAsync(0);
    await expect(p).resolves.toBe("here");
    expect(parts.lineLost()).toBe(false);
  });

  it("goes on by itself where the phone says it is online and nothing gets through", async () => {
    let through = false;
    net.site = async () => Promise.reject(new TypeError("Failed to fetch"));
    const p = parts.part(async () => (through ? "here" : Promise.reject(lost())))();
    await vi.advanceTimersByTimeAsync(120_000);
    expect([parts.partsHeldUp(), net.reloads]).toEqual([true, 0]);
    // A hotel's sign-in page is no new version.
    net.site = async () => new Response("<html>Welcome to our Wi-Fi</html>");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(net.reloads).toBe(0);
    through = true;
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(p).resolves.toBe("here");
  });

  it("reloads the page once where a new version is out, and fails if that did not help", async () => {
    net.site = async () => new Response(page("two"));
    const said = vi.fn();
    void parts.part(() => Promise.reject(lost()))().catch(said);
    await vi.advanceTimersByTimeAsync(60_000);
    expect([net.reloads, said.mock.calls.length]).toEqual([1, 0]);
    const again = expect(parts.part(() => Promise.reject(lost()))()).rejects.toThrow("dynamically imported");
    await vi.advanceTimersByTimeAsync(60_000);
    await again;
    expect([net.reloads, parts.partsHeldUp()]).toEqual([1, true]);
  });

  it("tries a fresh page where this version is there and the part still does not come", async () => {
    void parts.part(() => Promise.reject(lost()))().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(4000);
    expect(net.reloads).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(net.reloads).toBe(1);
  });

  it("never reloads for what nobody waits for yet", async () => {
    net.site = async () => new Response(page("two"));
    const p = expect(parts.part(() => Promise.reject(lost()), { ahead: true })()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(2000);
    await p;
    expect([net.reloads, parts.partsHeldUp()]).toEqual([0, false]);
  });

  it("says a fault of its own at once, and is one download for all who ask", async () => {
    const broken = vi.fn(() => Promise.reject(new TypeError("x is not a function")));
    await expect(parts.part(broken)()).rejects.toThrow("not a function");
    expect(broken).toHaveBeenCalledOnce();
    const load = vi.fn(async () => "here");
    const get = parts.part(load);
    await Promise.all([get(), get()]);
    expect(load).toHaveBeenCalledOnce();
  });
});
