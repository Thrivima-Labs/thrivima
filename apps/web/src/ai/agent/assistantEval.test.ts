/**
 * The typed Assistant against a real model and the real kernel: the same
 * requests with every tool declared (`GC_EVAL_TOOLS=full`) or the common ones
 * plus tool_schema / use_tool (`slim`, tiers.ts), judged on the geometry that
 * comes out (volumes from the B-rep, every feature rebuilt), with the
 * provider's own token counts, cached input included. Skipped unless asked
 * for: it costs money and needs a server.
 *
 *   gc-server --guest-geometry --bind 127.0.0.1:8291 …
 *   GC_ASSISTANT_EVAL=1 GC_EVAL_SERVER=http://127.0.0.1:8291 GC_EVAL_GEMINI_KEY=… \
 *     GC_EVAL_MODEL=gemini-4-hydrogen GC_EVAL_TOOLS=slim GC_EVAL_OUT=/tmp/slim.json \
 *     npx vitest run src/ai/agent/assistantEval.test.ts
 *
 * Compare the two runs: pass rate, tool errors, steps, and input tokens
 * (fresh vs cached) per request.
 *
 * Any OpenAI-compatible host works through GC_EVAL_BASE_URL, with its key in
 * GC_EVAL_API_KEY (GC_EVAL_GEMINI_KEY is the same thing), or with none on
 * localhost or a private network over http, as the proxy allows:
 *
 *   Gemma 4 on Google's free tier: GC_EVAL_MODEL=gemma-4-26b-a4b-it, Gemini key
 *   Ollama on a VM:  GC_EVAL_BASE_URL=http://10.0.0.5:11434/v1 GC_EVAL_MODEL=gemma4:26b-a4b-it-qat
 *   vLLM:            GC_EVAL_BASE_URL=http://10.0.0.5:8000/v1 GC_EVAL_MODEL=google/gemma-4-26B-A4B-it GC_EVAL_API_KEY=…
 */
import { beforeAll, describe, expect, it } from "vitest";
import { guestRegen } from "../../partstudio/guestRegen";
import type { RegenProvider, RegenResult } from "../../partstudio/regen";
import { fakeStudio, loadWasm } from "./fakeStudio";
import { plainMessages, readStream, type ChatModel, type ChatUsage } from "./llm";
import { runAgent, type ChatTurn } from "./loop";
import { needsApiKey } from "../settings";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const NODE_FS: string = "node:fs";
const FULL = env.GC_EVAL_TOOLS === "full";
const MODEL = env.GC_EVAL_MODEL ?? "gemini-4-hydrogen";
const BASE = env.GC_EVAL_BASE_URL ?? "https://generativelanguage.googleapis.com/v1beta/openai";
const KEY = env.GC_EVAL_API_KEY ?? env.GC_EVAL_GEMINI_KEY ?? "";
const ON = env.GC_ASSISTANT_EVAL === "1" && !!env.GC_EVAL_SERVER && (!!KEY || !needsApiKey({ baseUrl: BASE }));

interface Check {
  /** Total solid volume, mm³, and how far off it may be (share). */
  volume?: [number, number];
  /** A feature whose kind contains this must exist. */
  kind?: string;
}
interface Scenario {
  name: string;
  turns: { ask: string; check: Check }[];
}

const cube = (a: number, b: number, c: number) => a * b * c;
const disc = (d: number, h: number) => (Math.PI * d * d * h) / 4;

const SCENARIOS: Scenario[] = [
  {
    name: "block, fillet, hole",
    turns: [
      { ask: "Make a block 60 mm long, 40 mm wide and 20 mm tall.", check: { volume: [cube(60, 40, 20), 0.01] } },
      { ask: "Round the four vertical edges with a 5 mm radius.", check: { kind: "fillet", volume: [cube(60, 40, 20) - 4 * (25 - (Math.PI * 25) / 4) * 20, 0.003] } },
      { ask: "Drill an 8 mm hole straight through the middle of the top face.", check: { volume: [cube(60, 40, 20) - 4 * (25 - (Math.PI * 25) / 4) * 20 - disc(8, 20), 0.004] } },
    ],
  },
  {
    name: "cylinder, chamfer",
    turns: [
      { ask: "Make a cylinder 30 mm in diameter and 50 mm tall.", check: { volume: [disc(30, 50), 0.01] } },
      { ask: "Chamfer the top circular edge by 2 mm.", check: { kind: "chamfer", volume: [disc(30, 50) - Math.PI * 4 * (15 - 2 / 3), 0.002] } },
    ],
  },
  {
    name: "cube, shell",
    turns: [
      { ask: "Make a 50 mm cube.", check: { volume: [cube(50, 50, 50), 0.01] } },
      { ask: "Shell it with 3 mm walls, open at the top.", check: { kind: "shell", volume: [cube(50, 50, 50) - cube(44, 44, 47), 0.02] } },
    ],
  },
  {
    name: "plate, four holes",
    turns: [
      { ask: "Make a plate 100 × 60 mm, 5 mm thick.", check: { volume: [cube(100, 60, 5), 0.01] } },
      { ask: "Put four 5 mm through holes in it, each 10 mm in from a corner.", check: { volume: [cube(100, 60, 5) - 4 * disc(5, 5), 0.01] } },
    ],
  },
  {
    name: "ellipse boss (a sketch shape outside the everyday form)",
    turns: [{ ask: "Sketch an ellipse 40 mm wide and 20 mm tall on the top plane and extrude it 10 mm.", check: { volume: [Math.PI * 20 * 10 * 10, 0.01] } }],
  },
  {
    name: "threaded hole (a listed tool)",
    turns: [
      { ask: "Make a 30 mm cube with a 6 mm hole straight through the centre of the top.", check: { volume: [cube(30, 30, 30) - disc(6, 30), 0.01] } },
      { ask: "Add an M6 thread to that hole.", check: { kind: "thread" } },
    ],
  },
  {
    name: "spring (a listed tool)",
    turns: [{ ask: "Add a compression spring: 20 mm outside diameter, 40 mm tall, 2 mm wire, 6 turns.", check: { kind: "spring" } }],
  },
  {
    name: "colour a feature (a listed tool)",
    turns: [
      { ask: "Make a 40 mm cube called Body.", check: { volume: [cube(40, 40, 40), 0.01] } },
      { ask: "Colour the Body feature red.", check: { volume: [cube(40, 40, 40), 0.01] } },
    ],
  },
];

/** The guest endpoint allows 40 rebuilds a minute per address: stay under it. */
function paced(p: RegenProvider): RegenProvider {
  const times: number[] = [];
  const wait = async () => {
    for (;;) {
      const now = Date.now();
      while (times.length && now - times[0] > 60_000) times.shift();
      if (times.length < 36) return void times.push(now);
      await new Promise((r) => setTimeout(r, 60_000 - (now - times[0]) + 50));
    }
  };
  return { ...p, regen: async (...a: Parameters<RegenProvider["regen"]>) => (await wait(), p.regen(...a)) };
}

const EMPTY: RegenResult = { bodies: [], features: {}, planes: {} };

function judge(r: RegenResult, kinds: string[], check: Check): { pass: boolean; why: string; volume: number } {
  const volume = r.bodies.filter((b) => b.kind === "solid").reduce((n, b) => n + (b.mass?.volume ?? 0), 0);
  const failed = Object.entries(r.features).filter(([, f]) => f.status !== "ok");
  const why: string[] = [];
  if (failed.length) why.push(`${failed.length} feature(s) failed`);
  if (check.kind && !kinds.some((k) => k.includes(check.kind!))) why.push(`no ${check.kind} feature (have ${kinds.join(", ") || "none"})`);
  if (check.volume) {
    const [want, tol] = check.volume;
    if (Math.abs(volume - want) > want * tol) why.push(`volume ${volume.toFixed(0)} vs ${want.toFixed(0)}`);
  }
  return { pass: !why.length, why: why.join("; "), volume };
}

/** The model on Google's OpenAI-compatible endpoint, streamed, counting tokens per step. */
function evalModel(counts: ChatUsage[]): ChatModel {
  return async (req) => {
    const r = await fetch(`${BASE}/chat/completions`, {
      method: "POST",
      headers: { ...(KEY ? { authorization: `Bearer ${KEY}` } : {}), "content-type": "application/json" },
      signal: req.signal,
      body: JSON.stringify({ model: MODEL, messages: plainMessages(req.messages), tools: req.tools, tool_choice: "auto", stream: true, stream_options: { include_usage: true }, temperature: 0.2 }),
    });
    if (!r.ok || !r.body) throw new Error(`${r.status} ${(await r.text()).slice(0, 300)}`);
    return readStream(r.body, req.onText, req.onToolDraft, (u) => counts.push(u));
  };
}

describe.skipIf(!ON)("the Assistant with a real model", () => {
  beforeAll(async () => {
    await loadWasm();
    const real = globalThis.fetch;
    globalThis.fetch = ((u: RequestInfo | URL, i?: RequestInit) => real(typeof u === "string" && u.startsWith("/") ? `${env.GC_EVAL_SERVER}${u}` : u, i)) as typeof fetch;
  });

  it(`runs every scenario (${FULL ? "full" : "slim"} toolset, ${MODEL})`, async () => {
    const results: Record<string, unknown>[] = [];
    for (const sc of SCENARIOS.filter((x) => !env.GC_EVAL_ONLY || x.name.includes(env.GC_EVAL_ONLY))) {
      const studio = fakeStudio({ regen: paced(guestRegen()) });
      const history: ChatTurn[] = [];
      for (const [i, turn] of sc.turns.entries()) {
        const counts: ChatUsage[] = [];
        const t0 = Date.now();
        let reply = "";
        let error = "";
        let steps: { tool: string; status: string }[] = [];
        try {
          const out = await runAgent({ host: studio.host, model: evalModel(counts), history, prompt: turn.ask, allTools: FULL });
          reply = out.reply;
          steps = out.steps;
          history.push({ role: "user", content: turn.ask }, { role: "assistant", content: out.reply || "Done." });
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
        const r = (await studio.host.waitIdle(), studio.host.snapshot().result) ?? EMPTY;
        const verdict = judge(r, studio.features().map((f) => f.kind), turn.check);
        const sum = (k: keyof ChatUsage) => counts.reduce((n, c) => n + c[k], 0);
        results.push({
          scenario: sc.name,
          turn: i + 1,
          ask: turn.ask,
          pass: verdict.pass && !error,
          why: error || verdict.why,
          volume: Math.round(verdict.volume),
          tools: steps.map((x) => `${x.tool}:${x.status}`),
          tool_errors: steps.filter((x) => x.status === "error").length,
          model_steps: counts.length,
          input_tokens: sum("prompt"),
          cached_tokens: sum("cached"),
          output_tokens: sum("completion"),
          seconds: Math.round((Date.now() - t0) / 1000),
          reply: reply.slice(0, 300),
        });
      }
    }
    const passed = results.filter((r) => r.pass).length;
    const total = (k: string) => results.reduce((n, r) => n + Number(r[k] ?? 0), 0);
    const summary = { model: MODEL, tools: FULL ? "full" : "slim", passed, of: results.length, input_tokens: total("input_tokens"), cached_tokens: total("cached_tokens"), output_tokens: total("output_tokens"), tool_errors: total("tool_errors"), model_steps: total("model_steps") };
    if (env.GC_EVAL_OUT) {
      const fs = (await import(/* @vite-ignore */ NODE_FS)) as { writeFileSync(path: string, data: string): void };
      fs.writeFileSync(env.GC_EVAL_OUT, JSON.stringify({ summary, results }, null, 1));
    }
    expect(results.length).toBeGreaterThan(0);
  }, 3_600_000);
});
