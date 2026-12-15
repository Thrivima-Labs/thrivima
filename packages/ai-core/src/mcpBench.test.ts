import { describe, expect, it } from "vitest";
import { findEdges } from "./geometry";
import { CONSTRAINT_SCHEMA, ENTITY_SCHEMA, OPERATION_SCHEMA, schemaSummary } from "./sketch";
import type { BodyView } from "./types";

// Fixes from the MCP benchmark (tools/mcp-bench): what blind agents tripped on.

describe("find_edges leaves the seams of closed surfaces out", () => {
  const line = (z0: number, x: number) => [x, 0, z0, x, 0, z0 + 8];
  const body = {
    id: "b",
    edges: [
      { ref: "edge:b.side.r_left|b.side.r_top", points: line(0, 0) },
      // A hole wall's own seam: one face on both sides, a straight line along Z like the corners.
      { ref: "edge:b.side.h1", points: line(0, 30) },
    ],
  } as unknown as BodyView;

  it("by default", () => {
    expect(findEdges([body], { along: "z", shape: "line" }).map((e) => e.ref)).toEqual(["edge:b.side.r_left|b.side.r_top"]);
  });

  it("and marks them when asked for", () => {
    const all = findEdges([body], { along: "z", seams: true });
    expect(all).toHaveLength(2);
    expect(all.find((e) => e.ref === "edge:b.side.h1")?.seam).toBe(true);
  });
});

describe("sketch_vocabulary summary", () => {
  it("has one line per shape, operation and constraint, with required and optional fields", () => {
    const shapes = schemaSummary(ENTITY_SCHEMA);
    expect(shapes.length).toBe((ENTITY_SCHEMA.anyOf as unknown[]).length);
    expect(shapes.find((l) => l.startsWith("polyline:"))).toMatch(/^polyline: points \[closed\]/);
    expect(shapes.find((l) => l.startsWith("circle:"))).toMatch(/^circle: center \[diameter, radius\]/);
    expect(schemaSummary(OPERATION_SCHEMA).length).toBe((OPERATION_SCHEMA.anyOf as unknown[]).length);
    expect(schemaSummary(CONSTRAINT_SCHEMA).some((l) => l.startsWith("distance | horizontal_distance | vertical_distance: a, b, value"))).toBe(true);
  });

  it("is a small fraction of the schema an agent would otherwise read", () => {
    const summary = JSON.stringify([schemaSummary(ENTITY_SCHEMA), schemaSummary(OPERATION_SCHEMA), schemaSummary(CONSTRAINT_SCHEMA)]).length;
    const schema = JSON.stringify([ENTITY_SCHEMA, OPERATION_SCHEMA, CONSTRAINT_SCHEMA]).length;
    expect(summary).toBeLessThan(schema / 3);
  });
});
