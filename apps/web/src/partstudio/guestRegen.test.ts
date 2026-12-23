/** Solids asked for before the design's page is open (regenAhead): used once, by that design only, and never relied on. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Document } from "../doc/types";
import { guestRegen, regenAhead } from "./guestRegen";

const doc = (id: string, name = "a") => ({ id, name, units: "mm", tabs: { ps1: { id: "ps1", name: "Component 1", order: "V", kind: { type: "part_studio", variables: {}, features: {} } } } }) as unknown as Document;
const same = (d: Document) => d.id === "one";
const answer = () => new Response(JSON.stringify({ status: "ok", bodies: [], features: {}, planes: {} }), { headers: { "content-type": "application/json" } });
const asks = (f: () => Promise<Response>) => {
  const spy = vi.fn(f);
  vi.stubGlobal("fetch", spy);
  return spy;
};
afterEach(() => vi.unstubAllGlobals());

describe("a rebuild asked for ahead", () => {
  it("is the answer to that design's first rebuild, and to nothing else", async () => {
    const fetch = asks(async () => answer());
    regenAhead(doc("one"), "ps1", same);
    expect(fetch).toHaveBeenCalledTimes(1);
    await guestRegen().regen(doc("other"), "ps1");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect((await guestRegen().regen(doc("one"), "ps1")).bodies).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
    await guestRegen().regen(doc("one"), "ps1");
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("is not taken by a draft, and one that failed is asked again", async () => {
    let n = 0;
    const fetch = asks(async () => (n++ ? answer() : new Response("{}", { status: 429 })));
    regenAhead(doc("one"), "ps1", same);
    await guestRegen().regen(doc("one"), "ps1", null, null, { preview: [{ op: "delete_feature", tab: "ps1", feature: "x" }] } as never);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect((await guestRegen().regen(doc("one"), "ps1")).bodies).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
