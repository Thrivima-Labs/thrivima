import { describe, expect, it } from "vitest";
import { didYouMean, formatIssues, validate, type JsonSchema } from "./schema";

const schema: JsonSchema = {
  type: "object",
  properties: {
    depth: { type: ["number", "string"], description: "Depth" },
    end: { type: "string", enum: ["blind", "through_all", "symmetric"] },
    profiles: { type: "array", items: { type: "string" }, minItems: 1 },
    count: { type: "integer", minimum: 1 },
    nested: { type: "object", properties: { at: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 } }, required: ["at"], additionalProperties: false },
  },
  required: ["profiles"],
  additionalProperties: false,
};

describe("validate", () => {
  it("accepts valid arguments", () => {
    expect(validate(schema, { profiles: ["region:s:a"], depth: "10 mm", end: "blind", count: 3 })).toEqual([]);
  });

  it("names the path and what was expected", () => {
    const issues = validate(schema, { profiles: [], depth: true, count: 1.5 });
    expect(issues.map((i) => i.path)).toEqual(["profiles", "depth", "count"]);
    expect(issues[0].message).toMatch(/at least 1 item/);
    expect(issues[1].message).toMatch(/expected a number or a string.*got true/);
    expect(issues[2].message).toMatch(/whole number/);
  });

  it("suggests the enum value and key a model probably meant", () => {
    const issues = validate(schema, { profiles: ["x"], end: "through-all", dpeth: 3 });
    expect(issues[0].message).toMatch(/did you mean "through_all"/);
    expect(issues[1]).toMatchObject({ path: "dpeth" });
    expect(issues[1].message).toMatch(/did you mean "depth"/);
  });

  it("reports required and nested problems with full paths", () => {
    const issues = validate(schema, { nested: { at: [1] } });
    expect(issues).toEqual([
      { path: "profiles", message: "is required" },
      { path: "nested.at", message: "needs at least 2 items; got 1" },
    ]);
  });

  it("explains anyOf failures by the closest alternative", () => {
    const s: JsonSchema = {
      type: "array",
      items: {
        anyOf: [
          { type: "object", properties: { type: { const: "circle" }, diameter: { type: "number" } }, required: ["type", "diameter"], additionalProperties: false },
          { type: "object", properties: { type: { const: "point" }, at: { type: "array" } }, required: ["type", "at"], additionalProperties: false },
        ],
      },
    };
    const issues = validate(s, [{ type: "circle", diameter: "big" }]);
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toBe("[0].diameter");
  });

  it("formats issues as an actionable message", () => {
    const text = formatIssues([{ path: "depth", message: "bad" }], "Extrude was not added");
    expect(text).toBe("Extrude was not added. Nothing was changed. Fix these and call again:\n- depth: bad");
  });

  it("finds near misses only", () => {
    expect(didYouMean("extrud", ["extrude", "revolve"])).toBe("extrude");
    expect(didYouMean("banana", ["extrude", "revolve"])).toBeNull();
  });
});
