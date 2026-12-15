import { describe, expect, it } from "vitest";
import { snapConnector } from "../mateFrame";
import { attachOf, frameMoved, keepConnector, movedConnectors, resolveAttach, type AttachedConnector } from "./connectorAttach";

/** A plate's top face at height h with a Ø6 hole at (x, 0): the face and the hole's circular edge. */
function plate(h: number, x: number) {
  const circle: number[] = [];
  for (let k = 0; k <= 32; k++) {
    const t = (k / 32) * Math.PI * 2;
    circle.push(x + 3 * Math.cos(t), 3 * Math.sin(t), h);
  }
  return {
    faceInfo: [{ ref: "face:top", start: 0, count: 0, type: "plane", origin: [0, 0, h] as [number, number, number], normal: [0, 0, 1] as [number, number, number] }],
    edges: [{ ref: "edge:top|hole", points: new Float32Array(circle) }],
  };
}
const conn = (extra: Partial<AttachedConnector>): AttachedConnector => ({ id: "c", instance: "i", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1], ...extra });

describe("connectors attached to geometry", () => {
  it("finds a circle-centre snap again after the hole moves", () => {
    const before = plate(10, 20);
    const s = snapConnector(before.faceInfo[0], before.edges, [20.5, 0, 10], 5)!;
    expect(s.snap).toBe("circle");
    expect(s.edge).toBe("edge:top|hole");
    const c = conn({ origin: s.frame.origin, attach: attachOf("face:top", s, false) });
    const after = resolveAttach(c, plate(15, 50));
    expect(after.state).toBe("ok");
    if (after.state !== "ok") return;
    expect(after.frame.origin[0]).toBeCloseTo(50, 3);
    expect(after.frame.origin[2]).toBeCloseTo(15, 3);
    expect(frameMoved(c, after.frame)).toBe(true);
  });

  it("keeps the flip and reports a lost face", () => {
    const c = conn({ attach: { ref: "face:top", flip: true } });
    const r = resolveAttach(c, plate(10, 20));
    expect(r.state === "ok" && r.frame.z[2]).toBe(-1);
    expect(resolveAttach(conn({ attach: { ref: "face:gone" } }), plate(10, 20)).state).toBe("lost");
    expect(resolveAttach(conn({}), plate(10, 20)).state).toBe("unattached");
  });

  it("keeps an MCP connector's offset and flip along with its face", () => {
    const r = resolveAttach(conn({ attach: { ref: "face:top", flip: true, offset: [0, 0, 5] } }), plate(15, 50));
    expect(r.state).toBe("ok");
    if (r.state === "ok") {
      expect(r.frame.origin[2]).toBeCloseTo(20, 6);
      expect(r.frame.z[2]).toBe(-1);
    }
  });

  it("resolves a bare ref from the MCP tools with the stored Z's direction", () => {
    const r = resolveAttach(conn({ ref: "edge:top|hole", z_axis: [0, 0, -1] }), plate(10, 20));
    expect(r.state).toBe("ok");
    if (r.state === "ok") {
      expect(r.frame.origin[0]).toBeCloseTo(20, 3);
      expect(r.frame.z[2]).toBeCloseTo(-1, 6);
    }
  });
});

describe("F22: connectors follow a deeper extrude", () => {
  // A box of height h: top face up at z = h, bottom face down at z = 0, as the regen reports them.
  const box = (h: number) => ({
    faceInfo: [
      { ref: "face:Extrude.top", start: 0, count: 0, type: "plane", origin: [0, 0, h] as [number, number, number], normal: [0, 0, 1] as [number, number, number] },
      { ref: "face:Extrude.bottom", start: 0, count: 0, type: "plane", origin: [0, 0, 0] as [number, number, number], normal: [0, 0, -1] as [number, number, number] },
    ],
    edges: [],
  });
  it("moves a top-face connector with the face and keeps a second pick's reversed Z on any face", () => {
    // Connector A on Part 1's top; connector B (a second pick, Z reversed) on the copy's top, as the datatabs flow makes them.
    const a = resolveAttach(conn({ origin: [0, 0, 10], attach: { ref: "face:Extrude.top" } }), box(20));
    const b = resolveAttach(conn({ origin: [0, 0, 10], z_axis: [0, 0, -1], attach: { ref: "face:Extrude.top", flip: true } }), box(20));
    expect(a.state === "ok" && a.frame.origin[2]).toBe(20);
    expect(a.state === "ok" && a.frame.z[2]).toBe(1);
    expect(b.state === "ok" && b.frame.origin[2]).toBe(20);
    expect(b.state === "ok" && b.frame.z[2]).toBe(-1);
    const c = resolveAttach(conn({ z_axis: [0, 0, 1], attach: { ref: "face:Extrude.bottom", flip: true } }), box(20));
    expect(c.state === "ok" && [c.frame.origin[2], c.frame.z[2]]).toEqual([0, 1]);
  });
  it("falls back to the stored frame only while the part's geometry is not there", () => {
    expect(resolveAttach(conn({ attach: { ref: "face:Extrude.top" } }), undefined).state).toBe("lost");
  });
});

describe("writing found connectors back", () => {
  // What the session does on every op: the whole document comes back as new objects.
  const reparsed = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

  it("writes nothing after an op that left the connectors where they were", () => {
    const stored = { c: conn({ attach: { ref: "face:top" } }) };
    const resolved = { c: keepConnector(undefined, stored.c) };
    // Someone edits something else: same values, new objects.
    const after = reparsed(stored);
    const again = { c: keepConnector(resolved.c, after.c) };
    expect(again.c).toBe(resolved.c);
    expect(movedConnectors(again, after)).toEqual([]);
  });

  it("writes a moved connector once: the write itself does not call it moved again", () => {
    const stored = { c: conn({ attach: { ref: "face:top" } }) };
    const found = { ...stored.c, origin: [0, 0, 5] as [number, number, number] };
    const resolved = { c: keepConnector(undefined, found) };
    expect(movedConnectors(resolved, stored)).toEqual([found]);
    const written = reparsed({ c: found });
    const again = { c: keepConnector(resolved.c, written.c) };
    expect(movedConnectors(again, written)).toEqual([]);
  });

  it("does not keep an object whose name or attachment the document changed", () => {
    const before = conn({ attach: { ref: "face:top" } });
    const renamed = { ...reparsed(before), name: "Hinge", attach: { ref: "face:side" } };
    expect(keepConnector(before, renamed)).toBe(renamed);
  });
});
