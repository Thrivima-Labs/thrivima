/**
 * Keeps a long request inside the model's context. A tool loop of 24 turns
 * can carry dozens of tool results (faces, edges, sketch reports), and the
 * conversation before it adds more. When the messages grow past the budget:
 *
 * 1. Older tool results are compacted to what later calls need: ok, the
 *    summary or error, and the ids and refs (feature, sketch, regions,
 *    points), with a note that the rest was trimmed. The newest results stay
 *    whole, so the model always sees what it just did in full.
 * 2. Then earlier conversation turns (before this request) go, oldest first.
 *
 * The system prompt, this request's message (with the Component context) and
 * every assistant message stay exactly as they were: Claude's thinking
 * blocks are replayed verbatim, and a message once compacted stays
 * compacted, so the prefix the provider caches changes as rarely as it can.
 */
import { textOf, type LlmMessage } from "./llm";

/** About 60k tokens: well inside every preset model's window, with room for the reply and the tool list. */
export const CONTEXT_BUDGET_CHARS = 240_000;
/** Tool results this recent are never compacted. */
export const KEEP_RECENT_RESULTS = 6;
/**
 * Once over the budget, trim down to this share of it. Providers bill a repeated prefix at a cached rate
 * (Gemini 4: 5% of the input price), and every trim rewrites an earlier message, so the prefix after it
 * is sent again at the full rate. Trimming well below the budget in one go means the following steps only
 * append, and the cache holds until the budget is reached again.
 */
export const TRIM_TO = 0.7;

// R7-G: an attachment costs what the server will send for it (about 4 characters a token), not its reference.
const partsSize = (c: Exclude<LlmMessage["content"], string | null | undefined>) => c.reduce((n, p) => n + (p.type === "gc_attachment" ? (p.tokens ?? 1000) * 4 : JSON.stringify(p).length), 0);
const size = (m: LlmMessage) => (typeof m.content === "string" ? m.content.length : m.content ? partsSize(m.content) : 0) + JSON.stringify(m.tool_calls ?? []).length + JSON.stringify((m as { anthropic_content?: unknown }).anthropic_content ?? "").length + JSON.stringify(m.reasoning_details ?? "").length + (m.reasoning_content?.length ?? 0);
export const messagesSize = (ms: readonly LlmMessage[]) => ms.reduce((n, m) => n + size(m), 0);

const MARK = '"trimmed":true';

/** A tool result reduced to what later calls use. */
export function compactResult(content: string): string {
  if (content.includes(MARK)) return content;
  let v: unknown;
  try {
    v = JSON.parse(content);
  } catch {
    return content.length > 400 ? `${content.slice(0, 400)}… (trimmed)` : content;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return content.length > 400 ? `${content.slice(0, 400)}…` : content;
  const r = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of ["ok", "summary", "error", "needs_confirmation"]) if (r[k] !== undefined) out[k] = typeof r[k] === "string" ? (r[k] as string).slice(0, 600) : r[k];
  const pick = (o: unknown, keys: string[]) => (o && typeof o === "object" ? Object.fromEntries(keys.filter((k) => (o as Record<string, unknown>)[k] !== undefined).map((k) => [k, (o as Record<string, unknown>)[k]])) : undefined);
  if (r.feature) out.feature = pick(r.feature, ["id", "name", "kind", "status"]);
  if (r.sketch) out.sketch = pick(r.sketch, ["id", "name", "plane"]);
  if (Array.isArray(r.regions)) out.regions = r.regions.slice(0, 12).map((x) => pick(x, ["ref", "area_mm2", "holes"]));
  if (Array.isArray(r.points)) out.points = r.points.slice(0, 24).map((x) => pick(x, ["ref", "handle"]));
  if (Array.isArray(r.features)) out.features = r.features.slice(0, 40).map((x) => pick(x, ["id", "name", "kind", "status"]));
  if (Array.isArray(r.faces)) out.faces = r.faces.slice(0, 6).map((x) => pick(x, ["ref", "type", "tags"]));
  if (r.solve) out.solve = pick(r.solve, ["status", "dof"]);
  out.trimmed = true;
  out.note = "Older result shortened to keep the conversation short; call the tool again for the details.";
  return JSON.stringify(out);
}

/**
 * When `messages` are over `budget` characters, trims them in place to
 * TRIM_TO of it. `protect` is the index
 * of this request's own message: it and the system prompt are never touched.
 * Returns how many messages were compacted or dropped.
 */
export function trimMessages(messages: LlmMessage[], protect: number, budget = CONTEXT_BUDGET_CHARS, keepRecent = KEEP_RECENT_RESULTS): number {
  if (messagesSize(messages) <= budget) return 0;
  const target = Math.floor(budget * TRIM_TO);
  let changed = 0;
  const tools = messages.map((m, i) => (m.role === "tool" ? i : -1)).filter((i) => i > protect);
  for (const i of tools.slice(0, Math.max(0, tools.length - keepRecent))) {
    const m = messages[i];
    // An older result's image (view_canvas) goes with the rest of its detail.
    const next = compactResult(textOf(m.content));
    if (next !== m.content) {
      messages[i] = { ...m, content: next };
      changed++;
    }
    if (messagesSize(messages) <= target) return changed;
  }
  // Earlier conversation, oldest first (between the system prompt and this request).
  while (messagesSize(messages) > target && protect > 1) {
    messages.splice(1, 1);
    protect--;
    changed++;
    // The conversation must still open with the user (Claude requires it).
    while (protect > 1 && messages[1]?.role === "assistant") {
      messages.splice(1, 1);
      protect--;
      changed++;
    }
  }
  return changed;
}

/** How much of each turn stays in `lastExchange`: enough for a question and what it was about. */
const EXCHANGE_CHARS = 1000;

/**
 * An earlier chat cut down to its last question and answer, in words only: "Yes, go ahead" means nothing without what
 * was asked. An answer keeps its end, where the question is, and a wish its beginning.
 */
export function lastExchange(chat: readonly LlmMessage[]): LlmMessage[] {
  const at = chat.findLastIndex((m) => m.role === "assistant");
  const wish = chat.slice(0, Math.max(0, at)).findLast((m) => m.role === "user");
  // The conversation must still open with the user (Claude requires it).
  if (!wish) return [];
  return [
    { role: "user", content: textOf(wish.content).slice(0, EXCHANGE_CHARS) },
    { role: "assistant", content: textOf(chat[at].content).slice(-EXCHANGE_CHARS) },
  ];
}
