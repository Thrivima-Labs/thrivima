/**
 * The Assistant's tool tiers: what a request declares (the common tools,
 * compacted), that every tool stays reachable, and that tool_schema /
 * use_tool run listed tools through the same checked path in the real loop.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { fakeStudio, loadWasm } from "./fakeStudio";
import { runAgent } from "./loop";
import type { ChatModel, ChatRequest } from "./llm";
import { scriptedModel, type ScriptTurn } from "./scripted";
import { ASSISTANT_CORE, dispatch, SCHEMA_TOOL, signature, tierAgentTools, USE_TOOL, withSchemaOnMisfit, type FunctionTool } from "./tiers";
import { AgentTransaction } from "./transaction";
import { buildToolset } from "./toolset";

beforeAll(loadWasm);

const realTools = () => buildToolset(new AgentTransaction(fakeStudio().host)).functions as FunctionTool[];
const kinds = (list: unknown, key: "entities" | "add_entities" = "entities") =>
  ((list as { properties: Record<string, { items: { anyOf: { properties: { type: { const?: string } } }[] } }> }).properties[key].items.anyOf).map((v) => v.properties.type.const);

/** The scripted model, remembering what each step was sent. */
function recording(turns: ScriptTurn[]): { model: ChatModel; sent: ChatRequest[] } {
  const inner = scriptedModel(turns);
  const sent: ChatRequest[] = [];
  return { sent, model: (req) => (sent.push({ ...req, messages: [...req.messages] }), inner(req)) };
}

describe("what a request declares", () => {
  it("the common tools in full, compacted, and every other tool one line away: about a quarter of the old size", () => {
    const all = realTools();
    const t = tierAgentTools(all);
    const names = t.tools.map((f) => f.function.name);
    expect(names).toContain(SCHEMA_TOOL);
    expect(names).toContain(USE_TOOL);
    expect(names.length).toBeLessThanOrEqual(ASSISTANT_CORE.size + 2);
    // Nothing is lost: each tool is declared, or listed with its full declaration kept for tool_schema.
    for (const f of all) expect(t.declared.has(f.function.name) || t.more.has(f.function.name)).toBe(true);
    for (const n of t.more.keys()) if (!t.declared.has(n)) expect(t.catalogue).toContain(`- ${n}(`);
    const before = JSON.stringify(all).length;
    const after = JSON.stringify(t.tools).length + t.catalogue.length;
    expect(after / before).toBeLessThan(0.3);
    // The same list on every step and every request, so providers can cache it.
    expect(JSON.stringify(tierAgentTools(realTools()).tools)).toBe(JSON.stringify(t.tools));
  });

  it("declares the sketch tools in their everyday form, keeps constraints, and keeps the full forms for tool_schema", () => {
    const t = tierAgentTools(realTools());
    const cs = t.tools.find((f) => f.function.name === "create_sketch")!.function;
    const full = t.more.get("create_sketch")!;
    expect(kinds(cs.parameters)).toEqual(expect.arrayContaining(["circle", "rectangle", "slot", "bolt_circle"]));
    expect(kinds(cs.parameters)).not.toContain("spline");
    expect(kinds(full.parameters)).toContain("spline");
    expect((cs.parameters as { properties: Record<string, unknown> }).properties.constraints).toBeDefined();
    expect(cs.description).toMatch(/tool_schema with \["create_sketch"\]/);
    const es = t.tools.find((f) => f.function.name === "edit_sketch")!.function;
    expect(kinds(es.parameters, "add_entities")).not.toContain("spline");
    expect(kinds(t.more.get("edit_sketch")!.parameters, "add_entities")).toContain("spline");
  });

  it("a small toolset is declared whole, and allTools declares everything", () => {
    const small: FunctionTool[] = [{ type: "function", function: { name: "a", description: "A.", parameters: { type: "object", properties: {} } } }];
    expect(tierAgentTools(small)).toMatchObject({ tools: small, catalogue: "" });
    const all = realTools();
    expect(tierAgentTools(all, { full: true }).tools).toHaveLength(all.length);
  });

  it("a catalogue line names the parameters, required first", () => {
    expect(signature({ name: "add_spring", parameters: { properties: { od: {}, name: {}, turns: {}, a: {}, b: {}, c: {}, d: {}, e: {} }, required: ["turns", "od"] } })).toBe("add_spring(od, turns, name?, a?, b?, c?, d?, …)");
  });
});

describe("tool_schema and use_tool", () => {
  it("tool_schema answers with the full declaration; use_tool stands for the call it names", () => {
    const t = tierAgentTools(realTools());
    const s = dispatch(t, SCHEMA_TOOL, JSON.stringify({ names: ["set_feature_color"] }));
    expect(s).toMatchObject({ kind: "answer", result: { ok: true, tools: [{ name: "set_feature_color" }] } });
    expect(dispatch(t, USE_TOOL, JSON.stringify({ name: "set_feature_color", arguments: '{"feature":"x","color":"red"}' }))).toEqual({ kind: "call", name: "set_feature_color", args: { feature: "x", color: "red" }, viaUse: true });
    expect(dispatch(t, USE_TOOL, "{nope")).toMatchObject({ kind: "answer", result: { ok: false } });
    expect(dispatch(t, "add_extrude", "{}")).toEqual({ kind: "call", name: "add_extrude", args: "{}", viaUse: false });
  });

  it("a listed tool's misfit comes back once with its parameters", () => {
    const t = tierAgentTools(realTools());
    const shown = new Set<string>();
    const bad = { ok: false, error: "set_feature_color was not run: feature is required." };
    expect(withSchemaOnMisfit(t, "set_feature_color", bad, shown)).toHaveProperty("parameters");
    expect(withSchemaOnMisfit(t, "set_feature_color", bad, shown)).not.toHaveProperty("parameters");
    // A declared tool's error is its own: the model already has its schema.
    expect(withSchemaOnMisfit(t, "add_extrude", { ok: false, error: "add_extrude was not run: x" }, new Set())).not.toHaveProperty("parameters");
  });
});

describe("through the agent loop", () => {
  const PLATE: ScriptTurn[] = [
    { calls: [{ name: "create_sketch", args: { plane: "plane:top", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] } }] },
    { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Plate" } }] },
  ];

  it("looks a listed tool up, calls it through use_tool, and commits it with the rest as one step", async () => {
    const studio = fakeStudio();
    const { model, sent } = recording([
      ...PLATE,
      { calls: [{ name: SCHEMA_TOOL, args: { names: ["set_feature_color"] } }] },
      { calls: [{ name: USE_TOOL, args: { name: "set_feature_color", arguments: JSON.stringify({ feature: "Plate", color: "red" }) } }] },
      { say: "Made a red plate." },
    ]);
    const out = await runAgent({ host: studio.host, model, history: [], prompt: "a red plate" });
    expect(out.rolledBack).toBeUndefined();
    expect(out.steps.map((s) => [s.tool, s.status])).toEqual([["create_sketch", "ok"], ["add_extrude", "ok"], [SCHEMA_TOOL, "ok"], ["set_feature_color", "ok"]]);
    expect(out.steps[2].title).toBe("Look up a tool");
    expect(out.changes).not.toBeNull();
    expect(studio.session.history()).toHaveLength(1);
    // Every step was sent the same tool list and the same system prompt, with the catalogue in it.
    const lists = new Set(sent.map((r) => JSON.stringify(r.tools)));
    expect(lists.size).toBe(1);
    expect((sent[0].tools as FunctionTool[]).length).toBeLessThan(50);
    expect(String(sent[0].messages[0].content)).toContain("## More tools");
    expect(new Set(sent.map((r) => r.messages[0].content)).size).toBe(1);
  });

  it("a sketch shape outside the everyday form is accepted when called directly (the engine checks the full schema)", async () => {
    const studio = fakeStudio();
    const out = await runAgent({
      host: studio.host,
      model: scriptedModel([{ calls: [{ name: "create_sketch", args: { plane: "plane:top", entities: [{ type: "ellipse", id: "e", center: [0, 0], major_radius: 20, minor_radius: 10 }] } }] }, { say: "ok" }]),
      history: [],
      prompt: "an ellipse",
    });
    expect(out.steps[0]).toMatchObject({ tool: "create_sketch", status: "ok" });
  });

  it("allTools sends every tool", async () => {
    const { model, sent } = recording([{ say: "hi" }]);
    await runAgent({ host: fakeStudio().host, model, history: [], prompt: "hi", allTools: true });
    expect((sent[0].tools as FunctionTool[]).length).toBeGreaterThan(200);
    expect(String(sent[0].messages[0].content)).not.toContain("## More tools");
  });

  it("stops a request that has sent too many tokens, keeping finished work", async () => {
    const studio = fakeStudio();
    const out = await runAgent({ host: studio.host, model: scriptedModel([...PLATE, ...PLATE, { say: "never" }]), history: [], prompt: "plates", limits: { maxInputTokens: 80_000 } });
    expect(out.reply).toMatch(/Stopped: this request has sent about/);
    expect(out.stoppedByLimit).toBe(true);
    expect(out.steps.length).toBeLessThan(4);
  });
});
