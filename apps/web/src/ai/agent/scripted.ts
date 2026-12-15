/**
 * A scripted model: replays tool calls instead of asking an LLM, for tests
 * and the e2e suite (a dev-only hook, `window.__gcAssistantScript`, hands one
 * to the panel). A string that is exactly `${N.path}` becomes a value from
 * the N-th tool result of the request (0-based; `last` for the newest), so a
 * script can extrude the region its own create_sketch returned:
 * `{ "profiles": ["${0.regions.0.ref}"] }`. Inside longer strings the value is
 * spliced in as text: `"face:${1.feature.id}.end"`.
 */
import { textOf, type ChatModel, type LlmMessage, type ToolCall } from "./llm";

export interface ScriptTurn {
  /** Text the "model" says (alone, it ends the request). */
  say?: string;
  calls?: { name: string; args?: unknown }[];
  /** Milliseconds to "think" first (Stop can interrupt it). */
  wait?: number;
}

const PLACEHOLDER = /\$\{(last|\d+)((?:\.[A-Za-z0-9_]+)*)\}/g;

function lookup(results: unknown[], which: string, path: string): unknown {
  let v: unknown = which === "last" ? results.at(-1) : results[Number(which)];
  for (const key of path.split(".").filter(Boolean)) {
    if (v == null) return undefined;
    v = Array.isArray(v) && /^\d+$/.test(key) ? v[Number(key)] : (v as Record<string, unknown>)[key];
  }
  return v;
}

export function resolvePlaceholders(value: unknown, results: unknown[]): unknown {
  if (typeof value === "string") {
    const whole = /^\$\{(last|\d+)((?:\.[A-Za-z0-9_]+)*)\}$/.exec(value);
    if (whole) return lookup(results, whole[1], whole[2]);
    return value.replace(PLACEHOLDER, (_, which: string, path: string) => String(lookup(results, which, path) ?? ""));
  }
  if (Array.isArray(value)) return value.map((v) => resolvePlaceholders(v, results));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolvePlaceholders(v, results)]));
  return value;
}

export function scriptedModel(turns: readonly ScriptTurn[]): ChatModel {
  let i = 0;
  let n = 0;
  return async (req) => {
    if (req.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    // Let the UI paint between turns, as a network round trip would.
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, Math.max(30, turns[i]?.wait ?? 0));
      req.signal?.addEventListener("abort", () => {
        clearTimeout(t);
        reject(new DOMException("Aborted", "AbortError"));
      }, { once: true });
    });
    const results = req.messages
      .filter((m: LlmMessage) => m.role === "tool")
      .map((m) => {
        try {
          return JSON.parse(textOf(m.content) || "null");
        } catch {
          return textOf(m.content);
        }
      });
    // Tests read what the "model" was sent (the user's words with their <references> and context blocks).
    const g = globalThis as { __gcAssistantSeen?: string[] };
    const lastUser = [...req.messages].reverse().find((m: LlmMessage) => m.role === "user");
    if (lastUser) (g.__gcAssistantSeen ??= []).push(textOf(lastUser.content));
    const turn = turns[i++];
    if (!turn) return { role: "assistant", content: "Done." };
    // A reply can quote the results it saw: "${4.min_safety_factor.value}".
    const say = turn.say != null ? String(resolvePlaceholders(turn.say, results)) : undefined;
    if (say && !turn.calls?.length) req.onText?.(say);
    const tool_calls: ToolCall[] = (turn.calls ?? []).map((c) => ({
      id: `script_${++n}`,
      type: "function",
      function: { name: c.name, arguments: JSON.stringify(resolvePlaceholders(c.args ?? {}, results)) },
    }));
    return { role: "assistant", content: say ?? null, ...(tool_calls.length ? { tool_calls } : {}) };
  };
}
