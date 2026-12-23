/**
 * The everyday request (everyday.ts): how much smaller it is, that nothing goes out of reach, that its prefix stays
 * the same so a provider can cache it, and that every worked answer in the rules really builds, in one answer.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { build } from "../../shell/home/examples/build";
import { fakeStudio, loadWasm } from "./fakeStudio";
import { EVERYDAY_RULES, EVERYDAY_TOOLS, everydayJob, WORKED } from "./everyday";
import { textOf, type ChatModel, type ChatRequest } from "./llm";
import { runAgent } from "./loop";
import { scriptedModel, type ScriptTurn } from "./scripted";
import { dispatch, SCHEMA_TOOL, tierAgentTools, USE_TOOL, type FunctionTool } from "./tiers";
import { buildToolset } from "./toolset";
import { AgentTransaction } from "./transaction";

beforeAll(loadWasm);

const realTools = () => buildToolset(new AgentTransaction(fakeStudio().host)).functions as FunctionTool[];
type Params = { properties?: Record<string, Record<string, unknown>>; required?: string[] };

function recording(turns: ScriptTurn[]): { model: ChatModel; sent: ChatRequest[] } {
  const inner = scriptedModel(turns);
  const sent: ChatRequest[] = [];
  return { sent, model: (req) => (sent.push({ ...req, messages: [...req.messages] }), inner(req)) };
}
/** What one request weighs on the wire, by part. */
const weigh = (r: ChatRequest) => {
  const system = textOf(r.messages[0].content).length;
  const tools = JSON.stringify(r.tools).length;
  const message = textOf(r.messages.at(-1)!.content).length;
  return { system, tools, message, total: system + tools + message };
};
const first = async (prompt: string, extra: Partial<Parameters<typeof runAgent>[0]> = {}, studio = fakeStudio()) => {
  const { model, sent } = recording([{ say: "ok" }]);
  await runAgent({ host: studio.host, model, history: [], prompt, ...extra });
  return sent[0];
};
const plate = async () => {
  const studio = fakeStudio();
  await runAgent({ host: studio.host, model: scriptedModel([{ calls: WORKED[1].calls }, { say: "ok" }]), history: [], prompt: "a pen holder", plain: true });
  return studio;
};

describe("what an everyday request sends", () => {
  it("is under a third of the full one on an empty Component", async () => {
    const before = weigh(await first("A phone stand tilted 15°"));
    const after = weigh(await first("A phone stand tilted 15°", { plain: true }));
    // Measured 2026-12-22: 176,336 before. Raise these only for something an everyday thing needs.
    expect(before.total).toBeGreaterThan(150_000);
    expect(after.total).toBeLessThan(58_000);
    expect(after.total / before.total).toBeLessThan(0.33);
  });

  it("keeps every tool in reach: declared, or named with its full form behind tool_schema", () => {
    const all = realTools();
    const t = tierAgentTools(all, { everyday: true });
    for (const f of all) {
      const n = f.function.name;
      expect(t.declared.has(n) || new RegExp(`[ ,]${n}[,.]`).test(t.catalogue), n).toBe(true);
      expect(t.more.get(n)).toBe(f.function);
    }
    expect(dispatch(t, SCHEMA_TOOL, '{"names":["add_loft","add_extrude"]}')).toMatchObject({ kind: "answer", result: { ok: true, tools: [{ name: "add_loft" }, { name: "add_extrude" }] } });
    expect(dispatch(t, USE_TOOL, '{"name":"add_loft","arguments":"{}"}')).toMatchObject({ kind: "call", name: "add_loft" });
  });

  it("shows only fields the tools really have, so a renamed parameter is caught here", () => {
    const all = new Map(realTools().map((f) => [f.function.name, f.function]));
    for (const n of EVERYDAY_TOOLS) expect(all.has(n), n).toBe(true);
    for (const f of tierAgentTools(realTools(), { everyday: true }).tools) {
      const full = all.get(f.function.name)?.parameters as Params | undefined;
      if (!full) continue;
      const shown = Object.keys((f.function.parameters as Params).properties ?? {});
      expect(shown.length, f.function.name).toBeGreaterThan(0);
      for (const k of shown) expect(Object.keys(full.properties ?? {}), f.function.name).toContain(k);
      // What a tool cannot do without is always shown.
      for (const k of full.required ?? []) expect(shown, f.function.name).toContain(k);
    }
  });

  it("sends the same bytes first on every step and in every request, so the provider's cache can hold them", async () => {
    const { model, sent } = recording([{ calls: WORKED[1].calls }, { calls: [{ name: "find_faces" }] }, { say: "ok" }]);
    await runAgent({ host: fakeStudio().host, model, history: [], prompt: "a pen holder", plain: true });
    const other = await first("make it taller", { plain: true }, await plate());
    const head = (r: ChatRequest) => JSON.stringify([r.tools, r.messages[0]]);
    expect(new Set([...sent, other].map(head)).size).toBe(1);
    // Each step only adds to the last one's messages.
    for (let i = 1; i < sent.length; i++) expect(JSON.stringify(sent[i].messages.slice(0, sent[i - 1].messages.length))).toBe(JSON.stringify(sent[i - 1].messages));
  });

  it("asks for little thinking, and for the host's own amount once changes keep failing", async () => {
    const studio = fakeStudio();
    studio.fail.rule = (f) => (f.kind === "extrude" ? "no" : null);
    const { model, sent } = recording([{ calls: WORKED[1].calls }, { calls: WORKED[1].calls.map((c) => (c.name === "create_sketch" ? { ...c, args: { ...c.args, name: "Again" } } : c)) }, { say: "ok" }]);
    await runAgent({ host: studio.host, model, history: [], prompt: "a pen holder", plain: true });
    expect(sent.map((r) => r.effort)).toEqual(["low", "low", "low"]);
    const bad = { calls: [{ name: "add_shell", args: { faces: ["face:none.end"], thickness: 3 } }] };
    const worse = recording([bad, bad, bad, { say: "I could not." }]);
    await runAgent({ host: fakeStudio().host, model: worse.model, history: [], prompt: "a pen holder", plain: true });
    expect(worse.sent.map((r) => r.effort)).toEqual(["low", "low", undefined, undefined]);
    expect((await first("a pen holder")).effort).toBeUndefined();
  });
});

describe("a change to a ready-made design", () => {
  it("has its named sizes to change, and one call changes them", async () => {
    const { studio, failed } = await build("pen");
    expect(failed).toEqual([]);
    const { model, sent } = recording([{ calls: [{ name: "set_variables", args: { variables: { height: 130 } } }] }, { say: "It is 13 cm tall now." }]);
    const out = await runAgent({ host: studio.host, model, history: [], prompt: "make it taller", plain: true });
    expect(out.steps.map((s) => [s.tool, s.status])).toEqual([["set_variables", "ok"]]);
    expect((sent[0].tools as FunctionTool[]).map((t) => t.function.name)).toContain("set_variables");
    expect(textOf(sent[0].messages.at(-1)!.content)).toContain('"variables":{"height":"100 mm","wall":"3 mm","width":"80 mm"}');
    const tab = Object.values(studio.session.doc().tabs)[0].kind as { variables: Record<string, string> };
    expect(tab.variables.height).toBe("130 mm");
  });
});

describe("when a request is an everyday one", () => {
  const job = (prompt: string, extra: Partial<Parameters<typeof everydayJob>[0]> = {}) => everydayJob({ prompt, features: [], attachments: 0, units: "mm", ...extra });
  it("a new or small design of ordinary steps", () => {
    expect(job("A phone stand tilted 15°")).toBe(true);
    expect(job("make it taller", { features: [{ kind: "sketch" }, { kind: "extrude" }, { kind: "shell" }] })).toBe(true);
    // The references and context the panel adds are not the person's words.
    expect(job(`make this rounder\n\n<references>\n${"@Part 1 = body:f2 word ".repeat(60)}</references>`, { features: [{ kind: "extrude" }] })).toBe(true);
  });
  it("not a big thing, a file, an import, a grown design or another unit", () => {
    expect(job("A toy car with four wheels")).toBe(false);
    expect(job("like this picture", { attachments: 1 })).toBe(false);
    expect(job("make it taller", { features: [{ kind: "import" }] })).toBe(false);
    expect(job("make it taller", { features: Array.from({ length: 31 }, () => ({ kind: "extrude" })) })).toBe(false);
    expect(job("a pen holder", { units: "in" })).toBe(false);
  });
  it("only when plain (or everyday) asks for it: everyone else gets the full set, as before", async () => {
    const names = (r: ChatRequest) => (r.tools as FunctionTool[]).map((t) => t.function.name);
    expect(names(await first("a pen holder"))).toContain("get_feature_catalog");
    expect(names(await first("a pen holder", { plain: true }))).not.toContain("get_feature_catalog");
    expect(names(await first("a pen holder", { everyday: true }))).not.toContain("get_feature_catalog");
    expect(names(await first("a toy car", { plain: true }))).toContain("get_feature_catalog");
    expect(names(await first("a pen holder", { plain: true }, fakeStudio({ kernel: false })))).toContain("get_feature_catalog");
  });
});

describe("the worked answers", () => {
  for (const w of WORKED) {
    it(`"${w.ask}" builds from one answer: ${w.calls.length} calls, two round trips`, async () => {
      expect(EVERYDAY_RULES).toContain(w.ask);
      const studio = fakeStudio();
      const { model, sent } = recording([{ calls: w.calls }, { say: "It is ready." }]);
      const out = await runAgent({ host: studio.host, model, history: [], prompt: w.ask, plain: true });
      expect(out.steps.map((s) => [s.tool, s.status, s.status === "ok" ? "" : s.detail])).toEqual(w.calls.map((c) => [c.name, "ok", ""]));
      expect(sent).toHaveLength(2);
      expect(studio.session.history()).toHaveLength(1);
      // Every sketch is pinned where it is drawn (fixed holds an arc's centre and size, not where it ends).
      const results = sent[1].messages.filter((m) => m.role === "tool").map((m) => JSON.parse(textOf(m.content)));
      for (const r of results.filter((x) => x.sketch)) expect(r.solve.status, r.sketch.name).toBe(r.sketch.name === "Hook side" ? "under_defined" : "fully_defined");
      for (const c of w.calls) expect(EVERYDAY_TOOLS.has(c.name)).toBe(true);
    });
  }

  type XY = [number, number];
  const of = (ask: RegExp) => WORKED.find((w) => ask.test(w.ask))!;
  const points = (i: number) => (WORKED[i].calls[0].args.entities as { points: XY[] }[])[0].points;
  const crosses = (a: XY, b: XY, c: XY, d: XY) => {
    const side = (p: XY, q: XY, r: XY) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
  };
  it("have side outlines that never cross themselves", () => {
    // The hook's side is two chains joined by arcs, which the kernel test measures.
    for (const p of [points(0)]) {
      const edge = (i: number): [XY, XY] => [p[i], p[(i + 1) % p.length]];
      for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) expect(crosses(...edge(i), ...edge(j))).toBe(false);
    }
  });
  it("lean the phone 15° back, on a 5 mm rest, with room for a phone in its case", () => {
    const p = points(0);
    const [top, foot, backTop, backFoot] = [p[5], p[6], p[4], p[3]];
    const lean = (a: XY, b: XY) => (Math.atan2(a[0] - b[0], a[1] - b[1]) * 180) / Math.PI;
    expect(lean(top, foot)).toBeCloseTo(15, 0);
    expect(lean(backTop, backFoot)).toBeCloseTo(15, 0);
    expect(Math.hypot(backTop[0] - top[0], backTop[1] - top[1])).toBeCloseTo(5, 1);
    expect(foot[0] - p[7][0]).toBeGreaterThanOrEqual(12);
  });
  it("leave 0.3 mm a side between the lid's lip and the box", () => {
    const box = of(/box with a lid/);
    const size = (i: number) => (box.calls[i].args.entities as { width: number; height: number }[])[0];
    const wall = box.calls[2].args.thickness as number;
    expect((size(0).width - 2 * wall - size(5).width) / 2).toBeCloseTo(0.3, 5);
    expect((size(0).height - 2 * wall - size(5).height) / 2).toBeCloseTo(0.3, 5);
  });
});
