#!/usr/bin/env node
// Can this model host run the Assistant's tool loop? One small CAD request, three ways, before spending an
// eval run (apps/web/src/ai/agent/assistantEval.test.ts) on it:
//
//   1. a tool call in one response;
//   2. the same call streamed: the app always streams, and a host's tool-call parser can fail only there
//      (vLLM's Gemma 4 parser, issue #53431);
//   3. the answer after the tool's result goes back, with the assistant turn as the host returned it
//      (Gemini's thought signatures ride along in extra_content).
//
// Prints what came back, the time and the tokens; never the key. Exit code 1 when a step fails.
//
//   GC_PROBE_KEY=… node tools/ai-probe.mjs <base-url> <model>
//   GC_PROBE_KEY=<Gemini key> node tools/ai-probe.mjs https://generativelanguage.googleapis.com/v1beta/openai gemma-4-26b-a4b-it
//   node tools/ai-probe.mjs http://10.0.0.5:11434/v1 gemma4:26b-a4b-it-qat     (Ollama, no key)
//   GC_PROBE_KEY=… node tools/ai-probe.mjs http://10.0.0.5:8000/v1 google/gemma-4-26B-A4B-it   (vLLM)

const [base, model] = process.argv.slice(2);
if (!base || !model) {
  console.error("usage: GC_PROBE_KEY=… node tools/ai-probe.mjs <base-url> <model>");
  process.exit(2);
}
const key = process.env.GC_PROBE_KEY ?? "";
const url = /\/chat\/completions\/?$/.test(base) ? base : `${base.replace(/\/+$/, "")}/chat/completions`;
// A model loading into GPU memory on its first request can take a minute or more.
const TIMEOUT_MS = Number(process.env.GC_PROBE_TIMEOUT_MS ?? 300_000);

const tools = [
  {
    type: "function",
    function: {
      name: "add_box",
      description: "Add a box-shaped solid feature to the Part Studio. Lengths are millimetres.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "The feature's name." },
          width: { type: "number", description: "Size along x, mm." },
          depth: { type: "number", description: "Size along y, mm." },
          height: { type: "number", description: "Size along z, mm." },
        },
        required: ["width", "depth", "height"],
        additionalProperties: false,
      },
    },
  },
];
const messages = [
  { role: "system", content: "You are a CAD assistant. Change the model only by calling tools. After a tool succeeds, say in one short sentence what you made." },
  { role: "user", content: "Make a box 60 mm wide, 40 mm deep and 20 mm tall called Block." },
];

async function post(body) {
  const t0 = performance.now();
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({ model, temperature: 0.2, ...body }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { r, t0 };
}

const secs = (t0) => `${((performance.now() - t0) / 1000).toFixed(1)} s`;
const tokens = (u) => (u ? `${u.prompt_tokens ?? "?"} in / ${u.completion_tokens ?? "?"} out` : "no usage reported");

async function failure(r) {
  const text = await r.text();
  let msg = text.slice(0, 300);
  try {
    const j = JSON.parse(text);
    msg = (Array.isArray(j) ? j[0] : j)?.error?.message ?? msg;
  } catch {
    /* not JSON */
  }
  return `HTTP ${r.status}: ${key ? msg.split(key).join("<key>") : msg}`;
}

/** The box the model asked for, or why its call is not one. */
function judge(call) {
  if (!call) return { ok: false, why: "no tool call (it answered in words)" };
  if (call.function?.name !== "add_box") return { ok: false, why: `called ${call.function?.name ?? "nothing"}` };
  let a;
  try {
    a = JSON.parse(call.function.arguments || "{}");
  } catch {
    return { ok: false, why: `arguments are not JSON: ${call.function.arguments}` };
  }
  const dims = [a.width, a.depth, a.height];
  if (!dims.every((n) => typeof n === "number")) return { ok: false, why: `sizes are not numbers: ${call.function.arguments}` };
  return { ok: [60, 40, 20].every((n, i) => n === dims[i]), why: `add_box ${call.function.arguments}` };
}

let failed = false;
const report = (step, ok, line) => {
  failed ||= !ok;
  console.log(`${ok ? "PASS" : "FAIL"}  ${step}: ${line}`);
};

console.log(`${url}  model ${model}${key ? "" : "  (no key)"}\n`);

// 1. One response.
let assistantTurn = null;
{
  const { r, t0 } = await post({ messages, tools, tool_choice: "auto" });
  if (!r.ok) report("tool call", false, await failure(r));
  else {
    const j = await r.json();
    const msg = j.choices?.[0]?.message;
    const v = judge(msg?.tool_calls?.[0]);
    report("tool call", v.ok, `${v.why}  (${secs(t0)}, ${tokens(j.usage)})`);
    if (msg?.tool_calls?.length) assistantTurn = msg;
  }
}

// 2. Streamed, put together from the deltas the way llm.ts readStream does.
{
  let { r, t0 } = await post({ messages, tools, tool_choice: "auto", stream: true, stream_options: { include_usage: true } });
  // Some hosts refuse stream_options; the proxy retries without it too.
  if (r.status === 400) ({ r, t0 } = await post({ messages, tools, tool_choice: "auto", stream: true }));
  if (!r.ok) report("streamed tool call", false, await failure(r));
  else {
    const calls = [];
    let usage = null;
    let text = "";
    let buf = "";
    const dec = new TextDecoder();
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        let ev;
        try {
          ev = JSON.parse(data);
        } catch {
          continue;
        }
        if (ev.usage) usage = ev.usage;
        const d = ev.choices?.[0]?.delta;
        if (d?.content) text += d.content;
        for (const t of d?.tool_calls ?? []) {
          const i = t.index ?? 0;
          calls[i] ??= { id: "", type: "function", function: { name: "", arguments: "" } };
          if (t.id) calls[i].id = t.id;
          if (t.function?.name) calls[i].function.name += t.function.name;
          if (t.function?.arguments) calls[i].function.arguments += t.function.arguments;
          if (t.extra_content != null) calls[i].extra_content = t.extra_content;
        }
      }
    }
    const v = judge(calls.filter(Boolean)[0]);
    report("streamed tool call", v.ok, `${v.ok ? v.why : `${v.why}${text ? `; text: ${text.slice(0, 120)}` : ""}`}  (${secs(t0)}, ${tokens(usage)})`);
  }
}

// 3. The tool's result goes back; the model should now answer in words.
if (!assistantTurn) report("answer after the result", false, "skipped: step 1 made no tool call");
else {
  const call = assistantTurn.tool_calls[0];
  const followUp = [
    ...messages,
    { ...assistantTurn, content: assistantTurn.content ?? "" },
    { role: "tool", tool_call_id: call.id || "call_0", content: JSON.stringify({ ok: true, feature: "Block", volume_mm3: 48000 }) },
  ];
  const { r, t0 } = await post({ messages: followUp, tools, tool_choice: "auto" });
  if (!r.ok) report("answer after the result", false, await failure(r));
  else {
    const j = await r.json();
    const msg = j.choices?.[0]?.message;
    const words = typeof msg?.content === "string" ? msg.content.trim() : "";
    const again = msg?.tool_calls?.length ? `called ${msg.tool_calls[0].function?.name} again` : "";
    report("answer after the result", !!words && !again, `${again || (words ? JSON.stringify(words.slice(0, 160)) : "empty reply")}  (${secs(t0)}, ${tokens(j.usage)})`);
  }
}

process.exit(failed ? 1 : 0);
