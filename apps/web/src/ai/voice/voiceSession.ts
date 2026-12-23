/**
 * One voice conversation with Gemini Live about the Component.
 *
 * The model hears the microphone, answers out loud, and changes the model
 * through the same validated tools as the typed assistant. Each spoken
 * request is one AgentWorkspace (an AgentTransaction underneath): its changes
 * are staged and verified as they come, then committed as one undo step
 * when the model finishes its turn, or rolled back if the session ends first.
 *
 * Everything with side effects (the socket, the microphone, the speaker, the
 * workspace) is injected, so the whole flow runs in tests without a browser.
 */
import type { ToolResult } from "@graphicad/ai-core";
import type { ChangeSummary } from "../agent/changes";
import { allowsDestructive, stepTitle, type Step, type WorkspaceFactory, type AgentWorkspace } from "../agent/loop";
import type { Microphone, Speaker } from "./audio";
import { toDeclaration, type GeminiFunctionDeclaration } from "./geminiSchema";
import { SCHEMA_TOOL, schemaResult, tierTools, unwrapUse, USE_TOOL } from "./toolTiers";
import { MARK_SKETCH_DESCRIPTION, MARK_SKETCH_PARAMS, MARK_SKETCH_TOOL, POINT_TOOL, POINT_TOOL_DESCRIPTION, POINT_TOOL_PARAMS, type MarkSketch } from "./mark";
import { activityMessage, audioEndMessage, audioMessage, closeReason, frameText, imageMessage, liveTokenUrl, liveUrl, parseServerMessage, setupMessage, textMessage, toolResponseMessage, type FunctionCall, type FunctionResponse, type LiveEvent } from "./liveProtocol";

/** The parts of a WebSocket the session uses. */
export interface LiveSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface VoiceDeps {
  socket(url: string): LiveSocket;
  workspace: WorkspaceFactory;
  /** `playing`: whether the reply is coming out of the speaker, so the microphone can hold back its echo. */
  microphone(onChunk: (base64Pcm: string) => void, playing?: () => boolean): Promise<Microphone>;
  speaker(): Speaker;
  /** What the user is pointing at (the mark drawn on the model, the selection), for get_pointed; absent where there is no view to draw on. */
  pointed?(args: Record<string, unknown>): Record<string, unknown>;
  /** create_sketch arguments that draw a shape where the user drew (sketch_at_mark); absent where there is no view to draw on. */
  markSketch?(args: Record<string, unknown>): MarkSketch;
  /**
   * "Gemini voice + your Assistant model": Gemini only listens and speaks. Each request goes to the typed
   * Assistant (its model, its tools, its undo step) through this, and Gemini says what came back.
   */
  relay?(request: string): Promise<RelayAnswer>;
}

/** What the typed Assistant made of a relayed request. */
export interface RelayAnswer {
  ok: boolean;
  /** Its reply, for Gemini to say. */
  reply: string;
  error?: string;
}

export type VoiceStatus = "connecting" | "listening" | "working" | "speaking" | "muted" | "closed" | "error";

/** One request, spoken or typed, and what came of it, for the chat. */
export interface VoiceTurn {
  user: string;
  /** The user typed (some of) it rather than saying it. */
  typed?: boolean;
  /** A photo the user sent with it: a small thumbnail (data URL) for the chat. */
  photo?: string;
  reply: string;
  steps: Step[];
  changes: ChangeSummary | null;
  rolledBack?: string;
  confirm?: boolean;
}

export interface VoiceEvents {
  onStatus?(status: VoiceStatus, detail?: string): void;
  /** The words so far in the turn in progress. */
  onLive?(live: VoiceLive): void;
  onTurn?(turn: VoiceTurn): void;
  /** Gemini's token counts for a response (`usageMetadata`), for usage.ts. */
  onUsage?(usage: Record<string, unknown>): void;
}

export interface VoiceOptions {
  apiKey: string;
  /** A short-lived Live token from the server (POST /api/voice/token), used instead of `apiKey`. */
  token?: string;
  model: string;
  voice?: string;
  /** Open the microphone at once (default). False when the session starts from typing: it opens on unmute. */
  microphone?: boolean;
  /** Declare every tool in full instead of the common ones plus tool_schema / use_tool (toolTiers.ts): for comparisons. */
  allTools?: boolean;
  /**
   * Started by the push-to-talk key: each hold is one turn, marked by us rather than by Gemini's voice detection
   * (fixed for the session, liveProtocol.ts). The microphone button then works the same way: on starts a turn,
   * off ends it.
   */
  manualTurns?: boolean;
}

/** The request in progress, as far as it has got. */
export interface VoiceLive {
  user: string;
  typed: boolean;
  /** The thumbnail of a photo sent in this turn. */
  photo?: string;
  reply: string;
  steps: Step[];
}

/**
 * Tools left out of voice: whole workflows (CAM, teleoperation, PMI, DFM,
 * assemblies, attachments) that are better typed, and that would make every
 * session's tool list several times longer.
 */
const VOICE_EXCLUDED = /^(create_setup|add_cam_operation|generate_toolpaths|simulate|post_gcode)$|teleop|_pmi$|pmi_|dfm|_analysis$|edge_continuity|attachment|bom|mate|instance|subassembly|pose|animation|rigid_group|interference|connector|explode|joints|view_canvas|trace_canvas/;

export const voiceTool = (name: string) => !VOICE_EXCLUDED.test(name);

export const RELAY_TOOL = "ask_assistant";

/** Gemini as voice only: one tool, the typed Assistant behind it. Its whole context is this and the conversation. */
export const RELAY_RULES = `You are the voice of Thrivima's CAD assistant, talking with the user out loud while they look at their model.
- For anything about the model (building, changing, measuring, deleting, or what is there) call ask_assistant with the user's request in their own words. Keep every size, unit, name and colour they said ("the red part"); fix only obvious mishearings ("forty millimetres", not "for tea"). Never answer those yourself and never make up a result.
- The user may draw marks on the model. When they say "here", "this" or "there", keep those words in the request: the assistant sees the marks.
- When ask_assistant answers, say what it did in one or two short spoken sentences: plain words, no ids, no JSON, no lists. If it asks the user something, ask that.
- If it fails, say why in one sentence.
- Small talk and how to use Thrivima you may answer yourself, briefly.`;

const RELAY_DECLARATION = toDeclaration({
  name: RELAY_TOOL,
  description: "Hand the user's request to Thrivima's CAD assistant, which reads and changes the model with its own tools and replies with what it did. Use it for everything about the model.",
  parameters: {
    type: "object",
    properties: { request: { type: "string", description: "The user's request in their words: what to build, change, measure or know, with every size and name they said" } },
    required: ["request"],
  },
});

export const VOICE_RULES = `## Voice
You are talking with the user out loud while they look at the model.
- Answer in one or two short spoken sentences. Never read out ids, refs, JSON or long lists; say names ("Extrude 1", "the top face").
- Numbers you heard may be misheard: when a size is unclear or unusual, say what you understood ("forty millimetres?") before building it.
- Act with the tools, then say what you did in one sentence. Only say it is done when the tool returned ok.
- When the user asks for an image, picture, photo or render of the model, call generate_image (with their description as prompt, if they gave one) and say it is coming in the chat.
- To switch to another tab in this document (Assembly, Simulation, Drawing, BOM, Manufacture, OpenSCAD, or another Component), call open_tab.
- Before deleting anything, say what you will delete and wait for the user to say yes.
- Before you use existing geometry, read it (list_features, find_faces, find_edges) instead of guessing.
- The user can draw on the model to point. When they say "here", "there", "this", "that" or "these", or name an edge, corner or face without saying which one, call get_pointed first, with want set by what the change needs: edges for a fillet or chamfer; point for anything new placed where they drew (a hole, pocket, boss, slot, text, a sketch); faces for a face operation (shell, offset, delete or extrude a face); corners for a vertex.
- A mark is the spot the user drew on, not the whole face it sits on and not the edges around it. Act on exactly the refs get_pointed returns.
- The user may draw several marks before speaking ("a hole here, here and here"). They are numbered in the order drawn and shown with those numbers: act on all of them unless the user names some ("the second one" is mark 2).
- To put something new where they drew (a hole, pocket, cut or boss), call sketch_at_mark: shape point for a hole, circle or rectangle for a pocket, cut or boss. Then build on what it returns: add_hole at its points, or add_extrude with its regions (operation remove for a cut or pocket). Never type coordinates for it, and never use a face centre or world coordinates for it. If the user gave no size, it uses the size they drew; say the size.
- How deep to cut is the user's to say. When they did not say, a hole or cut at a mark goes through the marked wall only: add_hole with end up_to_next, or add_extrude (operation remove) with end blind and depth = the wall_thickness_mm sketch_at_mark returns. Use end through_all only when they say "through", "all the way" or "right through". If the material there is thick, ask how deep.
- Follow get_pointed's next: when its confidence is not high, say what you found and ask before changing anything. Never try other edges or faces on your own when a change fails; say why it failed.`;

/** The user's words ask to go right through the part. */
export function asksThrough(text: string): boolean {
  return /\b(through[\s-]?all|through|thru|all the way|right through|other side|complete(ly)?\s+through)\b/i.test(text);
}

/**
 * A cut or hole that would go through the whole part when the user did not ask for that. The hole tool's
 * own default is through all, so a hole with no end counts too. The user's words decide, as for deletions.
 */
export function throughAllUnasked(call: { name: string; args: Record<string, unknown> }, said: string): boolean {
  if (asksThrough(said)) return false;
  const end = typeof call.args.end === "string" ? call.args.end.toLowerCase().replace(/[\s-]+/g, "_") : undefined;
  if (call.name === "add_hole") return end === undefined || end === "through_all";
  if (call.name === "add_extrude") return end === "through_all" && String(call.args.operation ?? "").toLowerCase() === "remove";
  return false;
}

export const THROUGH_ALL_REFUSED =
  "Not done: this would cut through the whole part, and the user did not ask to go through. Cut through the marked wall only: add_hole with end up_to_next, or add_extrude with end blind and depth = the wall_thickness_mm sketch_at_mark gave. Or ask the user how deep.";

/**
 * How to read a photo. Kept apart from the spoken rules because every workspace's rules (the Part Studio's, an
 * assembly's) get it: a photo means the same wherever it is sent.
 */
export const PHOTO_RULES = `## Photos
The user can send a photo with a message: a real object (often a broken part, or the thing a new part must fit), a drawing or a screen.
- First say in one short sentence what you see, so the user knows you looked at the right thing.
- Take the shape, proportions and features from the photo: outline, rounded or square corners, holes, slots, ribs, where they are.
- Take sizes only from the user's words. A photo has no scale: never invent an absolute size from it. When the user gave no measurement, ask for one (the length, or the size of one feature) before building, and scale the rest from the photo's proportions.
- Build it with the tools as usual, then say the main sizes you used.`;

/** What goes with a photo sent without words, so Gemini answers it. */
export const PHOTO_ONLY_TEXT = "Here is a photo of it.";

const EMPTY_TURN = (): VoiceLive => ({ user: "", typed: false, reply: "", steps: [] });

/** A tool result as Gemini takes it: an object, without pictures. */
function responseOf(r: ToolResult): Record<string, unknown> {
  const { image: _image, ...rest } = r;
  void _image;
  return rest;
}

function micError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return /denied|not allowed|permission/i.test(msg) ? "Microphone access was blocked. Allow it in the browser's site settings, then turn the microphone on again." : msg;
}

export class VoiceSession {
  /** Which tools Gemini gets: the workspace's choice, or the Component's ({@link voiceTool}). */
  private allowed: (name: string) => boolean = voiceTool;
  /** Tools reached through tool_schema / use_tool rather than declared (toolTiers.ts), and the declared ones' names. */
  private more = new Map<string, GeminiFunctionDeclaration>();
  private declared = new Set<string>();
  private ws: LiveSocket | null = null;
  private mic: Microphone | null = null;
  private speaker: Speaker | null = null;
  private turn = EMPTY_TURN();
  private workspace: AgentWorkspace | null = null;
  private confirm = false;
  /** Tool calls and turn ends run in order, one after another. */
  private queue: Promise<void> = Promise.resolve();
  private cancelled = new Set<string>();
  private muted = false;
  private micWanted = true;
  /** Gemini has taken the setup: text and photos can go now. Sent before that, they wait here, in order. */
  private ready = false;
  private pending: Array<{ text: string; photo?: string }> = [];
  private ended = false;
  private status: VoiceStatus = "closed";
  private n = 0;
  private manual = false;
  /** Manual turns: activityStart sent, activityEnd not yet. */
  private activity = false;
  /** The push-to-talk key is down (hold). */
  private held = false;
  private mutedBeforeHold = true;
  /** What Gemini sent while the key was down, handled in order once it is up. */
  private deferred: LiveEvent[] = [];
  /** Gemini was mid-turn when the key went down: that turn's end is handled at once, not held back. */
  private priorTurn = false;
  /** Gemini answered a pause in the middle of the hold and was talked over: that answer's turn end is dropped. */
  private deadTurn = false;
  /** Gemini has sent something since its last turn end. */
  private generating = false;

  constructor(private readonly deps: VoiceDeps, private readonly events: VoiceEvents = {}) {}

  get current(): VoiceStatus {
    return this.status;
  }

  /** Whether the microphone is (or will open) paused: "muted" is not the status while Gemini speaks or works. */
  get microphoneMuted(): boolean {
    return this.muted;
  }

  async start(o: VoiceOptions): Promise<void> {
    if (this.ended) return;
    if (!o.apiKey.trim() && !o.token) throw new Error("Add a Gemini API key in the voice settings first.");
    this.micWanted = o.microphone !== false;
    this.manual = !!o.manualTurns;
    // A push-to-talk key let go before the session started still counts.
    this.muted ||= !this.micWanted;
    this.setStatus("connecting");
    // Voice only: no CAD tools and no model context, a few thousand tokens a step instead of the whole toolset.
    const setup = this.deps.relay ? { system: RELAY_RULES, functions: [RELAY_DECLARATION] } : await this.studioSetup(o);
    if (this.ended) return;
    this.declared = new Set(setup.functions.map((f) => f.name));
    const ws = this.deps.socket(o.token ? liveTokenUrl(o.token) : liveUrl(o.apiKey));
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify(setupMessage({ model: o.model, system: setup.system, functions: setup.functions, voice: o.voice, manualTurns: this.manual })));
    ws.onmessage = (ev) => {
      void frameText(ev.data).then((text) => {
        for (const e of parseServerMessage(text)) this.handle(e);
      });
    };
    ws.onerror = () => undefined; // onclose follows with the reason
    ws.onclose = (ev) => {
      if (this.ended) return;
      void this.shutdown("error", closeReason(ev.code, ev.reason));
    };
  }

  /** The Component's own tools and rules, from a workspace opened and discarded at once. */
  private async studioSetup(o: VoiceOptions): Promise<{ system: string; functions: GeminiFunctionDeclaration[] }> {
    const probe = await this.deps.workspace({ allowDestructive: () => false });
    // A workspace may bring its own spoken rules and tools (an assembly's mates, poses and animations).
    this.allowed = probe.voice?.tool ?? voiceTool;
    const all = probe.toolset.functions.map((f) => f.function).filter((f) => this.allowed(f.name)).map(toDeclaration);
    if (this.deps.markSketch) all.unshift(toDeclaration({ name: MARK_SKETCH_TOOL, description: MARK_SKETCH_DESCRIPTION, parameters: MARK_SKETCH_PARAMS }));
    if (this.deps.pointed) all.unshift(toDeclaration({ name: POINT_TOOL, description: POINT_TOOL_DESCRIPTION, parameters: POINT_TOOL_PARAMS }));
    // The common tools in full, the rest by name: Gemini re-reads every declaration for every response.
    const tiers = tierTools(all, { full: o.allTools });
    const functions = tiers.declared;
    this.more = tiers.more;
    this.declared = new Set(functions.map((f) => f.name));
    const system = [probe.system, probe.voice?.rules ?? VOICE_RULES, PHOTO_RULES, tiers.catalogue, probe.context("The voice session has started. This is the model now; read it again with the tools before relying on it later.")].filter(Boolean).join("\n\n");
    probe.rollback();
    return { system, functions };
  }

  /** Pause or resume the microphone; the conversation stays open. A session started by typing opens it here. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    if (!this.ready) {
      // Still connecting (push to talk can get here): openAudio opens the microphone this way and reports it.
      if (!muted) this.micWanted = true;
      return;
    }
    if (!muted && !this.mic) {
      this.micWanted = true;
      void this.openMic().then(
        () => !this.ended && this.setStatus(this.muted ? "muted" : "listening"),
        (err) => {
          // Typing still works without the microphone, so a refusal mutes rather than ends the session.
          this.muted = true;
          this.setStatus("muted", micError(err));
        },
      );
      return;
    }
    this.mic?.setMuted(muted);
    if (this.manual) this.edge(!muted);
    else if (muted && this.mic) this.send(audioEndMessage());
    this.setStatus(muted ? "muted" : "listening");
  }

  /**
   * Push to talk, taken as said. Down: whatever is playing stops at once (Gemini hears the user and cancels
   * it), the echo gate lets everything through, and what Gemini sends meanwhile waits. A session started
   * hands-free keeps Gemini's voice detection, which can end the turn at a pause; an answer to half a request
   * must not act, and the rest of the request talks over it, so Gemini cancels its calls. Up: the turn ends
   * now and the microphone goes back to how it was before the key (muted after manual turns).
   */
  hold(on: boolean): void {
    if (on === this.held || this.ended) return;
    this.held = on;
    this.mic?.passThrough?.(on);
    if (on) {
      this.mutedBeforeHold = this.muted || this.status === "closed";
      this.priorTurn = this.generating;
      this.speaker?.flush();
      this.setMuted(false);
      return;
    }
    if (this.manual || this.mutedBeforeHold) this.setMuted(true);
    else if (this.mic && this.ready) this.send(audioEndMessage());
    this.priorTurn = this.deadTurn = false;
    for (const e of this.deferred.splice(0)) this.handle(e);
  }

  /** While the key is down: whether `e` waits for it to come up (or is dropped). */
  private defer(e: LiveEvent): boolean {
    if (e.type === "interrupted") {
      // Talked over: Gemini discards that answer and its calls, so nothing of it is said or run, and an
      // answer begun during the hold is dead.
      if (!this.priorTurn && this.deferred.some((d) => d.type !== "input_transcript")) this.deadTurn = true;
      this.deferred = this.deferred.filter((d) => d.type === "input_transcript" || d.type === "turn_complete");
      return false;
    }
    if (e.type === "turn_complete" && this.priorTurn) {
      this.priorTurn = false;
      return false;
    }
    if (e.type === "turn_complete" && this.deadTurn) {
      this.deadTurn = false;
      return true;
    }
    if (!/^(audio|input_transcript|output_transcript|tool_call|turn_complete)$/.test(e.type)) return false;
    this.deferred.push(e);
    // The user still sees their words as they say them.
    if (e.type === "input_transcript") this.events.onLive?.({ ...EMPTY_TURN(), user: this.deferred.map((d) => (d.type === "input_transcript" ? d.text : "")).join("") });
    return true;
  }

  /** Manual turns: the open microphone is the user's turn. */
  private edge(open: boolean): void {
    if (!this.manual || !this.mic || open === this.activity) return;
    this.activity = open;
    this.send(activityMessage(open));
  }

  /** Text is not activity by itself with manual turns: outside a held turn it is a turn of its own. */
  private sendTyped(t: string, photo?: string): void {
    const own = this.manual && !this.activity;
    if (own) this.send(activityMessage(true));
    if (photo) this.send(imageMessage(photo));
    this.send(textMessage(t || PHOTO_ONLY_TEXT));
    if (own) this.send(activityMessage(false));
  }

  /**
   * A typed message, into the same conversation as the spoken ones: Gemini answers it the same way (out
   * loud, with the tools), and it can come between spoken sentences. Typed before Gemini is ready, it waits.
   * A photo goes first, so Gemini has seen it when the words arrive; a photo alone gets a short line so
   * Gemini answers it rather than waiting for more.
   */
  sendText(text: string, photo?: { data: string; thumb?: string }): void {
    const t = text.trim();
    if ((!t && !photo) || this.ended) return;
    if (t) this.turn.user = this.turn.user ? `${this.turn.user} ${t}` : t;
    if (photo?.thumb) this.turn.photo = photo.thumb;
    this.turn.typed = true;
    this.emitLive();
    if (this.ready) this.sendTyped(t, photo?.data);
    else this.pending.push({ text: t, photo: photo?.data });
  }

  /** How loud the microphone is, 0–1. */
  level(): number {
    return this.mic?.level() ?? 0;
  }

  async stop(): Promise<void> {
    await this.shutdown("closed");
  }

  // ---------------------------------------------------------------- server events

  private handle(e: LiveEvent): void {
    if (this.held && this.defer(e)) return;
    if (/^(audio|output_transcript|tool_call)$/.test(e.type)) this.generating = true;
    switch (e.type) {
      case "setup_complete":
        this.ready = true;
        for (const m of this.pending.splice(0)) this.sendTyped(m.text, m.photo);
        void this.openAudio();
        break;
      case "audio":
        this.speaker?.play(e.data);
        if (this.status !== "working") this.setStatus("speaking");
        break;
      case "input_transcript":
        this.turn.user += e.text;
        this.emitLive();
        break;
      case "output_transcript":
        this.turn.reply += e.text;
        this.emitLive();
        break;
      case "interrupted":
        // The user talked over the reply: stop speaking at once.
        this.speaker?.flush();
        break;
      case "tool_call":
        this.queue = this.queue.then(() => this.runCalls(e.calls));
        break;
      case "tool_cancel":
        for (const id of e.ids) this.cancelled.add(id);
        break;
      case "turn_complete":
        this.generating = false;
        this.queue = this.queue.then(() => this.finishTurn());
        break;
      case "usage":
        this.events.onUsage?.(e.usage);
        break;
      case "go_away":
        this.setStatus(this.status, "Gemini will end this session in a moment. Start voice again to continue.");
        break;
      case "error":
        void this.shutdown("error", e.message);
        break;
    }
  }

  private async openAudio(): Promise<void> {
    try {
      this.speaker = this.deps.speaker();
      if (this.micWanted) await this.openMic();
      if (this.ended) return;
      // A typed request may already be under way; its own status stands.
      if (this.status === "connecting") this.setStatus(this.muted ? "muted" : "listening");
    } catch (err) {
      await this.shutdown("error", micError(err));
    }
  }

  private micOpening: Promise<void> | null = null;

  // Push to talk can ask again while the browser still asks for the microphone: one microphone, opened once.
  private openMic(): Promise<void> {
    this.micOpening ??= this.openMicOnce().catch((err: unknown) => {
      this.micOpening = null;
      throw err;
    });
    return this.micOpening;
  }

  private async openMicOnce(): Promise<void> {
    const mic = await this.deps.microphone((chunk) => this.send(audioMessage(chunk)), () => this.speaker?.speaking() ?? false);
    if (this.ended) {
      await mic.close();
      return;
    }
    this.mic = mic;
    mic.setMuted(this.muted);
    mic.passThrough?.(this.held);
    this.edge(!this.muted);
  }

  private async runCalls(calls: FunctionCall[]): Promise<void> {
    if (this.ended) return;
    this.setStatus("working");
    if (this.deps.relay) return this.relayCalls(calls, this.deps.relay);
    if (!this.workspace) {
      // The go-ahead for a deletion is in what the user said in this turn.
      this.workspace = await this.deps.workspace({ allowDestructive: () => allowsDestructive(this.turn.user) });
    }
    const ws = this.workspace;
    const responses: FunctionResponse[] = [];
    for (const asked of calls) {
      if (this.ended) return;
      if (this.cancelled.delete(asked.id)) continue;
      // use_tool stands for the tool it names: from here on it is that call, with every check a declared one gets.
      const unwrapped = asked.name === USE_TOOL ? unwrapUse(asked.args) : null;
      const call = unwrapped && !("error" in unwrapped) ? { ...asked, ...unwrapped } : asked;
      if (asked.name === SCHEMA_TOOL || (unwrapped && "error" in unwrapped)) {
        const result = (unwrapped && "error" in unwrapped ? { ok: false, error: unwrapped.error } : schemaResult(this.more, this.declared, asked.args)) as ToolResult;
        this.turn.steps.push({ id: `v${++this.n}`, tool: asked.name, title: "Look up a tool", status: result.ok ? "ok" : "error", mutates: false, ...(result.ok ? {} : { detail: String(result.error) }) });
        this.emitLive();
        responses.push({ id: asked.id, name: asked.name, response: responseOf(result) });
        continue;
      }
      const pointing = call.name === POINT_TOOL && !!this.deps.pointed;
      const sketching = call.name === MARK_SKETCH_TOOL && !!this.deps.markSketch;
      const title = pointing ? "Find what you marked" : sketching ? "Sketch where you marked" : stepTitle(call.name);
      const step: Step = { id: `v${++this.n}`, tool: call.name, title, status: "running", mutates: sketching || (!pointing && ws.toolset.isMutating(call.name)) };
      this.turn.steps.push(step);
      this.emitLive();
      let result: ToolResult;
      const sync = await ws.syncExternal();
      if (sync.conflict) {
        result = { ok: false, error: sync.conflict };
      } else if (pointing) {
        result = this.deps.pointed!(call.args) as ToolResult;
      } else if (sketching) {
        // The position comes from the mark, through the same checked sketch tool as everything else.
        const prep = this.deps.markSketch!(call.args);
        if (!prep.ok) result = { ok: false, error: prep.error };
        else {
          try {
            result = await ws.toolset.run("create_sketch", prep.args);
          } catch (err) {
            result = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
          if (result.ok) {
            result.placed = prep.placed;
            if (prep.depth) result.depth = prep.depth;
          }
        }
      } else if (throughAllUnasked(call, this.turn.user)) {
        result = { ok: false, error: THROUGH_ALL_REFUSED };
      } else if (!this.allowed(call.name)) {
        result = { ok: false, error: `${call.name} is not available by voice; ask the user to use the typed assistant for it.` };
      } else {
        try {
          result = await ws.toolset.run(call.name, call.args);
        } catch (err) {
          result = { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
        if (sync.note) result.document_changed = sync.note;
      }
      step.status = result.ok ? "ok" : result.needs_confirmation ? "confirm" : "error";
      step.detail = result.ok ? String(result.summary ?? "") || undefined : String(result.error ?? "Failed");
      if (result.needs_confirmation) this.confirm = true;
      this.emitLive();
      // Answered under the name it was asked by: Gemini matches responses to its calls.
      responses.push({ id: asked.id, name: asked.name, response: responseOf(result) });
    }
    if (responses.length) this.send(toolResponseMessage(responses));
  }

  /**
   * Voice only: each ask_assistant call runs the typed Assistant (it makes its own chat entry and undo step)
   * and its reply goes back to Gemini to be said. Nothing is changed here, so there is no workspace to commit.
   */
  private async relayCalls(calls: FunctionCall[], relay: (request: string) => Promise<RelayAnswer>): Promise<void> {
    const responses: FunctionResponse[] = [];
    for (const call of calls) {
      if (this.ended) return;
      if (this.cancelled.delete(call.id)) continue;
      const request = typeof call.args.request === "string" ? call.args.request.trim() : "";
      const step: Step = { id: `v${++this.n}`, tool: call.name, title: "Asked the assistant", status: "running", mutates: true };
      this.turn.steps.push(step);
      this.emitLive();
      let answer: RelayAnswer;
      if (call.name !== RELAY_TOOL) answer = { ok: false, reply: "", error: `${call.name} is not a tool here: call ask_assistant.` };
      else if (!request) answer = { ok: false, reply: "", error: "ask_assistant needs the request, in the user's words." };
      else {
        try {
          answer = await relay(request);
        } catch (err) {
          answer = { ok: false, reply: "", error: err instanceof Error ? err.message : String(err) };
        }
      }
      step.status = answer.ok ? "ok" : "error";
      step.detail = answer.ok ? undefined : answer.error;
      this.emitLive();
      // The words Gemini will say from: kept short, it reads them on every later step too.
      const reply = answer.reply.length > 1200 ? `${answer.reply.slice(0, 1200)}…` : answer.reply;
      responses.push({ id: call.id, name: call.name, response: answer.ok ? { ok: true, reply } : { ok: false, error: answer.error ?? "The assistant could not do it.", ...(reply ? { reply } : {}) } });
    }
    if (responses.length) this.send(toolResponseMessage(responses));
  }

  private finishTurn(): void {
    const turn = this.turn;
    const ws = this.workspace;
    const confirm = this.confirm;
    this.turn = EMPTY_TURN();
    this.workspace = null;
    this.confirm = false;
    let changes: ChangeSummary | null = null;
    let rolledBack: string | undefined;
    if (ws) {
      const summary = ws.commit();
      if (summary === false) rolledBack = "The document refused the changes (it may have been edited meanwhile), so nothing was saved.";
      else changes = summary;
    }
    if (turn.user.trim() || turn.reply.trim() || turn.steps.length || turn.photo) {
      this.events.onTurn?.({ user: turn.user.trim(), ...(turn.typed ? { typed: true } : {}), ...(turn.photo ? { photo: turn.photo } : {}), reply: turn.reply.trim(), steps: turn.steps, changes, ...(rolledBack ? { rolledBack } : {}), ...(confirm ? { confirm } : {}) });
    }
    this.emitLive();
    if (!this.ended) this.setStatus(this.muted ? "muted" : "listening");
  }

  // ---------------------------------------------------------------- plumbing

  private send(msg: unknown): void {
    if (this.ended || !this.ws) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      /* the socket is closing; onclose reports why */
    }
  }

  private emitLive(): void {
    this.events.onLive?.({ ...this.turn, steps: [...this.turn.steps] });
  }

  private setStatus(status: VoiceStatus, detail?: string): void {
    this.status = status;
    this.events.onStatus?.(status, detail);
  }

  private async shutdown(status: "closed" | "error", detail?: string): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    // An unfinished request keeps nothing: the user did not hear it finish.
    this.workspace?.rollback();
    this.workspace = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      try {
        ws.close(1000, "voice stopped");
      } catch {
        /* already closed */
      }
    }
    await Promise.all([this.mic?.close(), this.speaker?.close()]);
    this.mic = null;
    this.speaker = null;
    this.setStatus(status, detail);
  }
}
