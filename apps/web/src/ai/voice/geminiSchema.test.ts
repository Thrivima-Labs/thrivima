import { beforeAll, describe, expect, it } from "vitest";
import { fakeStudio, loadWasm } from "../agent/fakeStudio";
import { partStudioWorkspace } from "../agent/loop";
import { toDeclaration, toGeminiSchema, type GeminiSchema } from "./geminiSchema";
import { voiceTool } from "./voiceSession";

beforeAll(loadWasm);

/** The keywords Gemini's function-declaration schema accepts. */
const ALLOWED = new Set(["type", "description", "nullable", "enum", "properties", "required", "items", "minItems", "maxItems", "minimum", "maximum", "minLength", "pattern", "anyOf"]);

function badKeys(s: GeminiSchema, path: string, out: string[]) {
  for (const k of Object.keys(s)) if (!ALLOWED.has(k)) out.push(`${path}.${k}`);
  if (s.type && !["STRING", "NUMBER", "INTEGER", "BOOLEAN", "ARRAY", "OBJECT"].includes(s.type)) out.push(`${path}.type=${s.type}`);
  for (const [k, v] of Object.entries(s.properties ?? {})) badKeys(v, `${path}.${k}`, out);
  if (s.items) badKeys(s.items, `${path}[]`, out);
  s.anyOf?.forEach((a, i) => badKeys(a, `${path}|${i}`, out));
  if (s.required) for (const r of s.required) if (!s.properties?.[r]) out.push(`${path}.required:${r}`);
}

describe("toGeminiSchema", () => {
  it("drops additionalProperties and upper-cases types", () => {
    expect(toGeminiSchema({ type: "object", properties: { depth: { type: "number", minimum: 0 } }, required: ["depth"], additionalProperties: false })).toEqual({
      type: "OBJECT",
      properties: { depth: { type: "NUMBER", minimum: 0 } },
      required: ["depth"],
    });
  });

  it("turns a type list into anyOf, and null into nullable", () => {
    expect(toGeminiSchema({ type: ["number", "string"], description: "A length or an expression" })).toEqual({
      description: "A length or an expression",
      anyOf: [{ type: "NUMBER" }, { type: "STRING" }],
    });
    expect(toGeminiSchema({ type: ["string", "null"] })).toEqual({ type: "STRING", nullable: true });
  });

  it("reads oneOf as anyOf and keeps a single alternative flat", () => {
    expect(toGeminiSchema({ oneOf: [{ type: "string" }, { type: "integer" }] })).toEqual({ anyOf: [{ type: "STRING" }, { type: "INTEGER" }] });
    expect(toGeminiSchema({ anyOf: [{ type: "boolean" }, { type: "null" }] })).toEqual({ type: "BOOLEAN", nullable: true });
  });

  it("keeps string enums and consts, and says the rest in words", () => {
    expect(toGeminiSchema({ type: "string", enum: ["blind", "through_all"] })).toEqual({ type: "STRING", enum: ["blind", "through_all"] });
    expect(toGeminiSchema({ const: "rectangle" })).toEqual({ type: "STRING", enum: ["rectangle"] });
    expect(toGeminiSchema({ type: "integer", enum: [1, 2], description: "Count" })).toEqual({ type: "INTEGER", description: "Count (one of 1, 2)" });
    expect(toGeminiSchema({ type: "number", unit: "mm" })).toEqual({ type: "NUMBER", description: "unit: mm" });
  });

  it("leaves out an empty parameter object", () => {
    expect(toDeclaration({ name: "list_features", description: "d", parameters: { type: "object", properties: {}, additionalProperties: false } })).toEqual({ name: "list_features", description: "d", behavior: "BLOCKING" });
  });

  it("converts every tool voice offers into the subset Gemini accepts", async () => {
    const ws = await partStudioWorkspace(fakeStudio({ kernel: true }).host, { allowDestructive: () => false });
    const fns = ws.toolset.functions.map((f) => f.function).filter((f) => voiceTool(f.name));
    ws.rollback();
    expect(fns.length).toBeGreaterThan(10);
    expect(fns.map((f) => f.name)).toEqual(expect.arrayContaining(["create_sketch", "add_extrude", "list_features", "set_variable"]));
    const bad: string[] = [];
    for (const f of fns) {
      const d = toDeclaration(f);
      if (d.name.length > 128) bad.push(`${d.name}: name too long`);
      if (d.parameters) badKeys(d.parameters, d.name, bad);
    }
    expect(bad).toEqual([]);
  });
});
