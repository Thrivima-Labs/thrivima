import { describe, expect, it } from "vitest";
import type { GeminiFunctionDeclaration } from "./geminiSchema";
import { compactDeclaration, everydaySketch, gist, schemaResult, SCHEMA_TOOL, tierTools, unwrapUse, USE_TOOL, VOICE_CORE } from "./toolTiers";

const decl = (name: string, size = 10): GeminiFunctionDeclaration => ({
  name,
  description: `Does ${name}. ${"x".repeat(size)}`,
  parameters: { type: "OBJECT", properties: { a: { type: "NUMBER" } } },
  behavior: "BLOCKING",
});

describe("tool tiers", () => {
  it("small toolsets are declared whole", () => {
    const all = [decl("add_extrude"), decl("add_spring")];
    expect(tierTools(all)).toMatchObject({ declared: all, catalogue: "" });
  });

  it("big toolsets declare the core in full and list the rest by name", () => {
    const all = [decl("add_extrude", 50_000), decl("add_spring", 50_000), decl("add_wrap")];
    const t = tierTools(all);
    expect(t.declared.map((d) => d.name)).toEqual(["add_extrude", SCHEMA_TOOL, USE_TOOL]);
    expect([...t.more.keys()]).toEqual(["add_spring", "add_wrap"]);
    expect(t.catalogue).toContain("- add_spring: Does add_spring");
    // Asked for everything (comparisons), everything is declared.
    expect(tierTools(all, { full: true }).declared).toBe(all);
  });

  it("tool_schema gives the exact declaration, or says what was meant", () => {
    const more = new Map([["add_spring", decl("add_spring")]]);
    const r = schemaResult(more, new Set(["add_extrude"]), { names: ["add_spring", "add_extrude", "spring_thing"] });
    expect(r.ok).toBe(true);
    expect(r.tools).toEqual([{ name: "add_spring", description: decl("add_spring").description, parameters: decl("add_spring").parameters }]);
    expect(String(r.notes)).toMatch(/add_extrude is declared already/);
    expect(schemaResult(more, new Set(), { names: ["spring"] })).toMatchObject({ ok: false });
    expect(String(schemaResult(more, new Set(), { names: ["spring"] }).error)).toMatch(/Did you mean add_spring/);
  });

  it("use_tool unwraps to the call it stands for", () => {
    expect(unwrapUse({ name: "add_spring", arguments: '{"turns": 6}' })).toEqual({ name: "add_spring", args: { turns: 6 } });
    expect(unwrapUse({ name: "add_spring", arguments: { turns: 6 } })).toEqual({ name: "add_spring", args: { turns: 6 } });
    expect(unwrapUse({ name: "add_spring", arguments: "{oops" })).toHaveProperty("error");
    expect(unwrapUse({ name: "add_spring", arguments: "[1]" })).toHaveProperty("error");
    expect(unwrapUse({ name: USE_TOOL, arguments: "{}" })).toHaveProperty("error");
  });

  it("gists are one short sentence", () => {
    expect(gist("Add a helical spring. Pitch, turns and ends.")).toBe("Add a helical spring");
    expect(gist("x".repeat(200)).length).toBeLessThanOrEqual(90);
    expect(VOICE_CORE.has("create_sketch")).toBe(true);
  });
});

describe("compression", () => {
  const point = { type: "ARRAY", items: { type: "NUMBER" }, description: "[x, y] on the sketch plane, in the document unit" };
  const shape = (kind: string, extra: Record<string, unknown> = {}) => ({ type: "OBJECT", properties: { type: { type: "STRING", enum: [kind] }, at: point, ...extra } });
  const sketch: GeminiFunctionDeclaration = {
    name: "create_sketch",
    description: "Create a sketch.",
    behavior: "BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        entities: { type: "ARRAY", items: { anyOf: [shape("circle", { center: point }), shape("rectangle", { corner: point }), shape("airfoil"), shape("ellipse")] } },
        operations: { type: "ARRAY", items: { anyOf: [shape("linear_pattern"), shape("trim")] } },
        constraints: { type: "ARRAY", items: { type: "OBJECT" } },
      },
      required: ["entities"],
    },
  } as GeminiFunctionDeclaration;

  it("says a repeated field description once, naming every field it applies to", () => {
    const c = compactDeclaration(sketch);
    expect(JSON.stringify(c.parameters)).not.toContain("[x, y] on the sketch plane");
    expect(c.description).toContain("- at, center, corner: [x, y] on the sketch plane, in the document unit");
    // The schema itself is untouched apart from those descriptions.
    expect(JSON.stringify(c.parameters).replace(/,?"description":"[^"]*"/g, "")).toBe(JSON.stringify(sketch.parameters).replace(/,?"description":"[^"]*"/g, ""));
    expect(compactDeclaration(decl("add_spring"))).toEqual(decl("add_spring"));
  });

  it("declares the everyday sketch shapes, a strict subset, and points to the full schema", () => {
    const e = everydaySketch(sketch);
    const kinds = (list: unknown) => ((list as { items: { anyOf: { properties: { type: { enum: string[] } } }[] } }).items.anyOf).map((v) => v.properties.type.enum[0]);
    expect(kinds(e.parameters!.properties!.entities)).toEqual(["circle", "rectangle"]);
    expect(kinds(e.parameters!.properties!.operations)).toEqual(["linear_pattern"]);
    expect(e.parameters!.properties!.constraints).toBeUndefined();
    expect(e.description).toMatch(/tool_schema with \["create_sketch"\]/);
    // The original is not changed.
    expect(kinds(sketch.parameters!.properties!.entities)).toHaveLength(4);
  });

  it("tool_schema gives the full create_sketch while the everyday one is declared", () => {
    const t = tierTools([{ ...sketch, description: "x".repeat(90_000) }, decl("add_spring")]);
    expect(t.declared.map((d) => d.name)).toEqual(["create_sketch", SCHEMA_TOOL, USE_TOOL]);
    const r = schemaResult(t.more, new Set(t.declared.map((d) => d.name)), { names: ["create_sketch"] });
    expect(JSON.stringify(r.tools)).toContain("airfoil");
    expect(t.catalogue).not.toContain("- create_sketch");
  });
});
