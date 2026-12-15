/**
 * Talk against the real Gemini Live model and the real kernel: the same
 * spoken-style requests with every tool declared (`GC_EVAL_TOOLS=full`) or
 * the common ones plus tool_schema / use_tool (`slim`, toolTiers.ts), judged
 * on the geometry that comes out (volumes from the B-rep, every feature
 * rebuilt), with Gemini's own token counts. Skipped unless asked for: it
 * costs money and needs a server.
 *
 *   gc-server --guest-geometry --bind 127.0.0.1:8291 …
 *   GC_LIVE_EVAL=1 GC_EVAL_SERVER=http://127.0.0.1:8291 GC_EVAL_GEMINI_KEY=… \
 *     GC_EVAL_TOOLS=slim GC_EVAL_OUT=/tmp/slim.json npx vitest run src/ai/voice/liveEval.test.ts
 */
import { beforeAll, describe, expect, it } from "vitest";
import { guestRegen } from "../../partstudio/guestRegen";
import type { RegenProvider, RegenResult } from "../../partstudio/regen";
import { fakeStudio, loadWasm } from "../agent/fakeStudio";
import { partStudioWorkspace } from "../agent/loop";
import { VoiceSession, type LiveSocket, type VoiceTurn } from "./voiceSession";

interface UsageTotals {
  turns: number;
  text_in: number;
  audio_in: number;
  image_in: number;
  text_out: number;
  audio_out: number;
}
const NO_USAGE: UsageTotals = { turns: 0, text_in: 0, audio_in: 0, image_in: 0, text_out: 0, audio_out: 0 };
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
function addUsage(t: UsageTotals, meta: unknown): UsageTotals {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return t;
  const m = meta as Record<string, unknown>;
  const next = { ...t, turns: t.turns + 1 };
  const tally = (list: unknown, fallback: unknown, out: boolean) => {
    if (Array.isArray(list) && list.length) {
      for (const d of list as Record<string, unknown>[]) {
        const mod = String(d?.modality ?? "").toUpperCase();
        const n = num(d?.tokenCount);
        if (out) {
          if (mod === "AUDIO") next.audio_out += n;
          else next.text_out += n;
        } else if (mod === "AUDIO") next.audio_in += n;
        else if (mod === "IMAGE" || mod === "VIDEO") next.image_in += n;
        else next.text_in += n;
      }
    } else if (out) next.audio_out += num(fallback);
    else next.text_in += num(fallback);
  };
  tally(m.promptTokensDetails, m.promptTokenCount, false);
  tally(m.toolUsePromptTokensDetails, m.toolUsePromptTokenCount, false);
  tally(m.responseTokensDetails, m.responseTokenCount, true);
  next.text_out += num(m.thoughtsTokenCount);
  return next;
}

// No Node types in the web tsconfig (fakeStudio.ts reads its files the same way).
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const NODE_FS: string = "node:fs";
const ON = env.GC_LIVE_EVAL === "1" && !!env.GC_EVAL_SERVER && !!env.GC_EVAL_GEMINI_KEY;
const FULL = env.GC_EVAL_TOOLS === "full";

interface Check {
  /** Total solid volume, mm³, and how far off it may be (share). */
  volume?: [number, number];
  /** A feature whose kind contains this must exist. */
  kind?: string;
}
interface Scenario {
  name: string;
  turns: { say: string; check: Check }[];
}

const cube = (a: number, b: number, c: number) => a * b * c;
const disc = (d: number, h: number) => (Math.PI * d * d * h) / 4;

const SCENARIOS: Scenario[] = [
  {
    name: "block, fillet, hole",
    turns: [
      { say: "Make a block 60 millimetres long, 40 wide and 20 tall.", check: { volume: [cube(60, 40, 20), 0.01] } },
      { say: "Round off the four vertical edges with a 5 millimetre radius.", check: { kind: "fillet", volume: [cube(60, 40, 20) - 4 * (25 - (Math.PI * 25) / 4) * 20, 0.003] } },
      { say: "Now drill an 8 millimetre hole straight through the middle of the top face.", check: { volume: [cube(60, 40, 20) - 4 * (25 - (Math.PI * 25) / 4) * 20 - disc(8, 20), 0.004] } },
    ],
  },
  {
    name: "cylinder, chamfer",
    turns: [
      { say: "Make a cylinder 30 millimetres across and 50 millimetres tall.", check: { volume: [disc(30, 50), 0.01] } },
      { say: "Chamfer the top circular edge by 2 millimetres.", check: { kind: "chamfer", volume: [disc(30, 50) - Math.PI * 4 * (15 - 2 / 3), 0.002] } },
    ],
  },
  {
    name: "cube, shell",
    turns: [
      { say: "Make a 50 millimetre cube.", check: { volume: [cube(50, 50, 50), 0.01] } },
      { say: "Hollow it out with 3 millimetre walls and leave the top open.", check: { kind: "shell", volume: [cube(50, 50, 50) - cube(44, 44, 47), 0.02] } },
    ],
  },
  {
    name: "plate, pattern",
    turns: [
      { say: "Make a plate 100 by 60 millimetres and 5 thick.", check: { volume: [cube(100, 60, 5), 0.01] } },
      { say: "Put four 5 millimetre holes through it, one 10 millimetres in from each corner.", check: { volume: [cube(100, 60, 5) - 4 * disc(5, 5), 0.01] } },
    ],
  },
  {
    name: "threaded hole (a tool held back in slim)",
    turns: [
      { say: "Make a 30 millimetre cube with a 6 millimetre hole straight through the centre of the top.", check: { volume: [cube(30, 30, 30) - disc(6, 30), 0.01] } },
      { say: "Add an M6 thread to that hole.", check: { kind: "thread" } },
    ],
  },
  {
    name: "spring (a tool held back in slim)",
    turns: [{ say: "Add a compression spring: 20 millimetres outside diameter, 40 tall, 2 millimetre wire, 6 turns.", check: { kind: "spring" } }],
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

describe.skipIf(!ON)("Talk with the real Gemini Live model", () => {
  beforeAll(async () => {
    await loadWasm();
    const real = globalThis.fetch;
    globalThis.fetch = ((u: RequestInfo | URL, i?: RequestInit) => real(typeof u === "string" && u.startsWith("/") ? `${env.GC_EVAL_SERVER}${u}` : u, i)) as typeof fetch;
  });

  it(`runs every scenario (${FULL ? "full" : "slim"} toolset)`, async () => {
    const results: Record<string, unknown>[] = [];
    // GC_EVAL_ONLY=<part of a name>: one scenario, for a quick check of the plumbing.
    for (const sc of SCENARIOS.filter((x) => !env.GC_EVAL_ONLY || x.name.includes(env.GC_EVAL_ONLY))) {
      const studio = fakeStudio({ regen: paced(guestRegen()) });
      let usage: UsageTotals = NO_USAGE;
      const turns: VoiceTurn[] = [];
      const statuses: string[] = [];
      let lastActivity = Date.now();
      const s = new VoiceSession(
        {
          socket: (url) => new WebSocket(url) as unknown as LiveSocket,
          workspace: (o) => partStudioWorkspace(studio.host, o),
          microphone: async () => ({ setMuted() {}, level: () => 0, close: async () => {} }),
          speaker: () => ({ play() {}, flush() {}, speaking: () => false, close: async () => {} }),
        },
        {
          onStatus: (st, d) => void statuses.push(d ? `${st}: ${d}` : st),
          onTurn: (t) => void (turns.push(t), (lastActivity = Date.now())),
          onLive: () => void (lastActivity = Date.now()),
          onUsage: (u) => void ((usage = addUsage(usage, u)), (lastActivity = Date.now())),
        },
      );
      await s.start({ apiKey: env.GC_EVAL_GEMINI_KEY!, model: env.GC_EVAL_MODEL ?? "gemini-3.8-live", microphone: false, allTools: FULL });
      /** Says something, then waits for the answer to finish: a turn in, then 5 s of quiet (or 150 s in all). */
      const say = async (text: string) => {
        const before = turns.length;
        const t0 = Date.now();
        s.sendText(text);
        lastActivity = Date.now();
        while (Date.now() - t0 < 150_000 && (turns.length === before || Date.now() - lastActivity < 5_000)) await new Promise((r) => setTimeout(r, 250));
        return turns.slice(before);
      };
      for (const [i, turn] of sc.turns.entries()) {
        const u0 = usage;
        const t0 = Date.now();
        let heard = await say(turn.say);
        let r = (await studio.host.waitIdle(), studio.host.snapshot().result) ?? EMPTY;
        let verdict = judge(r, studio.features().map((f) => f.kind), turn.check);
        // A question back ("through all, or just this wall?") gets the answer a user would give, once.
        if (!verdict.pass && /\?\s*$/.test(heard.at(-1)?.reply ?? "")) {
          heard = [...heard, ...(await say("Yes, go ahead."))];
          r = (await studio.host.waitIdle(), studio.host.snapshot().result) ?? EMPTY;
          verdict = judge(r, studio.features().map((f) => f.kind), turn.check);
        }
        const steps = heard.flatMap((h) => h.steps);
        results.push({
          scenario: sc.name,
          turn: i + 1,
          say: turn.say,
          pass: verdict.pass,
          why: verdict.why,
          volume: Math.round(verdict.volume),
          tools: steps.map((x) => `${x.tool}:${x.status}`),
          tool_errors: steps.filter((x) => x.status === "error").length,
          responses: usage.turns - u0.turns,
          input_tokens: usage.text_in + usage.audio_in + usage.image_in - (u0.text_in + u0.audio_in + u0.image_in),
          output_tokens: usage.text_out + usage.audio_out - (u0.text_out + u0.audio_out),
          seconds: Math.round((Date.now() - t0) / 1000),
          reply: heard.map((h) => h.reply).join(" / ").slice(0, 300),
          status: statuses.slice(-3),
        });
      }
      await s.stop();
    }
    if (env.GC_EVAL_OUT) {
      const fs = (await import(/* @vite-ignore */ NODE_FS)) as { writeFileSync(path: string, data: string): void };
      fs.writeFileSync(env.GC_EVAL_OUT, JSON.stringify(results, null, 1));
    }
    expect(results.length).toBeGreaterThan(0);
  }, 3_600_000);
});
