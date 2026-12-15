import { describe, expect, it } from "vitest";
import { planBodies, sameGeometry, samePlacement } from "./bodyReuse";
import type { ViewBody } from "./types";

const body = (id: string, hash?: string, extra: Partial<ViewBody> = {}): ViewBody => ({
  id,
  hash,
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  indices: new Uint32Array([0, 1, 2]),
  edges: [],
  faces: [],
  ...extra,
});
const held = (...bodies: ViewBody[]) => new Map(bodies.map((b) => [b.id, { body: b }]));

describe("sameGeometry", () => {
  it("holds for the very same arrays", () => {
    const a = body("a");
    expect(sameGeometry(a, { ...a, name: "renamed" })).toBe(true);
  });

  it("holds for new arrays with an equal hash", () => {
    expect(sameGeometry(body("a", "00000000000000aa"), body("a", "00000000000000aa"))).toBe(true);
  });

  it("fails for new arrays without a hash, an empty one, or a different one", () => {
    expect(sameGeometry(body("a"), body("a"))).toBe(false);
    expect(sameGeometry(body("a", ""), body("a", ""))).toBe(false);
    expect(sameGeometry(body("a", "00000000000000aa"), body("a", "00000000000000bb"))).toBe(false);
    expect(sameGeometry(body("a", "00000000000000aa"), body("a"))).toBe(false);
  });
});

describe("planBodies", () => {
  it("keeps unchanged bodies, rebuilds a changed one, drops a gone one", () => {
    const a = body("a", "1");
    const b = body("b", "2");
    const c = body("c", "3");
    const b2 = body("b", "4");
    const a2 = body("a", "1"); // decoded again: new arrays, same hash
    const plan = planBodies(held(a, b, c), [a2, b2]);
    expect(plan.keep).toEqual([a2]);
    expect(plan.make).toEqual([b2]);
    expect(plan.drop.sort()).toEqual(["b", "c"]);
    expect(plan.sceneChanged).toBe(true);
  });

  it("changes nothing the shadow and occlusion depend on when every body came back unchanged", () => {
    const a = body("a", "1");
    const b = body("b");
    const plan = planBodies(held(a, b), [{ ...a, name: "Bracket", appearance: undefined }, b]);
    expect(plan.make).toEqual([]);
    expect(plan.drop).toEqual([]);
    expect(plan.sceneChanged).toBe(false);
  });

  it("counts a moved or newly ghosted body as a scene change, keeping its objects", () => {
    const a = body("a", "1", { matrix: new Float32Array(16).fill(1) });
    const moved = { ...a, matrix: new Float32Array(16).fill(2) };
    expect(planBodies(held(a), [moved])).toMatchObject({ keep: [moved], sceneChanged: true });
    expect(planBodies(held(a), [{ ...a, matrix: new Float32Array(16).fill(1) }]).sceneChanged).toBe(false);
    expect(planBodies(held(a), [{ ...a, ghost: true }]).sceneChanged).toBe(true);
  });

  it("builds every body on the first draw", () => {
    const plan = planBodies(new Map(), [body("a", "1")]);
    expect(plan.make).toHaveLength(1);
    expect(plan.sceneChanged).toBe(true);
  });
});

describe("samePlacement", () => {
  it("compares values, not arrays", () => {
    expect(samePlacement(undefined, undefined)).toBe(true);
    expect(samePlacement(new Float32Array([1, 2]), new Float32Array([1, 2]))).toBe(true);
    expect(samePlacement(new Float32Array([1, 2]), undefined)).toBe(false);
    expect(samePlacement(new Float32Array([1, 2]), new Float32Array([1, 3]))).toBe(false);
  });
});
