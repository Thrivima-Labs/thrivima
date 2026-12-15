/** Chat loop: send CAD context, run tool calls, send results back. */
import { ApiError, api } from "../api/http";
import { catalog } from "../partstudio/catalog";
import { studioContext, SYSTEM_PROMPT, type StudioSnapshot } from "./context";
import { isAnthropic, isOpenRouter, keyFields, loadAiSettings, openRouterHeaders, ready, workspaceOf, type AiSettings } from "./settings";
import { runTool, TOOL_DEFS, type StudioApi } from "./tools";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface ToolCall {
  id: string;
  function: { name: string; arguments: string };
}

interface LlmMessage {
  role: string;
  content?: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

function catalogHint(): Record<string, unknown>[] {
  try {
    return catalog().map((d) => ({
      kind: d.kind,
      label: d.label,
      summary: d.summary,
      params: d.params.map((p) => ({
        key: p.key,
        label: p.label,
        type: p.kind.type,
        select: p.kind.type === "refs" ? p.kind.select : undefined,
        options: p.kind.type === "choice" ? p.kind.options.map(([id]) => id) : undefined,
      })),
    }));
  } catch {
    return [];
  }
}

export async function complete(apiHandle: StudioApi, history: ChatMessage[], user: string, settings: AiSettings = loadAiSettings()): Promise<string> {
  if (!ready(settings)) throw new Error("Set a model and base URL in Assistant settings.");
  const snap = apiHandle.snapshot();
  const context = { ...studioContext(snap), feature_kinds: catalogHint() };
  const messages: LlmMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: `${user}\n\n<model_context>\n${JSON.stringify(context)}\n</model_context>` },
  ];
  for (let i = 0; i < 16; i++) {
    const msg = await oneTurn(settings, messages);
    messages.push(msg);
    const calls = msg.tool_calls ?? [];
    if (!calls.length) return (msg.content ?? "").trim() || "Done.";
    for (const call of calls) {
      const result = await runTool(apiHandle, call.function?.name ?? "", argsOf(call));
      messages.push({ role: "tool", tool_call_id: call.id || `call_${i}`, content: result });
    }
  }
  return "Reached the tool-step limit for this turn. The feature tree is as far as it got — say continue to keep going.";
}

async function oneTurn(settings: AiSettings, messages: LlmMessage[]): Promise<LlmMessage> {
  const body = {
    base_url: settings.baseUrl,
    ...keyFields(settings),
    model: settings.model,
    messages,
    tools: TOOL_DEFS,
    temperature: 0.2,
    ...(workspaceOf(settings) ? { workspace_id: workspaceOf(settings) } : {}),
  };
  try {
    const data = await api<Record<string, unknown>>("POST", "/ai/chat", body);
    return messageOf(data);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 404)) {
      return messageOf(await directChat(settings, messages));
    }
    throw e;
  }
}

async function directChat(settings: AiSettings, messages: LlmMessage[]): Promise<Record<string, unknown>> {
  const base = settings.baseUrl.replace(/\/$/, "");
  const url = /\/chat\/completions$/.test(base)
    ? base
    : /\/v1$/.test(base)
      ? `${base}/chat/completions`
      : `${base}/v1/chat/completions`;
  const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${settings.apiKey}` };
  const workspace = workspaceOf(settings);
  if (workspace && isAnthropic(settings)) headers["anthropic-workspace-id"] = workspace;
  if (isOpenRouter(settings)) Object.assign(headers, openRouterHeaders(globalThis.location?.origin));
  const r = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ model: settings.model, messages, tools: TOOL_DEFS, tool_choice: "auto", temperature: 0.2 }),
  });
  const data = await r.json().catch(() => ({})) as Record<string, unknown>;
  if (!r.ok) {
    const err = data as { error?: { message?: string } | string };
    const msg = typeof err.error === "string" ? err.error : err.error?.message ?? r.statusText;
    throw new Error(msg || "The model host rejected the request.");
  }
  return data;
}

function messageOf(data: Record<string, unknown>): LlmMessage {
  const choices = data.choices as { message?: LlmMessage & { function_call?: ToolCall["function"] } }[] | undefined;
  const msg = choices?.[0]?.message;
  if (!msg) throw new Error("The model returned no message.");
  if (!msg.tool_calls?.length && msg.function_call) {
    msg.tool_calls = [{ id: "call_0", function: msg.function_call }];
  }
  return msg;
}

function argsOf(call: ToolCall): string {
  const a = call.function?.arguments as unknown;
  if (typeof a === "string") return a;
  if (a && typeof a === "object") return JSON.stringify(a);
  return "{}";
}

export function snapshotLine(snap: StudioSnapshot): string {
  const n = snap.result?.bodies.length ?? 0;
  const sel = snap.selection.length;
  if (n === 0 && sel === 0) return "Empty Component";
  return `${n} part${n === 1 ? "" : "s"}${sel ? ` · ${sel} selected` : ""}`;
}
