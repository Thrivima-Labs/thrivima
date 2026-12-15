import { describe, expect, it } from "vitest";
import { hashText, kindSignature, staleSources, wantKey } from "./sourceLoad";

describe("assembly source loading", () => {
  it("signs a Component's geometry, not its part names, materials or colours", () => {
    const cache = new WeakMap<object, string>();
    const base = { type: "part_studio", features: [{ id: "f1", kind: "extrude", depth: 10 }] };
    const named = { ...base, collections: { parts: { p1: { name: "Bracket", material: "Steel", color: [1, 0, 0] } } } };
    const deeper = { ...base, features: [{ id: "f1", kind: "extrude", depth: 12 }] };
    expect(kindSignature(named, cache)).toBe(kindSignature(base, cache));
    expect(kindSignature(deeper, cache)).not.toBe(kindSignature(base, cache));
  });

  it("stringifies a tab kind once while the session keeps the same object", () => {
    const cache = new WeakMap<object, string>();
    let reads = 0;
    const kind = { type: "part_studio", get features() { reads++; return []; } };
    kindSignature(kind, cache);
    kindSignature(kind, cache);
    expect(reads).toBe(1);
  });

  it("asks again only for the sources whose signature changed", () => {
    const keys = ["a", "b", "c"];
    const asked = new Map([["a", "1"], ["b", "1"], ["c", "1"]]);
    const want = new Map([["a", "1"], ["b", "2"], ["c", "1"]]);
    expect(staleSources(keys, want, asked)).toEqual(["b"]);
    // Never asked: wanted.
    expect(staleSources(["d"], new Map([["d", "1"]]), asked)).toEqual(["d"]);
    // No longer in the assembly: nothing to ask.
    expect(staleSources(["e"], new Map(), asked)).toEqual([]);
  });

  it("gives the whole set one key that moves with any source", () => {
    const a = wantKey(new Map([["a", "1"], ["b", "1"]]));
    expect(wantKey(new Map([["a", "1"], ["b", "1"]]))).toBe(a);
    expect(wantKey(new Map([["a", "1"], ["b", "2"]]))).not.toBe(a);
  });

  it("hashes long text to short, distinct tokens", () => {
    const long = JSON.stringify({ features: Array.from({ length: 2000 }, (_, i) => ({ id: `f${i}`, depth: i })) });
    expect(hashText(long).length).toBeLessThan(16);
    expect(hashText(long)).not.toBe(hashText(long.replace("f1999", "f1998")));
    expect(hashText("ab")).not.toBe(hashText("ba"));
  });
});
