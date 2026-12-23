/**
 * Talking to the user's model. Requests go through the gc-server proxy
 * (/api/ai/chat: no CORS, the key is never stored) and fall back to calling
 * the host directly when there is no server (local mode). Both paths stream
 * (server-sent events), so text appears as it is written. Transient
 * failures are retried, unless text was already shown; Stop aborts at once.
 *
 * Messages are in the OpenAI chat-completions shape. The proxy forwards
 * them to OpenAI-compatible hosts as they are, and speaks Anthropic's
 * native Messages API to api.anthropic.com (prompt caching, thinking). An
 * assistant message from Claude then carries `anthropic_content`, its
 * native blocks, which must go back unchanged with the next request of the
 * same tool loop. The direct path uses Anthropic's OpenAI-compatible
 * endpoint, where Claude rejects a temperature below 1, so none is sent.
 */
import { ApiError } from "../../api/http";
import type { JobSize } from "../coins";
import { defaultPlatformModel, platformModels, refreshPlatform, restoreTurnstileToken, takeTurnstileToken } from "../platform";
import { isAnthropic, isOpenRouter, isPlatform, keyFields, openRouterHeaders, visionOf, workspaceOf, type AiSettings } from "../settings";
import { onServerKey } from "../whoPays";

export { isAnthropic };

export interface ToolCall {
  id: string;
  type?: "function";
  function: { name: string; arguments: string };
  /**
   * Provider data that must go back with the call: Gemini's thought signature (`{google: {thought_signature}}`),
   * without which its next turn of the same tool loop is refused.
   */
  extra_content?: unknown;
}

/**
 * R7-G: a content part. Text and images are the OpenAI shape; an attachment
 * names a file in the document's store, which the server reads and turns
 * into what the provider takes (services/gc-server/src/api/ai_attach.rs).
 */
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "gc_attachment"; document: string; hash: string; id: string; pages?: string; /** Estimated cost, so trimming counts it (the server drops the field). */ tokens?: number };

/** The words of a message, whatever its shape. */
export const textOf = (c: LlmMessage["content"]): string =>
  typeof c === "string" ? c : c ? c.map((p) => (p.type === "text" ? p.text : "")).filter(Boolean).join("\n") : "";

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /** Claude through the proxy: the turn's native content blocks (thinking included), sent back verbatim. */
  anthropic_content?: unknown[];
  /**
   * OpenRouter: the model's reasoning blocks (signatures, encrypted reasoning). They must go back unchanged
   * with the next request of the same tool loop, or a reasoning model there loses its place or refuses.
   */
  reasoning_details?: unknown[];
  /**
   * DeepSeek (and hosts that copy it): what the model thought before this answer. DeepSeek's docs require it back,
   * unchanged, on every later request of a tool loop; with it the next prompt also begins with all of this one, so
   * the provider's cache covers the answer too.
   */
  reasoning_content?: string;
}

/** What is known while a model has shown no words and no tool call yet. */
export interface ModelWait {
  /** queued: the host took the request and has not begun; thinking: it is reasoning (`chars` so far, never the text). */
  phase: "queued" | "thinking";
  chars: number;
}

/** The id every step of one request goes by. */
export const newRequestId = (): string => globalThis.crypto?.randomUUID?.() ?? `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export interface ChatRequest {
  messages: LlmMessage[];
  tools: unknown[];
  signal?: AbortSignal;
  /** Streamed text as it arrives. */
  onText?: (delta: string) => void;
  /** A tool call while its arguments stream in: its name and how much has arrived (a whole program can take a minute). */
  onToolDraft?: (draft: { name: string; chars: number }) => void;
  /** Signs of life before the first word or tool call: a reasoning model can think for minutes. */
  onWait?: (wait: ModelWait) => void;
  /**
   * How hard to think, where the host takes it: "low" for an everyday request, whose shape needs no long plan. Left
   * out, the host's own default stands (DeepSeek: high).
   */
  effort?: "low";
  /** The provider's token counts for this step, when it sends them (the console's AI usage page). */
  onUsage?: (usage: ChatUsage) => void;
  /** Why the provider ended this answer ("stop", "length", "content_filter"…), when it says: an empty answer is explained by it. */
  onFinish?: (reason: string) => void;
  /** One id for every step of one Assistant message: Thrivima's keys count a guest's messages by it. */
  requestId?: string;
  /** How big the request was judged when it was priced (coins.ts); the same for all its steps. */
  size?: JobSize;
  /** The coins the person was told it may cost. A server that would take more now asks first ("quote") instead of taking them. */
  price?: number;
}

/** One step's tokens as the provider counted them. */
export interface ChatUsage {
  /** Everything read, cached part included. */
  prompt: number;
  /** Of `prompt`, what the provider served from its cache (billed at its cached rate). */
  cached: number;
  /** Written, thinking included. */
  completion: number;
}

/** The OpenAI-shaped `usage` (Gemini and OpenAI-compatible hosts, the proxy's Claude translation), or null. */
export function usageOf(u: unknown): ChatUsage | null {
  if (!u || typeof u !== "object") return null;
  const o = u as { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown }; cache_read_input_tokens?: unknown };
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const prompt = n(o.prompt_tokens);
  if (!prompt && !n(o.completion_tokens)) return null;
  const cached = Math.min(prompt, n(o.prompt_tokens_details?.cached_tokens) || n(o.cache_read_input_tokens));
  return { prompt, cached, completion: n(o.completion_tokens) };
}

/** A model: one request, one assistant message (text and/or tool calls). */
export type ChatModel = (req: ChatRequest) => Promise<LlmMessage>;


/** Sampling temperature to send, or undefined to send none (Claude rejects anything below 1). */
export function temperatureFor(s: Pick<AiSettings, "baseUrl" | "model">): number | undefined {
  return isAnthropic(s) ? undefined : 0.2;
}

/**
 * Messages API effort for Claude through the proxy: "high" for the Opus and
 * Fable lines, whose default (medium on Opus 5.5) is tuned for chat rather
 * than multi-step tool use. Others keep their own default.
 */
export function effortFor(s: Pick<AiSettings, "baseUrl" | "model">): "high" | undefined {
  return isAnthropic(s) && /^claude-(opus|fable|mythos)-(5|4-[6-9])/i.test(s.model.trim()) ? "high" : undefined;
}

export function completionsUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (/\/chat\/completions$/.test(base)) return base;
  // `/openai`: Google's OpenAI-compatible Gemini root (…/v1beta/openai).
  if (/\/(v1|openai)$/.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

/** The first choice's message, with the legacy `function_call` shape folded into `tool_calls`. */
export function messageOf(data: unknown): LlmMessage {
  const choices = (data as { choices?: { message?: LlmMessage & { function_call?: ToolCall["function"] } }[] })?.choices;
  const msg = choices?.[0]?.message;
  if (!msg) {
    const err = (data as { error?: { message?: string } | string })?.error;
    throw new Error(typeof err === "string" ? err : err?.message ?? "The model returned no message.");
  }
  if (!msg.tool_calls?.length && msg.function_call) msg.tool_calls = [{ id: "call_0", type: "function", function: msg.function_call }];
  for (const [i, c] of (msg.tool_calls ?? []).entries()) {
    if (!c.id) c.id = `call_${i}`;
    const a = c.function?.arguments as unknown;
    if (a && typeof a === "object") c.function.arguments = JSON.stringify(a);
    if (a == null) c.function.arguments = "{}";
  }
  return {
    role: "assistant",
    content: msg.content ?? null,
    ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}),
    ...(Array.isArray(msg.anthropic_content) && msg.anthropic_content.length ? { anthropic_content: msg.anthropic_content } : {}),
    ...(Array.isArray(msg.reasoning_details) && msg.reasoning_details.length
      ? { reasoning_details: msg.reasoning_details }
      : typeof msg.reasoning_content === "string" && msg.reasoning_content
        ? { reasoning_content: msg.reasoning_content }
        : {}),
  };
}

/** DeepSeek's own API, which takes its reasoning back and an effort (docs: guides/thinking_mode). */
export function isDeepSeek(s: Pick<AiSettings, "baseUrl">): boolean {
  try {
    return /(^|\.)deepseek\.com$/i.test(new URL(s.baseUrl.trim()).hostname);
  } catch {
    return false;
  }
}

/**
 * Messages as these settings' host takes them: OpenRouter's reasoning blocks go back to OpenRouter only,
 * since other OpenAI-compatible hosts may reject a field they do not know (after a switch of model mid-chat).
 * DeepSeek's reasoning_content goes back to DeepSeek only, for the same reason.
 */
export function messagesFor(s: Pick<AiSettings, "baseUrl">, messages: readonly LlmMessage[]): LlmMessage[] {
  if (isOpenRouter(s)) return [...messages];
  const thoughts = isDeepSeek(s);
  return messages.map((m) => {
    if (!m.reasoning_details && (thoughts || !m.reasoning_content)) return m;
    const { reasoning_details: _reasoning, reasoning_content, ...rest } = m;
    return thoughts && reasoning_content ? { ...rest, reasoning_content } : rest;
  });
}

/** Streamed reasoning blocks joined by `index`: text and summary arrive in pieces, the rest whole. */
function mergeReasoning(into: Record<string, unknown>[], parts: unknown): void {
  if (!Array.isArray(parts)) return;
  for (const p of parts) {
    if (!p || typeof p !== "object") continue;
    const piece = p as Record<string, unknown>;
    const cur = typeof piece.index === "number" ? into.find((x) => x.index === piece.index) : undefined;
    if (!cur) {
      into.push({ ...piece });
      continue;
    }
    for (const [k, v] of Object.entries(piece)) {
      if ((k === "text" || k === "summary") && typeof v === "string" && typeof cur[k] === "string") cur[k] = (cur[k] as string) + v;
      else if (v != null && v !== "") cur[k] = v;
    }
  }
}

/** How much reasoning a streamed piece carries, in whichever field its host uses (some send the same text in two). */
function thoughtLength(d: { reasoning_content?: unknown; reasoning?: unknown; reasoning_details?: unknown }): number {
  if (typeof d.reasoning_content === "string" && d.reasoning_content) return d.reasoning_content.length;
  if (typeof d.reasoning === "string" && d.reasoning) return d.reasoning.length;
  if (!Array.isArray(d.reasoning_details)) return 0;
  return d.reasoning_details.reduce((n: number, p: { text?: unknown; summary?: unknown } | null) => n + (typeof p?.text === "string" ? p.text.length : typeof p?.summary === "string" ? p.summary.length : 0), 0);
}

/** Messages as an OpenAI-compatible host takes them: without the proxy's native Claude content. */
export function plainMessages(messages: readonly LlmMessage[]): LlmMessage[] {
  return messages.map((m) => {
    if (!m.anthropic_content) return m;
    const { anthropic_content: _native, ...rest } = m;
    return rest;
  });
}

const CUT_OFF = "The model host ended the answer early.";
/** The answer broke off before it was done: the server's own words for it (cloud/server api/platform.rs), or ours. */
export const isCutOff = (e: unknown): boolean => e instanceof ApiError && e.status === 502 && /ended the answer early/i.test(e.message);

/**
 * Parse an OpenAI-style SSE stream into one message, calling onText with
 * each content delta. Tool-call fragments are joined by index. A chunk with
 * `error` (the proxy's way to fail mid-stream) throws; one with
 * `anthropic_content` (the proxy's last chunk for Claude) is kept.
 *
 * A whole answer says that it is whole: a finish reason, the token counts or
 * `[DONE]`. One that just ends was cut off, and half a sentence or half a tool
 * call must not pass for the work being done.
 */
export async function readStream(body: ReadableStream<Uint8Array>, onText?: (t: string) => void, onToolDraft?: ChatRequest["onToolDraft"], onUsage?: ChatRequest["onUsage"], onFinish?: ChatRequest["onFinish"], onWait?: ChatRequest["onWait"]): Promise<LlmMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let content = "";
  const calls: { id: string; name: string; args: string; extra?: unknown }[] = [];
  let native: unknown[] | undefined;
  const reasoning: Record<string, unknown>[] = [];
  let usage: ChatUsage | null = null;
  let finished = "";
  let whole = false;
  let thoughts = "";
  let thought = 0;
  const handle = (line: string) => {
    // A comment is a keep-alive (": keep-alive", ": OPENROUTER PROCESSING"): the host is there and has not begun.
    if (line.startsWith(":") && !thought && !content && !calls.length) onWait?.({ phase: "queued", chars: 0 });
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "[DONE]") whole = true;
    if (!data || data === "[DONE]") return;
    let chunk: {
      choices?: { delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string }; extra_content?: unknown }[]; reasoning_details?: unknown; reasoning_content?: string | null; reasoning?: string | null }; finish_reason?: unknown }[];
      error?: { message?: string } | string;
      anthropic_content?: unknown[];
      usage?: unknown;
    };
    try {
      chunk = JSON.parse(data);
    } catch {
      return;
    }
    if (chunk.error) {
      const message = typeof chunk.error === "string" ? chunk.error : chunk.error.message;
      throw new ApiError(502, message || "The model host failed while answering.", chunk);
    }
    if (Array.isArray(chunk.anthropic_content)) native = chunk.anthropic_content;
    // With stream_options.include_usage the counts come in the last chunk, its choices empty.
    usage = usageOf(chunk.usage) ?? usage;
    // Before the delta check: the last chunk may carry the reason alone.
    const reason = chunk.choices?.[0]?.finish_reason;
    if (typeof reason === "string" && reason) finished = reason;
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) return;
    mergeReasoning(reasoning, delta.reasoning_details);
    if (typeof delta.reasoning_content === "string") thoughts += delta.reasoning_content;
    const grew = thoughtLength(delta);
    if (grew) {
      thought += grew;
      if (!content && !calls.length) onWait?.({ phase: "thinking", chars: thought });
    }
    if (delta.content) {
      content += delta.content;
      onText?.(delta.content);
    }
    for (const t of delta.tool_calls ?? []) {
      const i = t.index ?? calls.length;
      calls[i] ??= { id: "", name: "", args: "" };
      if (t.id) calls[i].id = t.id;
      if (t.extra_content != null) calls[i].extra = t.extra_content;
      if (t.function?.name) calls[i].name += t.function.name;
      if (t.function?.arguments) calls[i].args += t.function.arguments;
      if (calls[i].name) onToolDraft?.({ name: calls[i].name, chars: calls[i].args.length });
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trimEnd();
      buf = buf.slice(nl + 1);
      try {
        handle(line);
      } catch (e) {
        // An error event ends the answer: let the connection go too.
        reader.cancel().catch(() => undefined);
        throw e;
      }
    }
  }
  if (buf.trim()) handle(buf.trim());
  if (usage) onUsage?.(usage);
  if (!whole && !finished && !usage) throw new ApiError(502, CUT_OFF);
  if (finished) onFinish?.(finished);
  const tool_calls = calls.filter(Boolean).map((c, i) => ({ id: c.id || `call_${i}`, type: "function" as const, function: { name: c.name, arguments: c.args || "{}" }, ...(c.extra != null ? { extra_content: c.extra } : {}) }));
  return { role: "assistant", content: content || null, ...(tool_calls.length ? { tool_calls } : {}), ...(native?.length ? { anthropic_content: native } : {}), ...(reasoning.length ? { reasoning_details: reasoning } : thoughts ? { reasoning_content: thoughts } : {}) };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });

/** Worth trying again: rate limits, overloaded or unreachable hosts. Not bad keys or bad requests. */
export function isTransient(e: unknown): boolean {
  if (e instanceof ApiError) {
    if (e.status === 429 || e.status === 503 || e.status === 504) return true;
    // The proxy reports every upstream failure as 502; only some of them are worth a retry.
    if (e.status === 502 || e.status === 500) return /did not respond|stopped responding|rate.?limit|overloaded|timed? ?out|try again|unreadable|capacity/i.test(e.message);
    return false;
  }
  return e instanceof TypeError; // fetch's network failure
}

/** No GraphiCAD server answered (local mode, or the dev proxy has nowhere to go). */
function noServer(e: unknown, s: Pick<AiSettings, "apiKey" | "keyOnServer">): boolean {
  // A key saved in the server vault never exists in the browser, so falling back to viaDirect cannot send credentials.
  if (s.keyOnServer && !s.apiKey.trim()) return false;
  if (e instanceof TypeError) return true;
  if (!(e instanceof ApiError)) return false;
  if (e.status === 404) return true;
  // A 401 from gc-server carries a JSON error body (signed out / expired session); never fall back to viaDirect.
  if (e.status === 401) return e.body === undefined;
  // The dev proxy's own failure has no JSON body; the server's errors always do.
  return (e.status === 500 || e.status === 502 || e.status === 503 || e.status === 504) && e.body === undefined;
}

export function httpModel(settings: AiSettings, opts: { retries?: number } = {}): ChatModel {
  let direct = false;
  const retries = opts.retries ?? 2;
  return async (req) => {
    for (let attempt = 0; ; attempt++) {
      // Once text is on screen, a retry would show it twice: fail instead.
      let shown = false;
      const once: ChatRequest = {
        ...req,
        onText: (d) => {
          shown = true;
          req.onText?.(d);
        },
      };
      try {
        // Thrivima's keys (api/platform.rs), for guests too: metered against the user's AI allowance.
        if (onServerKey(settings)) return await viaPlatform(settings, once);
        if (!direct) {
          try {
            return await viaProxy(settings, once);
          } catch (e) {
            if (!noServer(e, settings) || req.signal?.aborted || shown) throw e;
            direct = true;
          }
        }
        return await viaDirect(settings, once);
      } catch (e) {
        if (req.signal?.aborted || shown || attempt >= retries || !isTransient(e)) throw e;
        await sleep(attempt === 0 ? 1200 : 3500, req.signal);
      }
    }
  };
}

async function viaProxy(s: AiSettings, req: ChatRequest): Promise<LlmMessage> {
  const temperature = temperatureFor(s);
  // Claude keeps the effort chosen for its line; elsewhere the request's own, which a server that has no use for it ignores.
  const effort = effortFor(s) ?? (isAnthropic(s) ? undefined : req.effort);
  return postChat("/api/ai/chat", req, {
    base_url: s.baseUrl.trim(),
    // A key in this browser, or the provider of the one saved to the account (the server fills it in).
    ...keyFields(s),
    model: s.model.trim(),
    messages: messagesFor(s, req.messages),
    tools: req.tools,
    stream: true,
    ...(temperature != null ? { temperature } : {}),
    ...(effort ? { effort } : {}),
    // R7-G: the protocol when the user chose one, and whether the model takes images.
    ...(s.dialect && s.dialect !== "auto" ? { dialect: s.dialect } : {}),
    vision: visionOf(s),
    ...(workspaceOf(s) ? { workspace_id: workspaceOf(s) } : {}),
  });
}

/**
 * The model to ask Thrivima's keys for. Settings from before the platform's providers name a Gemini 4 model:
 * when the plan no longer offers it, the plan's default answers instead of a refusal.
 */
/** The model a request on Thrivima's keys names: a legacy setting the plan no longer offers goes to the plan's default. */
export function platformModelFor(s: AiSettings): string {
  const asked = s.model.trim();
  if (isPlatform(s)) return asked;
  const offered = platformModels();
  if (!offered.length || offered.some((m) => m.model === asked)) return asked;
  return defaultPlatformModel()?.id ?? asked;
}

/** A model on Thrivima's keys: the same shape as the proxy, without a key or base URL. */
async function viaPlatform(s: AiSettings, req: ChatRequest): Promise<LlmMessage> {
  const temperature = temperatureFor(s);
  const turnstile = takeTurnstileToken();
  try {
    return await postChat(
      "/api/platform/chat",
      req,
      {
        model: platformModelFor(s),
        // Preserve anthropic_content and the reasoning fields so platform.rs can forward or filter per chosen provider.
        messages: req.messages,
        tools: req.tools,
        stream: true,
        ...(temperature != null ? { temperature } : {}),
        // platform.rs passes it on to providers that take one (a server from before that ignores it).
        ...(req.effort ? { effort: req.effort } : {}),
        vision: visionOf(s),
        ...(turnstile ? { turnstile } : {}),
      },
      { ...(req.requestId ? { "x-gc-request": req.requestId } : {}), ...(req.size ? { "x-gc-size": req.size } : {}), ...(req.price != null ? { "x-gc-price": String(req.price) } : {}) },
    );
  } catch (e) {
    if (turnstile && isTransient(e)) restoreTurnstileToken(turnstile);
    throw e;
  } finally {
    // The meter beside the composer follows each step.
    void refreshPlatform();
  }
}

/** The finish reason of a whole (not streamed) answer. */
function finishOf(data: unknown): string {
  const reason = (data as { choices?: { finish_reason?: unknown }[] } | undefined)?.choices?.[0]?.finish_reason;
  return typeof reason === "string" ? reason : "";
}

/** POSTs a chat request to the server and reads the streamed (or whole) answer. */
async function postChat(url: string, req: ChatRequest, body: Record<string, unknown>, extra: Record<string, string> = {}): Promise<LlmMessage> {
  const r = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json", accept: "text/event-stream, application/json", ...extra },
    signal: req.signal,
    body: JSON.stringify(body),
  });
  const type = r.headers.get("content-type") ?? "";
  if (r.ok && r.body && type.includes("event-stream")) {
    // Answered with a stream: the host has the request, though it may think for minutes before its first word.
    req.onWait?.({ phase: "queued", chars: 0 });
    return readStream(r.body, req.onText, req.onToolDraft, req.onUsage, req.onFinish, req.onWait);
  }
  const text = await r.text();
  let json: unknown = undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    /* the dev proxy's own failure is not JSON: noServer() tells it apart by that */
  }
  if (!r.ok) {
    const msg = (json as { error?: { message?: string } } | undefined)?.error?.message ?? r.statusText;
    throw new ApiError(r.status, msg || "The model host rejected the request.", json);
  }
  // An older server, or a host that ignored `stream`: one whole message.
  const counted = usageOf((json as { usage?: unknown } | undefined)?.usage);
  if (counted) req.onUsage?.(counted);
  const msg = messageOf(json);
  if (finishOf(json)) req.onFinish?.(finishOf(json));
  if (msg.content) req.onText?.(textOf(msg.content));
  return msg;
}

async function viaDirect(s: AiSettings, req: ChatRequest): Promise<LlmMessage> {
  const temperature = temperatureFor(s);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (s.apiKey.trim()) headers.authorization = `Bearer ${s.apiKey.trim()}`;
  // Anthropic answers browsers only when the page says it holds the user's own key.
  if (isAnthropic(s)) headers["anthropic-dangerous-direct-browser-access"] = "true";
  const workspace = workspaceOf(s);
  if (workspace && isAnthropic(s)) headers["anthropic-workspace-id"] = workspace;
  if (isOpenRouter(s)) Object.assign(headers, openRouterHeaders(globalThis.location?.origin));
  const body = {
    model: s.model.trim(),
    messages: plainMessages(messagesFor(s, req.messages)),
    tools: req.tools,
    tool_choice: "auto",
    stream: true,
    // The token counts in the last chunk (the console's AI usage page).
    stream_options: { include_usage: true },
    ...(temperature != null ? { temperature } : {}),
    ...(req.effort && isDeepSeek(s) ? { reasoning_effort: req.effort } : {}),
  };
  const post = (b: object) => fetch(completionsUrl(s.baseUrl), { method: "POST", headers, signal: req.signal, body: JSON.stringify(b) });
  let r = await post(body);
  // A host that refuses stream_options: ask once more without it.
  if (r.status === 400) {
    const text = await r.clone().text().catch(() => "");
    if (text.includes("stream_options")) {
      const { stream_options: _counts, ...plain } = body;
      void _counts;
      r = await post(plain);
    }
  }
  if (!r.ok) {
    const text = await r.text().catch(() => "");
    let msg = r.statusText;
    try {
      const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
      msg = (typeof j.error === "string" ? j.error : j.error?.message) ?? (typeof j.message === "string" ? j.message : undefined) ?? msg;
    } catch {
      if (text) msg = text.slice(0, 200);
    }
    throw new ApiError(r.status, msg || "The model host rejected the request.", undefined);
  }
  const type = r.headers.get("content-type") ?? "";
  if (r.body && type.includes("event-stream")) {
    req.onWait?.({ phase: "queued", chars: 0 });
    return readStream(r.body, req.onText, req.onToolDraft, req.onUsage, req.onFinish, req.onWait);
  }
  const data = await r.json();
  const counted = usageOf((data as { usage?: unknown })?.usage);
  if (counted) req.onUsage?.(counted);
  const msg = messageOf(data);
  if (finishOf(data)) req.onFinish?.(finishOf(data));
  if (msg.content) req.onText?.(textOf(msg.content));
  return msg;
}

export { onServerKey };
