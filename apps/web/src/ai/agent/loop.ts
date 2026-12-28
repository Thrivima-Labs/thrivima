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
import { docFingerprint, summarizeChanges, type ChangeSummary } from "./changes";
import { planAutoNameComponent } from "./autoName";
import { displayPartName, partsMap } from "../../partstudio/partProps";
import { gives, isOutline, onlyDraws } from "./delivered";
import type { AgentHost } from "./host";
import { everydayJob } from "./everyday";
import { newRequestId, textOf, type ChatModel, type ContentPart, type LlmMessage } from "./llm";
import { currentLanguageName } from "../../i18n";
import { ownWords, PLAIN_REMINDER, plainRules, tidyPlain, usedOwnUnit } from "./plain";
import { systemPrompt } from "./prompt";
import { type AgentTiers, dispatch, SCHEMA_TOOL, tierAgentTools, withSchemaOnMisfit } from "./tiers";
import { buildToolset, type Toolset } from "./toolset";
import { AgentTransaction } from "./transaction";
import { CONTEXT_BUDGET_CHARS, lastExchange, messagesSize, trimMessages } from "./trim";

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
  /** It hands over something besides a change to the design: at once, or with the request's good end (delivered.ts). */
  gives?: "now" | "end";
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

/**
 * What is known while the model has shown nothing yet, so a wait of minutes can be told honestly: asking (sent, no
 * sign yet), queued (the host has it and has not begun), thinking (it is reasoning; `chars` grows as it does).
 */
export interface WaitSignal {
  phase: "asking" | "queued" | "thinking";
  /** Characters of reasoning so far. The text itself is never passed on: it is not meant for people. */
  chars: number;
  /** Which of the request's model answers is awaited: 1 is the first. */
  answer: number;
  /** The last answer came back empty (it thought until it ran out of room), so the model was asked again. */
  again: boolean;
}

/** Reasoning arrives a few characters at a time; the panel needs to hear of it now and then. */
const THINKING_STEP = 400;

export interface AgentEvents {
  onStep?(step: Step): void;
  /** The model is being waited for; null as soon as it writes words, writes a tool call or has answered. */
  onWait?(wait: WaitSignal | null): void;
  /** The model's words so far in this turn (streamed where the host streams). */
  onText?(text: string): void;
  /** A tool call the model is still writing (its step's title, characters so far); null once it has arrived. */
  onDraft?(draft: { title: string; chars: number } | null): void;
  /** A rebuild waits for the connection to come back (patient.ts); false once it goes on. */
  onOffline?(gone: boolean): void;
}

export interface AgentOutcome {
  reply: string;
  steps: Step[];
  /** What was committed; null when nothing changed. */
  changes: ChangeSummary | null;
  /**
   * All that was committed is lines without a shape. They are kept because a limit stopped the request there, and one
   * that goes on would pay for them again; to the person nothing is made yet, so its coins come back (delivered.ts).
   */
  outline?: true;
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

/** The provider cut the answer off at its output limit. A reasoning model's thinking counts against it. */
const OUT_OF_ROOM = /length|max_tokens/i;

/** Why an empty answer was empty, when the provider's finish reason says more than "it ended". */
function emptyCause(finish: string): string | null {
  if (/malformed|function_call_filter|unexpected_tool/i.test(finish)) return "its tool call was malformed";
  if (OUT_OF_ROOM.test(finish)) return "it ran out of room for its answer";
  if (/content_filter|safety|recitation|refusal/i.test(finish)) return "the provider filtered its answer";
  return null;
}

/** What the model is told after an empty answer. It may have had nothing to change, so answering in words is as good. */
function carryOn(finish: string): string {
  // Told only to continue, a model that thought until the room ran out thinks as long again.
  if (OUT_OF_ROOM.test(finish)) return "You ran out of room while still planning, so nothing reached the user. Do not plan further: take the simplest sensible design and send its tool calls now, or answer in words if nothing should change.";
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

function contextMessage(tx: AgentTransaction, prompt: string, everyday = false): string {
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
  if (everyday) {
    // The everyday rules say how to work, for the tools it declares; these hints name others.
    delete context.how_to_edit;
    delete context.world;
    if (!snap.ps.features || !Object.keys(snap.ps.features).length) return `${prompt}\n\n<model_context>\nThe design is empty.\n</model_context>`;
  }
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
  /** An everyday request (everyday.ts): the small tool set, and little thinking asked for. */
  everyday?: boolean;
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
  /** It began with nothing and there is still nothing with a shape (a sketch, a variable), though shapes can be built here. */
  shapeless?(): boolean;
  /** All it did so far is draw lines that no shape uses yet, in a new design or an old one, though shapes can be built here. */
  onlyDrew?(): boolean;
}

export type WorkspaceFactory = (o: { signal?: AbortSignal; allowDestructive: () => boolean; attachments?: readonly ChatAttachment[] }) => AgentWorkspace | Promise<AgentWorkspace>;

/** The Component's workspace: the validated feature tools inside an AgentTransaction. Voice (ai/voice) opens one per spoken request. */
export async function partStudioWorkspace(
  host: AgentHost,
  o: { signal?: AbortSignal; allowDestructive: () => boolean; attachments?: readonly ChatAttachment[]; plain?: boolean; /** The request, when it may be an everyday one. */ everydayFor?: { prompt: string; attachments: number } },
): Promise<AgentWorkspace> {
  // Wait for any rebuild already running, so the baseline statuses are current.
  try {
    await host.waitIdle();
  } catch {
    /* the host keeps the last result */
  }
  const tx = new AgentTransaction(host, { signal: o.signal, allowDestructive: o.allowDestructive });
  const before = tx.doc();
  const units = lengthUnitOf(before);
  const fromNothing = !tx.snapshot().features.length;
  // Work in another Component is work: only what this tab alone has counts as nothing.
  const shapeless = () =>
    fromNothing && !tx.kernelReason() && tx.regen()?.bodies.length === 0
    && tx.snapshot().features.every(isOutline)
    && tx.changes.every((c) => (c.op as { tab?: unknown }).tab === tx.originTabId());
  const everyday = !!o.everydayFor && !tx.readOnlyReason() && !tx.kernelReason() && everydayJob({ ...o.everydayFor, features: tx.snapshot().features, units });
  let lastPrompt = o.everydayFor?.prompt ?? "";
  return {
    system: systemPrompt({ readOnly: !!tx.readOnlyReason(), noKernel: !!tx.kernelReason(), units, language: currentLanguageName(), plain: o.plain, everyday }),
    everyday,
    context: (prompt) => {
      lastPrompt = ownWords(prompt);
      return contextMessage(tx, prompt, everyday);
    },
    toolset: buildToolset(tx, o.attachments),
    syncExternal: () => tx.syncExternal(),
    rollback: () => tx.rollback(),
    latestFeaCard: () => tx.latestFeaCard,
    shapeless,
    onlyDrew: () => shapeless() || (!tx.kernelReason() && onlyDraws(tx.changes.map((c) => c.op))),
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
      // Give any default-named Component ("Component 1", "Part Studio 1", …) an intelligent name
      // inside this same single undo step, while strictly preserving any user-chosen tab name.
      if (!tx.readOnlyReason()) {
        const snap = tx.snapshot();
        const bodyNames = (snap.result?.bodies ?? []).map((b) => displayPartName(b.name, partsMap(snap.ps)[b.id]));
        const tabIds = [...new Set([tx.originTabId(), tx.tabId()])];
        let renamed = false;
        for (const tid of tabIds) {
          const hit = planAutoNameComponent(tx.result, tid, {
            prompt: lastPrompt,
            partNames: tid === tx.tabId() ? bodyNames : undefined,
          });
          if (hit && tx.stageRenameTab(hit.tab, hit.name)) renamed = true;
        }
        if (renamed) summary.docFingerprint = docFingerprint(tx.result);
      }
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
  /**
   * The reader has never used CAD (a phone's simple view): short replies in everyday words and centimetres, in the
   * language they wrote in (plain.ts). A new or small Component then also gets the everyday tool set.
   */
  plain?: boolean;
  /** Whether a small Component request may use the everyday tool set (everyday.ts); `plain` decides when left out. For evals. */
  everyday?: boolean;
  /** The id its steps go by, when its first one was sent before this run began (early.ts); a new one otherwise. */
  requestId?: string;
}

/** A request ready to be asked: what it works on, the tools it declares and the messages of its first step. */
export interface OpenedRun {
  ws: AgentWorkspace;
  tiers: AgentTiers;
  messages: LlmMessage[];
  /** An everyday thing needs no long plan. */
  light: boolean;
}

/** Everything before the first question to the model. early.ts asks it ahead of the design's screen, so both say the same. */
export async function openRun(o: Omit<RunOptions, "model" | "events" | "limits">): Promise<OpenedRun> {
  const allow = allowsDestructive(o.prompt);
  const opts = { signal: o.signal, allowDestructive: () => allow, attachments: o.chatAttachments };
  const mayBeEveryday = (o.everyday ?? o.plain) && !o.allTools;
  const files = (o.attachments?.length ?? 0) + (o.chatAttachments?.length ?? 0);
  const ws = o.workspace
    ? await o.workspace(opts)
    : await partStudioWorkspace(o.host!, { ...opts, plain: o.plain, ...(mayBeEveryday ? { everydayFor: { prompt: o.prompt, attachments: files } } : {}) });
  const userText = o.plain ? `${ws.context(o.prompt)}\n\n${PLAIN_REMINDER}` : ws.context(o.prompt);
  const ctxParts = (await ws.contextParts?.(o.prompt)) ?? [];
  const allParts = [...ctxParts, ...(o.attachments ?? [])];
  // The common tools in full and the rest listed by name: every step resends the declared list.
  const tiers = tierAgentTools(ws.toolset.functions, { full: o.allTools, core: ws.coreTools, everyday: ws.everyday });
  const messages: LlmMessage[] = [
    { role: "system", content: [ws.system, tiers.catalogue, o.plain ? plainRules(currentLanguageName()) : ""].filter(Boolean).join("\n\n") },
    ...o.history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: allParts.length ? [{ type: "text", text: userText }, ...allParts] : userText },
  ];
  return { ws, tiers, messages, light: !!ws.everyday };
}

/** Lets the page draw, and hear a finger, between two pieces of work. Not by a timer: those wait a second in a tab out of sight. */
const breathe = (): Promise<void> =>
  new Promise((go) => {
    const c = new MessageChannel();
    c.port1.onmessage = () => {
      c.port1.close();
      go();
    };
    c.port2.postMessage(0);
  });

export async function runAgent(o: RunOptions): Promise<AgentOutcome> {
  const outcome = await run(o);
  // The design is drawn before the chat says it is there: on a cheap phone each is work enough for one go.
  if (o.plain) await breathe();
  return outcome;
}

async function run(o: RunOptions): Promise<AgentOutcome> {
  const limits = { ...DEFAULT_LIMITS, ...o.limits };
  const opened = await openRun(o);
  if (o.plain) await breathe();
  const { ws, tiers, messages } = opened;
  // Someone who gave millimetres or inches, now or earlier in the chat, is answered in them.
  const keepUnits = !!o.plain && (usedOwnUnit(ownWords(o.prompt)) || o.history.some((m) => m.role === "user" && usedOwnUnit(ownWords(textOf(m.content)))));
  const words = (s: string) => (o.plain ? tidyPlain(s, keepUnits) : s);
  const toolset = ws.toolset;
  const titleOf = (name: string) => ws.stepTitle?.(name) ?? stepTitle(name);
  const steps: Step[] = [];
  // Every step of this message carries it: a guest's limit counts messages, not steps.
  const requestId = o.requestId ?? newRequestId();
  const toolsChars = JSON.stringify(tiers.tools).length;
  // Tools whose full parameters the model has already been given in this request.
  const shown = new Set<string>();
  const customTokenLimit = o.limits?.maxInputTokens !== undefined;
  let sentTokens = 0;
  let effectiveTokens = 0;
  let prevTurnChars = 0;
  // This request's own message: trimming never touches it or the system prompt.
  let mine = messages.length - 1;
  let failures = 0;
  let lastError = "";
  let needsConfirmation = false;
  let empties = 0;
  let n = 0;
  // One that keeps failing does need a plan, so it gets the host's own effort back.
  let light = opened.light;

  const edited = () => steps.some((s) => s.mutates && s.status === "ok");
  /**
   * Lines and no shape. To someone who draws in CAD a sketch is work; on the simple view it is a flat outline that
   * cannot be saved, printed or even named, so there it counts as nothing made and is taken away again.
   */
  const onlyLines = () => !!o.plain && edited() && !!ws.shapeless?.();
  const finish = (reply: string, rollback?: string, keepLines = false): AgentOutcome => {
    const fea = ws.latestFeaCard?.() ?? undefined;
    if (rollback === undefined && !keepLines && onlyLines()) {
      ws.rollback();
      // A question may come first: it is asked, and nothing has failed.
      return { reply, steps, changes: null, ...(/[?？؟]/.test(reply) ? {} : { rolledBack: "Nothing with a shape was made." }) };
    }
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
  const worked = () => edited() && !onlyLines();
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
      const trimmed = trimMessages(messages, mine, limits.contextChars);
      mine -= before - messages.length;
      // Prompt caching (Claude & Gemini): an untrimmed prefix from the prior turn is read from cache (~10% input cost).
      // Enforce raw maxInputTokens when explicitly overridden by caller/tests; under the default 2M budget, weight
      // cached prefix tokens at 0.15x while still capping raw volume at 3x so runaway loops always stop safely.
      const overBudget = customTokenLimit
        ? sentTokens > limits.maxInputTokens
        : effectiveTokens > limits.maxInputTokens || sentTokens > limits.maxInputTokens * 3;
      if (overBudget) {
        const rawM = Math.round(sentTokens / 1e5) / 10;
        const effK = Math.round(effectiveTokens / 1000);
        const why = customTokenLimit
          ? `Stopped: this request has sent about ${rawM}M tokens to the model.`
          : `Stopped: this request has sent about ${rawM}M tokens (~${effK}k effective after prompt caching) to the model.`;
        if (worked()) return keep(`${why} The work so far is kept as one step — press Continue to carry on from here, or ask for one part at a time.`);
        return { ...finish(`${why} Nothing was changed. Try asking for one part at a time.`, why), noChangeHint: diagnoseNoChange(steps).tip };
      }
      const turnChars = messagesSize(messages) + toolsChars;
      const turnTokens = Math.round(turnChars / 4);
      const cachedTokens = prevTurnChars > 0 && trimmed === 0 ? Math.round(Math.min(prevTurnChars, turnChars) / 4) : 0;
      const uncachedTokens = Math.max(0, turnTokens - cachedTokens);
      sentTokens += turnTokens;
      effectiveTokens += uncachedTokens + Math.round(cachedTokens * 0.15);
      prevTurnChars = turnChars;
      let ended = "";
      let waiting = true;
      let told = 0;
      const wait = (phase: WaitSignal["phase"], chars: number) => {
        if (waiting) o.events?.onWait?.({ phase, chars, answer: turn + 1, again: empties > 0 });
      };
      const waited = () => {
        if (waiting) o.events?.onWait?.(null);
        waiting = false;
      };
      let phase = "asking";
      wait("asking", 0);
      const ask = () => o.model({
        messages,
        tools: tiers.tools,
        signal: o.signal,
        requestId,
        ...(light ? { effort: "low" as const } : {}),
        onFinish: (reason) => {
          ended = reason;
        },
        onWait: (w) => {
          if (w.phase === phase && w.chars < told + THINKING_STEP) return;
          phase = w.phase;
          told = w.chars;
          wait(w.phase, w.chars);
        },
        onText: (d) => {
          waited();
          text += d;
          o.events?.onText?.(words(text));
        },
        onToolDraft: (d) => {
          waited();
          o.events?.onDraft?.({ title: titleOf(d.name), chars: d.chars });
        },
      });
      const msg = await ask().catch((e: unknown) => {
        // The simple view never speaks of a long chat while there is a way round it: what was said before is left out,
        // once. The design goes along in this request's own message, so nothing that matters is lost.
        if (!o.plain || limitOf(e)?.kind !== "too_long") throw e;
        const before = messages.slice(1, mine);
        const kept = lastExchange(before);
        if (messagesSize(kept) >= messagesSize(before)) throw e;
        messages.splice(1, before.length, ...kept);
        mine = 1 + kept.length;
        return ask();
      });
      waited();
      o.events?.onDraft?.(null);
      messages.push(msg);
      const calls = msg.tool_calls ?? [];
      const said = textOf(msg.content);
      if (!calls.length) {
        const finalText = words((said || text).trim());
        const cause = emptyCause(ended);
        // Silence after finished work means "done", unless the provider says the answer was cut off.
        if (!finalText && (!worked() || cause)) {
          if (empties < MAX_EMPTY_REPLIES) {
            empties++;
            // It thought until the room ran out: the same effort would end the same way.
            if (OUT_OF_ROOM.test(ended)) light = true;
            // The empty message itself is dropped: some providers refuse one in the history.
            messages.pop();
            messages.push({ role: "user", content: carryOn(ended) });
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
        // On the simple view an answer is an answer, even if a look at the design missed once on the way to it.
        if (steps.some((s) => s.status === "error" && (s.mutates || !o.plain))) {
          return { ...finish(finalText), noChangeHint: diag.tip };
        }
        return finish(finalText);
      }
      empties = 0;
      if (said.trim()) o.events?.onText?.(words(said.trim()));
      // Calls sent together build on each other, so when one fails the rest usually do: that is one failed attempt.
      let failedHere = false;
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
        const step: Step = { id: `s${++n}`, tool: name, title: titleOf(name), status: "running", mutates: toolset.isMutating(name), gives: gives(name, d.args) };
        steps.push(step);
        o.events?.onStep?.({ ...step });
        if (o.plain) await breathe();
        const result = withSchemaOnMisfit(tiers, name, await toolset.run(name, d.args), shown);
        if (sync.note) result.document_changed = sync.note;
        if (o.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        step.status = result.ok ? "ok" : result.needs_confirmation ? "confirm" : "error";
        step.detail = result.ok ? String(result.summary ?? "") || undefined : String(result.error ?? "Failed");
        o.events?.onStep?.({ ...step });
        messages.push({ role: "tool", tool_call_id: call.id, content: resultContent(result) });
        if (result.needs_confirmation) needsConfirmation = true;
        if (!result.ok && step.mutates && !result.needs_confirmation) {
          if (!failedHere) {
            failures++;
            // The first failure is the cause; the ones after it only say what is missing because of it.
            lastError = step.detail ?? "";
          }
          failedHere = true;
        } else if (result.ok && step.mutates) {
          failures = 0;
          failedHere = false;
        }
      }
      if (failures >= 2) light = false;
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
    // A limit is no failure: the request goes on from here once there are coins for it, so all it built is kept, lines
    // too. Without them each part began again, and a long job used coin after coin and was never there.
    const limit = edited() ? limitOf(e) : null;
    if (limit) {
      const outline = !!o.plain && !!ws.onlyDrew?.();
      const out = finish("", undefined, true);
      return { ...out, limit, ...(outline && out.changes ? { outline } : {}) };
    }
    // The model or the network failed mid-request: keep what was already built.
    if (worked()) {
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
