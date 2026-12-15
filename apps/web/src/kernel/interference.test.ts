import { describe, expect, it } from "vitest";
import { checkRequest, planUploads, type InterferenceMesh } from "./interference";

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mesh = (id: string, geometry: string, indices: Uint32Array | null = new Uint32Array([0, 1, 2])): InterferenceMesh => ({
  id,
  geometry,
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  indices,
  transform: I,
});

describe("planUploads", () => {
  it("sends each key once, as copies, and soups as empty indices", () => {
    const a = mesh("a", "g1");
    const ups = planUploads([a, mesh("b", "g1"), mesh("c", "g2", null), mesh("d", "seen")], new Set(["seen"]));
    expect(ups.map((u) => u.key)).toEqual(["g1", "g2"]);
    expect(ups[0].positions).toEqual(a.positions);
    expect(ups[0].positions.buffer).not.toBe(a.positions.buffer);
    expect(ups[0].indices.buffer).not.toBe(a.indices!.buffer);
    expect(ups[1].indices.length).toBe(0);
  });
  it("copies only a subarray view, not its whole buffer", () => {
    const big = new Float32Array(30);
    const m = { ...mesh("a", "g"), positions: big.subarray(3, 12) };
    expect(planUploads([m], new Set())[0].positions.buffer.byteLength).toBe(9 * 4);
  });
});

describe("checkRequest", () => {
  it("carries ids, keys, transforms and options", () => {
    const r = JSON.parse(checkRequest([mesh("a", "g1")], { contacts: 0.2, pairs: [["a", "b"]], tolerance: 0.05 }));
    expect(r).toEqual({ instances: [{ id: "a", geometry: "g1", transform: I }], clashes: true, contacts: 0.2, options: { tolerance: 0.05 }, pairs: [["a", "b"]] });
    expect(JSON.parse(checkRequest([], { clashes: false }))).toEqual({ instances: [], clashes: false, options: {} });
  });
  it("rejects a malformed transform", () => {
    expect(() => checkRequest([{ ...mesh("a", "g"), transform: [1, 2, 3] }])).toThrow(/16 numbers/);
  });
});
