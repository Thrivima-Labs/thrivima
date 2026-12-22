/**
 * The agent loop for one user request: ask the model, run its tool calls
 * through the validated toolset inside a transaction, feed the results back,
 * and repeat until it answers in words. Then commit everything as one undo
 * step. A request that is stopped, or fails on the way, keeps the steps that
 * worked in the same way, so minutes of modelling are not lost; one that
 * cannot succeed is rolled back and says why. Progress is reported step by
 * step for the panel.
 */
import { lengthUnitOf, type ToolResult } from "@graphicad/ai-core";
import { orderedTabs } from "../../doc/types";
import { catalog } from "../../partstudio/catalog";
import { studioContext } from "../context";
import type { FeaCardSummary } from "../../partstudio/analysis/feaStore";
import { limitOf, type LimitInfo } from "../platform";
import type { ChatAttachment } from "./attachments";
import { summarizeChanges, type ChangeSummary } from "./changes";
import type { AgentHost } from "./host";
import { textOf, type ChatModel, type ContentPart, type LlmMessage } from "./llm";
import { currentLanguageName } from "../../i18n";
import { systemPrompt } from "./prompt";
import { dispatch, SCHEMA_TOOL, tierAgentTools, withSchemaOnMisfit } from "./tiers";
import { buildToolset, type Toolset } from "./toolset";
import { AgentTransaction } from "./transaction";
import { CONTEXT_BUDGET_CHARS, messagesSize, trimMessages } from "./trim";

export interface ChatTurn {
  role: "user" | "assistant";
  /** R7-G: a user turn with attachments carries content parts. */
  content: string | ContentPart[];
}

export type StepStatus = "running" | "ok" | "error" | "confirm";

export interface Step {
  id: string;
  tool: string;
  /** What it does, in words: "Add extrude", "Find faces". */
  title: string;
  status: StepStatus;
  /** One line: the tool's summary, or its error. */
  detail?: string;
  mutates: boolean;
}

export interface AgentLimits {
  /** Model round trips per request. */
  maxTurns: number;
  /** Failed changes in a row before the request is abandoned. */
  maxFailures: number;
  /** Characters of messages sent per turn before older tool results are shortened (trim.ts). */
  contextChars: number;
  /**
   * Input tokens (estimated, ~4 characters each, tool list included) one request may send over all its
   * steps before it stops and offers Continue: a runaway loop costs this much at most.
   */
  maxInputTokens: number;
}

export const DEFAULT_LIMITS: AgentLimits = { maxTurns: 30, maxFailures: 4, contextChars: CONTEXT_BUDGET_CHARS, maxInputTokens: 2_000_000 };

export interface AgentEvents {
  onStep?(step: Step): void;
  /** The model's words so far in this turn (streamed where the host streams). */
  onText?(text: string): void;
  /** A tool call the model is still writing (its step's title, characters so far); null once it has arrived. */
  onDraft?(draft: { title: string; chars: number } | null): void;
}

export interface AgentOutcome {
  reply: string;
  steps: Step[];
  /** What was committed; null when nothing changed. */
  changes: ChangeSummary | null;
  /** Set when the request was rolled back: why. */
  rolledBack?: string;
  /** The model asked the user to confirm a deletion. */
  needsConfirmation?: boolean;
  stopped?: boolean;
  /**
   * The request stopped before it finished (Stop, the step budget ran out, the same change
   * kept failing, or the model or network failed) with work already staged. The work
   * is kept as one undo step (not rolled back) and the user can continue from the
   * current document state.
   */
  stoppedByLimit?: boolean;
  /** Structured HTTP 402 AI allowance/Turnstile limit that stopped the request after committing partial work. */
  limit?: LimitInfo;
  /** Actionable recovery hint when a request made no changes (e.g. pick a face with @ or retry with another model). */
  noChangeHint?: string;
  /** Visual FEA preview card from the latest `run_fea` in this turn, if any. */
  fea?: FeaCardSummary;
}

const GEOM_TOOLS = /^(create_sketch|edit_sketch|find_faces|find_edges|add_extrude|add_revolve|add_sweep|add_loft|add_fillet|add_chamfer|add_hole|add_plane|add_shell|add_rib|add_draft|add_boolean|add_feature|edit_feature)$/;
const GEOM_WORDS = /\b(face|plane|edge|sketch|profile|region|body|solid|boolean|cut|intersect|reference|ref|not found|non-planar|select|target|shell|fillet|chamfer)\b/i;

/**
 * Explain why an assistant run ended without changing the model, plus a concrete next step
 * (such as selecting the target face with @ or retrying with another model).
 */
export function diagnoseNoChange(
  steps: readonly Step[],
  opts?: { supportsMentions?: boolean },
): { summary: string; tip: string } {
  const failed = steps.filter((s) => s.status === "error");
  const lastFail = failed.at(-1);
  const rawDetail = lastFail?.detail?.replace(/\s+/g, " ").trim() ?? "";
  const detail = rawDetail.length > 200 ? `${rawDetail.slice(0, 199)}…` : rawDetail;
  const geomRelated =
    failed.some((s) => GEOM_TOOLS.test(s.tool) || GEOM_WORDS.test(s.detail ?? ""))
    || steps.some((s) => /^(find_faces|find_edges|create_sketch|list_features|list_bodies)$/.test(s.tool));
  const mentions = opts?.supportsMentions !== false;
  const tip = geomRelated && mentions
    ? "Tip: click the face or feature you want to edit and reference it with @, or retry with another model."
    : mentions
      ? "Tip: reference the target part or feature with @, break the edit into a smaller step, or retry with another model."
      : "Tip: break the edit into a smaller step, or retry with another model.";
  const summary = lastFail
    ? detail
      ? `Couldn't apply the edit — ${lastFail.title} failed: ${detail}`
      : `Couldn't apply the edit — ${lastFail.title} failed.`
    : steps.length > 0
      ? `The assistant inspected the model (${steps.length} ${steps.length === 1 ? "step" : "steps"}) but didn't make any edits.`
      : "I didn't change anything.";
  return { summary, tip };
}

/**
 * Empty answers in a row (no words, no tool call) the model is asked to carry on from. Reasoning models
 * send one after only thinking, and some hosts when a tool call came out malformed; asking again usually works.
 */
const MAX_EMPTY_REPLIES = 2;

/** Why an empty answer was empty, when the provider's finish reason says more than "it ended". */
function emptyCause(finish: string): string | null {
  if (/malformed|function_call_filter|unexpected_tool/i.test(finish)) return "its tool call was malformed";
  if (/length|max_tokens/i.test(finish)) return "it ran out of room for its answer";
  if (/content_filter|safety|recitation|refusal/i.test(finish)) return "the provider filtered its answer";
  return null;
}

/** What the model is told after an empty answer. It may have had nothing to change, so answering in words is as good. */
function carryOn(finish: string): string {
  const cause = emptyCause(finish);
  return `Your last reply was empty${cause ? ` (${cause})` : ""}: no text and no tool call reached the user. Continue the request from here: call the next tool with valid arguments, or, if nothing should change or you are missing something, say so in words.`;
}

/** The user's words allow a destructive change: they asked for it, or said go ahead. */
export function allowsDestructive(text: string): boolean {
  return /\b(delete|remove|erase|clear|get rid|drop|discard|yes|yeah|yep|go ahead|confirm(ed)?|proceed|do it|sure|ok(ay)?)\b/i.test(text);
}

const TITLES: Record<string, string> = {
  create_sketch: "Sketch",
  edit_sketch: "Edit sketch",
  add_feature: "Add feature",
  edit_feature: "Edit feature",
  delete_feature: "Delete",
  set_variable: "Set variable",
  delete_variable: "Remove variable",
  set_configuration_value: "Configuration value",
  list_features: "Read the feature tree",
  get_feature: "Read a feature",
  list_bodies: "Read the parts",
  find_faces: "Find faces",
  find_edges: "Find edges",
  measure: "Measure",
  list_variables: "Read variables",
  get_feature_catalog: "Read the feature catalogue",
  list_commands: "List commands",
  run_command: "Run a command",
  open_tab: "Open tab",
  work_in_component: "Switch component",
  read_canvas: "Read canvas",
  annotate_canvas: "Annotate canvas",
  link_canvas_to_cad: "Link canvas to CAD",
  [SCHEMA_TOOL]: "Look up a tool",
};

export function stepTitle(tool: string): string {
  if (TITLES[tool]) return TITLES[tool];
  if (tool.startsWith("add_")) {
    const kind = tool.slice(4);
    let label: string | undefined;
    try {
      label = catalog().find((d) => d.kind === kind)?.label;
    } catch {
      label = undefined;
    }
    return `Add ${(label ?? kind.replace(/_/g, " ")).toLowerCase()}`;
  }
  return tool.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

function contextMessage(tx: AgentTransaction, prompt: string): string {
  const snap = tx.snapshot();
  let context: Record<string, unknown>;
  try {
    context = studioContext(snap);
  } catch {
    context = {};
  }
  const vars = snap.ps.variables ?? {};
  context.variables = Object.keys(vars).length ? vars : undefined;
  if (snap.ps.configurations && Object.keys(snap.ps.configurations).length) context.configurations = snap.ps.configurations;
  const doc = tx.doc();
  context.document_tabs = orderedTabs(doc).map((t) => ({ id: t.id, name: t.name, type: t.kind.type, ...(t.id === tx.tabId() ? { active: true } : {}) }));
  if (doc.variables && Object.keys(doc.variables).length) context.document_variables = doc.variables;
  const ro = tx.readOnlyReason();
  const nk = tx.kernelReason();
  if (ro) context.read_only = ro;
  if (nk) context.no_kernel = nk;
  return `${prompt}\n\n<model_context>\n${JSON.stringify(context)}\n</model_context>`;
}

/**
 * R7-G: a result with an image (view_canvas) is text and the image; the
 * server hands the image to the provider in its own way (ai_attach.rs).
 */
function resultContent(r: ToolResult): string | ContentPart[] {
  const img = r.image as { media_type?: string; data?: string } | undefined;
  if (!img?.data || !img.media_type) return resultText(r);
  const { image: _image, ...rest } = r;
  void _image;
  return [{ type: "text", text: resultText({ ...rest, image: "attached below" }) }, { type: "image_url", image_url: { url: `data:${img.media_type};base64,${img.data}` } }];
}

/** The tool result as the model reads it: compact JSON. */
function resultText(r: ToolResult): string {
  try {
    return JSON.stringify(r);
  } catch {
    return JSON.stringify({ ok: r.ok, error: "The result could not be serialised." });
  }
}

/**
 * What one request works on: the tools the model may call, the words that
 * frame it, and the staging that keeps the work until it is committed as one
 * undo step or rolled back. The Component's is built from its AgentHost;
 * another tab (OpenSCAD) brings its own.
 */
export interface AgentWorkspace {
  system: string;
  /** The user's message as the model reads it: their words and the context. */
  context(prompt: string): string;
  /** Optional extra multimodal content parts (e.g. an annotated Canvas PNG snapshot) attached to the user turn. */
  contextParts?(prompt: string): Promise<ContentPart[] | null> | ContentPart[] | null;
  toolset: Pick<Toolset, "functions" | "run" | "isMutating">;
  /** The tools every request declares in full when the toolset is split (tiers.ts); the Assistant's own set otherwise. */
  coreTools?: ReadonlySet<string>;
  /** Voice (Gemini Live) here: its spoken rules instead of the Component's, and which tools it may call. */
  voice?: { rules: string; tool?(name: string): boolean };
  /** The step's title in the panel; the Component's titles otherwise. */
  stepTitle?(tool: string): string;
  /** Before each tool call: carry on top of edits made by others, or say why the request must stop. */
  syncExternal(): Promise<{ note?: string; conflict?: string }>;
  /** Save the staged work as one step: what changed, null when nothing did, false when the document refused it. */
  commit(): ChangeSummary | null | false;
  rollback(): void;
  /** Optional visual FEA preview card captured during this request. */
  latestFeaCard?(): FeaCardSummary | null;
}

export type WorkspaceFactory = (o: { signal?: AbortSignal; allowDestructive: () => boolean; attachments?: readonly ChatAttachment[] }) => AgentWorkspace | Promise<AgentWorkspace>;

/** The Component's workspace: the validated feature tools inside an AgentTransaction. Voice (ai/voice) opens one per spoken request. */
export async function partStudioWorkspace(host: AgentHost, o: { signal?: AbortSignal; allowDestructive: () => boolean; attachments?: readonly ChatAttachment[] }): Promise<AgentWorkspace> {
  // Wait for any rebuild already running, so the baseline statuses are current.
  try {
    await host.waitIdle();
  } catch {
    /* the host keeps the last result */
  }
  const tx = new AgentTransaction(host, { signal: o.signal, allowDestructive: o.allowDestructive });
  const before = tx.doc();
  return {
    system: systemPrompt({ readOnly: !!tx.readOnlyReason(), noKernel: !!tx.kernelReason(), units: lengthUnitOf(before), language: currentLanguageName() }),
    context: (prompt) => contextMessage(tx, prompt),
    toolset: buildToolset(tx, o.attachments),
    syncExternal: () => tx.syncExternal(),
    rollback: () => tx.rollback(),
    latestFeaCard: () => tx.latestFeaCard,
    commit: () => {
      const staged = tx.changes;
      if (!staged.length) {
        tx.commit();
        return null;
      }
      const summary = summarizeChanges(staged.map((s) => s.op), before, tx.result, tx.originTabId(), (kind) => {
        try {
          return catalog().find((d) => d.kind === kind)?.label ?? kind;
        } catch {
          return kind;
        }
      });
      // History and the change card say the same thing.
      return tx.commit(summary.title) ? summary : false;
    },
  };
}

export interface RunOptions {
  /** The Component the request works on; or `workspace` for another tab. */
  host?: AgentHost;
  workspace?: WorkspaceFactory;
  model: ChatModel;
  history: readonly ChatTurn[];
  prompt: string;
  signal?: AbortSignal;
  events?: AgentEvents;
  limits?: Partial<AgentLimits>;
  /** R7-G: files attached to this message (content parts the server expands). */
  attachments?: ContentPart[];
  /** Every attachment of this chat, passed directly into the workspace's attachment tools without module globals. */
  chatAttachments?: readonly ChatAttachment[];
  /** Declare every tool in full (comparisons and evals); otherwise the common ones and the rest through tool_schema / use_tool. */
  allTools?: boolean;
}

export async function runAgent(o: RunOptions): Promise<AgentOutcome> {
  const limits = { ...DEFAULT_LIMITS, ...o.limits };
  const allow = allowsDestructive(o.prompt);
  const opts = { signal: o.signal, allowDestructive: () => allow, attachments: o.chatAttachments };
  const ws = o.workspace ? await o.workspace(opts) : await partStudioWorkspace(o.host!, opts);
  const toolset = ws.toolset;
  const titleOf = (name: string) => ws.stepTitle?.(name) ?? stepTitle(name);
  const steps: Step[] = [];
  const userText = ws.context(o.prompt);
  const ctxParts = (await ws.contextParts?.(o.prompt)) ?? [];
  const allParts = [...ctxParts, ...(o.attachments ?? [])];
  // Every step of this message carries it: a guest's limit counts messages, not steps.
  const requestId = globalThis.crypto?.randomUUID?.() ?? `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  // The common tools in full and the rest listed by name: every step resends the declared list.
  const tiers = tierAgentTools(toolset.functions, { full: o.allTools, core: ws.coreTools });
  const toolsChars = JSON.stringify(tiers.tools).length;
  // Tools whose full parameters the model has already been given in this request.
  const shown = new Set<string>();
  let sentTokens = 0;
  const messages: LlmMessage[] = [
    { role: "system", content: tiers.catalogue ? `${ws.system}\n\n${tiers.catalogue}` : ws.system },
    ...o.history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: allParts.length ? [{ type: "text", text: userText }, ...allParts] : userText },
  ];
  // This request's own message: trimming never touches it or the system prompt.
  let mine = messages.length - 1;
  let failures = 0;
  let lastError = "";
  let needsConfirmation = false;
  let empties = 0;
  let n = 0;

  const finish = (reply: string, rollback?: string): AgentOutcome => {
    const fea = ws.latestFeaCard?.() ?? undefined;
    if (rollback !== undefined) {
      ws.rollback();
      return { reply, steps, changes: null, rolledBack: rollback, ...(fea ? { fea } : {}) };
    }
    const summary = ws.commit();
    if (summary === false) {
      return { reply: `${reply}\n\nThe document refused the changes (it may have been edited meanwhile), so nothing was saved. Try again.`.trim(), steps, changes: null, rolledBack: "The document refused the changes.", ...(fea ? { fea } : {}) };
    }
    return { reply, steps, changes: summary, needsConfirmation, ...(fea ? { fea } : {}) };
  };

  // Whether finished work is staged: worth keeping when the request stops early.
  const worked = () => steps.some((s) => s.mutates && s.status === "ok");
  const keep = (why: string): AgentOutcome => {
    const out = finish(why);
    return out.changes ? { ...out, stoppedByLimit: true } : out;
  };

  // Stop saves inside the abort itself, not when the awaited call gives up later: signing out, closing the page and
  // leaving a local document all stop requests on their way out, and a moment later nothing can be saved. What is
  // staged has been checked, and the call in flight is refused by the closed transaction.
  let stopped: AgentOutcome | null = null;
  let ended = false;
  const onStop = () => {
    if (ended || !worked()) return;
    for (const s of steps) if (s.status === "running") s.status = "error";
    stopped = { ...keep("Stopped. The steps that finished are kept as one step — press Continue to carry on from here, or Undo to remove them."), stopped: true };
  };
  o.signal?.addEventListener("abort", onStop, { once: true });

  try {
    for (let turn = 0; turn < limits.maxTurns; turn++) {
      let text = "";
      const before = messages.length;
      trimMessages(messages, mine, limits.contextChars);
      mine -= before - messages.length;
      if (sentTokens > limits.maxInputTokens) {
        const why = `Stopped: this request has sent about ${Math.round(sentTokens / 1e5) / 10}M tokens to the model.`;
        if (worked()) return keep(`${why} The work so far is kept as one step — press Continue to carry on from here, or ask for one part at a time.`);
        return { ...finish(`${why} Nothing was changed. Try asking for one part at a time.`, why), noChangeHint: diagnoseNoChange(steps).tip };
      }
      sentTokens += Math.round((messagesSize(messages) + toolsChars) / 4);
      let cut = "";
      const msg = await o.model({
        messages,
        tools: tiers.tools,
        signal: o.signal,
        requestId,
        onFinish: (reason) => {
          cut = reason;
        },
        onText: (d) => {
          text += d;
          o.events?.onText?.(text);
        },
        onToolDraft: (d) => o.events?.onDraft?.({ title: titleOf(d.name), chars: d.chars }),
      });
      o.events?.onDraft?.(null);
      messages.push(msg);
      const calls = msg.tool_calls ?? [];
      const said = textOf(msg.content);
      if (!calls.length) {
        const finalText = (said || text).trim();
        const cause = emptyCause(cut);
        // Silence after finished work means "done", unless the provider says the answer was cut off.
        if (!finalText && (!worked() || cause)) {
          if (empties < MAX_EMPTY_REPLIES) {
            empties++;
            // The empty message itself is dropped: some providers refuse one in the history.
            messages.pop();
            messages.push({ role: "user", content: carryOn(cut) });
            continue;
          }
          const why = `The model stopped without an answer${cause ? `: ${cause}` : ""}.`;
          if (worked()) return keep(`${why} The work so far is kept as one step — press Continue to carry on from here.`);
          const failed = steps.some((s) => s.status === "error");
          return failed
            ? { ...finish(diagnoseNoChange(steps).summary), noChangeHint: diagnoseNoChange(steps).tip }
            : { ...finish(`${why} Nothing was changed.`), noChangeHint: "Tip: retry, or try another model." };
        }
        if (worked()) return finish(finalText || "Done.");
        const diag = diagnoseNoChange(steps);
        if (steps.some((s) => s.status === "error")) {
          return { ...finish(finalText), noChangeHint: diag.tip };
        }
        return finish(finalText);
      }
      empties = 0;
      if (said.trim()) o.events?.onText?.(said.trim());
      for (const call of calls) {
        if (o.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const asked = call.function?.name ?? "";
        const d = dispatch(tiers, asked, call.function?.arguments ?? "{}");
        if (d.kind === "answer") {
          // tool_schema (or a use_tool that names no call): answered here, nothing runs.
          const step: Step = { id: `s${++n}`, tool: asked, title: titleOf(asked), status: d.result.ok ? "ok" : "error", mutates: false, ...(d.result.ok ? {} : { detail: String(d.result.error ?? "Failed") }) };
          steps.push(step);
          o.events?.onStep?.({ ...step });
          for (const t of (d.result.tools as { name?: string }[] | undefined) ?? []) if (t.name) shown.add(t.name);
          messages.push({ role: "tool", tool_call_id: call.id, content: resultText(d.result) });
          continue;
        }
        const name = d.name;
        // Someone else may have edited the document since the last call: carry on top of it, or stop.
        const sync = await ws.syncExternal();
        if (sync.conflict) return finish(sync.conflict, sync.conflict);
        const step: Step = { id: `s${++n}`, tool: name, title: titleOf(name), status: "running", mutates: toolset.isMutating(name) };
        steps.push(step);
        o.events?.onStep?.({ ...step });
        const result = withSchemaOnMisfit(tiers, name, await toolset.run(name, d.args), shown);
        if (sync.note) result.document_changed = sync.note;
        if (o.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        step.status = result.ok ? "ok" : result.needs_confirmation ? "confirm" : "error";
        step.detail = result.ok ? String(result.summary ?? "") || undefined : String(result.error ?? "Failed");
        o.events?.onStep?.({ ...step });
        messages.push({ role: "tool", tool_call_id: call.id, content: resultContent(result) });
        if (result.needs_confirmation) needsConfirmation = true;
        if (!result.ok && step.mutates && !result.needs_confirmation) {
          failures++;
          lastError = step.detail ?? "";
        } else if (result.ok && step.mutates) {
          failures = 0;
        }
      }
      if (failures >= limits.maxFailures) {
        // Failed attempts are never staged, so what is staged is the work that succeeded:
        // keep it and let the user carry on, rather than lose everything to one stuck step.
        if (worked()) return keep(`The last change kept failing (${failures} attempts in a row). Last error: ${lastError}\n\nThe steps that worked are kept as one step — press Continue to try again from here, or Undo to remove them.`);
        const why = `The change kept failing (${failures} attempts in a row), so nothing was kept. Last error: ${lastError}`;
        return { ...finish(why, why), noChangeHint: diagnoseNoChange(steps).tip };
      }
    }
    // The step budget ran out with work already staged: keep it as one undo step and offer
    // to carry on, instead of throwing away minutes of modelling. `finish` commits; it only
    // rolls back when the document refuses the changes.
    return keep(`Stopped after ${limits.maxTurns} steps. The work so far is kept as one step — press Continue to carry on from here, or ask for one part at a time.`);
  } catch (e) {
    if (o.signal?.aborted || (e instanceof DOMException && e.name === "AbortError")) {
      if (stopped) return stopped;
      ws.rollback();
      for (const s of steps) if (s.status === "running") s.status = "error";
      return { reply: "", steps, changes: null, stopped: true, rolledBack: "Stopped. Nothing was changed." };
    }
    // The model or the network failed mid-request: keep what was already built.
    if (worked()) {
      const limit = limitOf(e);
      if (limit) {
        const out = finish("");
        return { ...out, limit };
      }
      const reason = e instanceof Error && e.message ? e.message : String(e);
      return keep(`The assistant stopped with an error: ${reason}\n\nThe work so far is kept as one step — press Continue to carry on from here.`);
    }
    ws.rollback();
    throw e;
  } finally {
    ended = true;
    o.signal?.removeEventListener("abort", onStop);
  }
}
