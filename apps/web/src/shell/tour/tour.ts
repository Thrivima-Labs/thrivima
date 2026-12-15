/**
 * The guest tour: what "Continue as guest" opens. It builds a desk organizer
 * step by step in a new document, as a real feature tree (variables, then
 * sketches, extrudes, a fillet and a shell, each made with the Assistant's
 * own validated tools: organizer.ts), asks the guest to change the width by
 * voice, makes pictures of it with Google's image model, shows the RD-12
 * robot dog trotting in its assembly, and offers a new document.
 *
 * Two ways through: autoplay (each step runs, waits a few seconds to be read,
 * then the next) or a walk-through (the arrow runs the next step). The state
 * lives here, outside React, so a step keeps running while the page changes
 * route under it; GuestTour.tsx shows it.
 */
import { setTouring } from "../../ai/tourFlag";
import type { ToolResult } from "@graphicad/ai-core";
import { activeStudio } from "../../ai/activeStudio";
import type { LocalSession } from "../../doc/session";
import type { Op } from "../../doc/types";
import { runCommand } from "../../ui/commands";
import { activeLocal, subscribeActiveLocal } from "../local/activeSession";
import { newDocument, saveNewLocalDoc } from "../local/localDocs";
import { BUILD, SIZE } from "./organizer";

/** The published RD-12 document and its assembly tab (gc-server api/public.rs). */
export const RD12 = (() => {
  // A test server's copy can stand in: localStorage["graphicad.tour.robot"] = "<doc>/<tab>".
  try {
    const o = localStorage.getItem("graphicad.tour.robot")?.split("/");
    if (o?.length === 2) return { doc: o[0], tab: o[1] };
  } catch {
    /* no storage */
  }
  return { doc: "01a1f772-3c6d-712f-818e-5a43d5501adb", tab: "assmwoljcjx1ksg" };
})();
const TAB = "ps1";
/** What the guest is asked to say, and the width it should reach. */
export const TALK_PHRASE = "Make the organizer 20 centimetres wide";
const TALK_VARIABLE = "width";
const TALK_MM = 200;
/** The organizer's colour: a print in orange PLA, so it reads (and the AI pictures show it) as plastic, not metal. */
const PLA_COLOR: [number, number, number] = [0.93, 0.45, 0.2];

export type StepKind = "build" | "talk" | "render" | "robot" | "finish";
export interface Step {
  id: string;
  kind: StepKind;
  title: string;
  body: string;
}

export const STEPS: Step[] = [
  { id: "doc", kind: "build", title: "A new document", body: "Everything starts in a Component, the space where parts are modelled. This one opens in your browser: nothing to install, no account." },
  { id: "vars", kind: "build", title: "Variables drive the design", body: "Three named variables: width = 170 mm, depth = 130 mm, height = 80 mm. The sketches and features below use them, so changing one reshapes the whole organizer." },
  { id: "block", kind: "build", title: "Sketch, then extrude", body: "A sketch on the Top plane: a rectangle whose sides are the width and depth variables. Extrude turns it into a solid block as tall as the height variable." },
  { id: "profile", kind: "build", title: "Sweep the sides down", body: "A spline sketched on the Right plane traces the side profile. An Extrude with Remove cuts it right across, so the sides sweep down from the pen slots to a low front tray." },
  { id: "shelf", kind: "build", title: "Raise a shelf", body: "On the Front plane, an S-curve lifts the right half of the tray to a 40 mm shelf. Its right edge is tied to the width variable, so it follows a wider organizer." },
  { id: "round", kind: "build", title: "Round the corners", body: "A Fillet rounds the four upright corners at 25 mm. The edges were found by the model's geometry, as the Assistant finds them." },
  { id: "shell", kind: "build", title: "Shell it", body: "Shell opens every face that looks up and leaves 3 mm walls and floor: the block is now a tray you could print." },
  { id: "dividers", kind: "build", title: "Pen slots and a divider", body: "Two more sketches and extrudes: a cross wall with three pen slots behind it, spaced by the width variable, and a divider in the tray." },
  { id: "pla", kind: "build", title: "Print it in PLA", body: "The part gets a material, PLA, and a colour. Its mass now shows in the Parts list, and the AI pictures will look like a 3D print." },
  { id: "talk", kind: "talk", title: "Change it by voice", body: `Press Talk and say: “${TALK_PHRASE}.” Gemini reads the model, sets the width variable to 200 mm, and every feature rebuilds.` },
  { id: "render", kind: "render", title: "Generate images with Google AI", body: "The Assistant renders the organizer on white from your view, then Nano Banana, Google's image model, makes four pictures from it: on white, in use, close up and to scale. Click one in the Assistant panel to open it large and download it. You can also ask Gemini for any picture you like: “show it on an oak desk”." },
  { id: "robot", kind: "robot", title: "Meet RD-12, a robot dog", body: "A 12-servo walking robot designed in Thrivima: printed parts, real STS3215 servos from a STEP file, and mates as joints. Its trot is a trajectory baked from a MuJoCo simulation, playing in the assembly." },
  { id: "finish", kind: "finish", title: "Your turn", body: "That's the tour. Start your own document, or keep exploring the robot and the organizer." },
];

export type Mode = "autoplay" | "walk";
export type StepState = "todo" | "running" | "done" | "failed";
export interface TourState {
  /** "choose": the welcome card (autoplay or walk-through); "on": the steps; "off": closed. */
  phase: "off" | "choose" | "on";
  mode: Mode;
  /** The step shown: the last one run, or the next to run. */
  index: number;
  states: StepState[];
  paused: boolean;
  message: string | null;
  /** The organizer's document. */
  docId: string | null;
}

const KEY = "graphicad.tour";
const initial = (): TourState => ({ phase: "off", mode: "walk", index: 0, states: STEPS.map(() => "todo"), paused: false, message: null, docId: null });
let state: TourState = (() => {
  try {
    const raw = sessionStorage.getItem(KEY);
    const s = raw ? (JSON.parse(raw) as TourState) : null;
    // A step running when the page reloaded did not finish.
    return s ? { ...initial(), ...s, states: s.states.map((x) => (x === "running" ? "todo" : x)) } : initial();
  } catch {
    return initial();
  }
})();
const listeners = new Set<() => void>();
function set(patch: Partial<TourState>) {
  state = { ...state, ...patch };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* private mode */
  }
  for (const f of listeners) f();
}
export const tourState = () => state;
export function subscribeTour(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

let goTo: (path: string) => void = (p) => (window.location.hash = `#/${p}`);
/** The app's router, so steps can change pages. */
export function bindTourRouter(go: (path: string) => void): void {
  goTo = go;
}

/** The welcome card: shown once a guest session starts. */
export function offerTour(): void {
  cancelActiveRun();
  // The tour is a guest's onboarding: the first-run welcome (learn/Onboarding.tsx) would sit on top of it.
  try {
    localStorage.setItem("graphicad.onboarded", "1");
  } catch {
    /* no storage */
  }
  set({ ...initial(), phase: "choose" });
}
export function closeTour(): void {
  cancelActiveRun();
  const states = state.states.map((x) => (x === "running" ? "todo" : x));
  set({ phase: "off", paused: false, states });
}

// ---------------------------------------------------------------- waiting
class TourCancelledError extends Error {
  constructor() {
    super("Tour cancelled");
    this.name = "TourCancelledError";
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new TourCancelledError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(t);
      reject(new TourCancelledError());
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function until<T>(get: () => T | null | undefined | false, timeout: number, what: string, signal?: AbortSignal): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    if (signal?.aborted) throw new TourCancelledError();
    const v = get();
    if (v) return v;
    if (performance.now() - t0 > timeout) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(150, signal);
  }
}
/** The open organizer document's session. */
const session = (): LocalSession | null => {
  const a = activeLocal();
  return a && a.docId === state.docId ? a.session : null;
};
/** The Component's status says it has rebuilt (twice in a row, so a rebuild that is just starting is not missed). */
async function rebuilt(timeout = 60000, signal?: AbortSignal) {
  await sleep(500, signal);
  let calm = 0;
  await until(() => {
    const text = document.querySelector(".ps-status")?.textContent ?? document.body.textContent ?? "";
    calm = /Up to date/.test(text) && !/Rebuilding/.test(text) ? calm + 1 : 0;
    return calm >= 2;
  }, timeout, "the model to rebuild", signal);
}
/** The viewport's Home view: isometric, fitted to the model. */
function fitView() {
  document.querySelector<HTMLButtonElement>(".vp-home")?.click();
}
/** Rebuilt, then the camera fitted to what changed size. */
async function rebuiltAndFitted(signal?: AbortSignal) {
  await rebuilt(60000, signal);
  if (signal?.aborted) throw new TourCancelledError();
  fitView();
}
/**
 * The page's requests to `pattern` have gone quiet: at least one answered and none for `quiet` ms. An assembly
 * opening asks for each Component it uses; when they are all in, its parts are drawn.
 */
async function requestsSettled(pattern: RegExp, quiet = 3000, timeout = 240000, signal?: AbortSignal) {
  performance.setResourceTimingBufferSize?.(5000);
  const count = () => performance.getEntriesByType("resource").filter((e) => pattern.test(e.name)).length;
  const t0 = performance.now();
  let last = count();
  let since = performance.now();
  for (;;) {
    if (signal?.aborted) throw new TourCancelledError();
    await sleep(300, signal);
    const c = count();
    if (c !== last) {
      last = c;
      since = performance.now();
    }
    if ((c > 0 && performance.now() - since > quiet) || performance.now() - t0 > timeout) return;
  }
}
function apply(op: Op, label: string) {
  const s = session();
  if (!s) throw new Error("The organizer's document is not open.");
  if (!s.apply(op, { label })) throw new Error(`Could not apply: ${label}`);
}
/**
 * One build step: its tool calls (organizer.ts) in one transaction, each checked and rebuilt as the Assistant's
 * are, then saved as one undo step labelled "Tour: …". The agent loads with the step, not with the page.
 */
async function build(stage: keyof typeof BUILD, label: string, signal?: AbortSignal) {
  const api = await until(() => (session() ? activeStudio() : null), 30000, "the Component", signal);
  const [{ AgentTransaction }, { buildToolset }, { asAgentHost }] = await Promise.all([
    import("../../ai/agent/transaction"),
    import("../../ai/agent/toolset"),
    import("../../ai/agent/host"),
  ]);
  if (signal?.aborted) throw new TourCancelledError();
  const host = asAgentHost(api);
  try {
    await host.waitIdle();
  } catch {
    /* the host keeps the last result */
  }
  if (signal?.aborted) throw new TourCancelledError();
  const tx = new AgentTransaction(host, { allowDestructive: () => false });
  const tools = buildToolset(tx);
  const results: ToolResult[] = [];
  try {
    for (const call of BUILD[stage]) {
      if (signal?.aborted) throw new TourCancelledError();
      const args = typeof call.args === "function" ? call.args(results) : call.args;
      const r = await tools.run(call.name, args);
      if (!r.ok) throw new Error(`${label}: ${String((r as { error?: unknown }).error ?? "the step failed")}`);
      results.push(r);
    }
    if (signal?.aborted) throw new TourCancelledError();
    if (!tx.commit(`Tour: ${label}`)) throw new Error(`${label}: the document did not take the change.`);
  } catch (e) {
    tx.rollback();
    throw e;
  }
  await rebuiltAndFitted(signal);
}
/** The width variable as written ("200 mm"), or null. */
export function widthExpr(): string | null {
  const t = session()?.doc().tabs[TAB]?.kind;
  return t?.type === "part_studio" ? ((t.variables ?? {}) as Record<string, string>)[TALK_VARIABLE] ?? null : null;
}
/** "20 cm", "200mm", "0.2 m": a length in mm, roughly. */
export function lengthMm(expr: string | null): number | null {
  const m = /^\s*([\d.]+)\s*(mm|cm|m|in)?\s*$/.exec(expr ?? "");
  if (!m) return null;
  const k = { mm: 1, cm: 10, m: 1000, in: 25.4 }[(m[2] ?? "mm") as "mm" | "cm" | "m" | "in"];
  return Number(m[1]) * k;
}
const talkDone = () => Math.abs((lengthMm(widthExpr()) ?? 0) - TALK_MM) < 0.5;

// ---------------------------------------------------------------- the steps' actions
const ACTIONS: Record<string, (signal: AbortSignal) => Promise<void>> = {
  async doc(signal) {
    const d = newDocument("Desk organizer");
    const id = saveNewLocalDoc(d);
    set({ docId: id });
    goTo(`d/${id}/${TAB}`);
    await until(() => session(), 20000, "the document to open", signal);
    await until(() => document.querySelector(".ps-parts, .tree"), 20000, "the Component", signal);
  },
  async vars(signal) {
    for (const [name, mm] of Object.entries(SIZE)) {
      if (signal.aborted) throw new TourCancelledError();
      apply({ op: "set_variable", tab: TAB, name, expr: `${mm} mm` } as Op, `Tour: ${name} = ${mm} mm`);
    }
    await sleep(400, signal);
  },
  block: (signal) => build("block", "Footprint and Block", signal),
  profile: (signal) => build("profile", "Side profile and Side sweep", signal),
  shelf: (signal) => build("shelf", "Shelf", signal),
  round: (signal) => build("round", "Round corners", signal),
  shell: (signal) => build("shell", "Shell", signal),
  dividers: (signal) => build("dividers", "Pen slots and Tray divider", signal),
  async pla(signal) {
    const part = await until(() => document.querySelector<HTMLElement>(".ps-parts [data-part], [data-part]")?.dataset.part, 20000, "the part", signal);
    if (signal.aborted) throw new TourCancelledError();
    apply({ op: "set_entry", tab: TAB, collection: "parts", id: part, value: { name: "Desk organizer", material: "PLA", color: PLA_COLOR } } as Op, "Tour: PLA");
    await sleep(600, signal);
  },
  async talk(signal) {
    // Done by the guest's voice (or "Do it for me"): wait for the width to reach 200 mm.
    await until(talkDone, 10 * 60 * 1000, "the width to change", signal);
    await rebuiltAndFitted(signal);
  },
  async render(signal) {
    // The Assistant's Generate images (ai/ads), on the organizer: the command picks the only part.
    if (!runCommand("assistant.advertise")) throw new Error("Generating images is not available here.");
    await until(() => document.querySelector(".ai-ad"), 20000, "the Assistant's image card", signal);
    await until(() => !document.querySelector(".ai-ad .ai-ad-tile.is-working"), 5 * 60 * 1000, "the pictures", signal);
    if (!document.querySelector(".ai-ad .ai-ad-tile.is-done")) {
      const why = document.querySelector(".ai-ad .ai-ad-error")?.textContent?.trim();
      throw new Error(why || "No picture was made.");
    }
  },
  async robot(signal) {
    goTo(`p/${RD12.doc}/${RD12.tab}?play=gait`);
    await until(() => document.querySelector(".dt-instances"), 120000, "the robot's assembly", signal);
    // The trajectory starts itself (?play=gait); once every part is in, frame the robot and make sure it is playing.
    await requestsSettled(/\/public\/documents\/[^/]+\/regenerate/, 3000, 240000, signal);
    if (signal.aborted) throw new TourCancelledError();
    fitView();
    window.dispatchEvent(new CustomEvent("graphicad:play-trajectory"));
  },
  async finish() {},
};

/** Sets the width as Talk would: for a guest without a microphone. */
export function doTalkForMe(): void {
  apply({ op: "set_variable", tab: TAB, name: TALK_VARIABLE, expr: `${TALK_MM} mm` } as Op, `Tour: ${TALK_VARIABLE} = ${TALK_MM} mm`);
}
/**
 * Presses the Talk button on the 3D view (opens the Assistant and starts voice). A phone has none: the command
 * starts voice in its chat bar. Not the bar's Talk, whose first press in a browser only asks whether to start, on
 * a line under the tour card; pressing "Start talking" here already said yes.
 */
export function pressTalk(): void {
  if (document.querySelector(".phone-chat")) {
    if (!runCommand("assistant.voice")) document.querySelector<HTMLButtonElement>(".ai-phone-talk")?.click();
    return;
  }
  document.querySelector<HTMLButtonElement>(".ai-launcher button")?.click();
}

// ---------------------------------------------------------------- running
let running = false;
let runGen = 0;
let activeRun: AbortController | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let talkTimer: ReturnType<typeof setTimeout> | null = null;
function stopTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}
function stopTalkTimer() {
  if (talkTimer) clearTimeout(talkTimer);
  talkTimer = null;
}
function cancelActiveRun() {
  runGen++;
  stopTimer();
  stopTalkTimer();
  const ac = activeRun;
  activeRun = null;
  ac?.abort();
  running = false;
  setTouring(false);
}
/** How long autoplay leaves a finished step on screen before the next. */
const READ_MS = 3500;
/** In autoplay, how long the Talk step waits for a voice before doing it itself. */
const TALK_WAIT_MS = 15000;

export function startTour(mode: Mode): void {
  cancelActiveRun();
  set({ phase: "on", mode, index: 0, states: STEPS.map(() => "todo"), paused: false, message: null });
  void runStep(0);
}

/** Runs step `i` (and, in autoplay, the ones after it). */
export async function runStep(i: number): Promise<void> {
  if (running || i >= STEPS.length) return;
  stopTimer();
  stopTalkTimer();
  const gen = ++runGen;
  const ac = new AbortController();
  activeRun = ac;
  running = true;
  const states = [...state.states];
  states[i] = "running";
  set({ index: i, states, message: null });
  const step = STEPS[i];
  try {
    if (step.kind === "talk" && state.mode === "autoplay") {
      talkTimer = setTimeout(() => {
        talkTimer = null;
        if (gen === runGen && !ac.signal.aborted && state.phase === "on" && state.states[i] === "running" && !talkDone()) {
          doTalkForMe();
        }
      }, TALK_WAIT_MS);
    }
    setTouring(true);
    await ACTIONS[step.id](ac.signal);
    if (gen !== runGen || ac.signal.aborted) return;
    const done = [...state.states];
    done[i] = "done";
    set({ states: done });
  } catch (e) {
    if (gen !== runGen || ac.signal.aborted || e instanceof TourCancelledError) return;
    const failed = [...state.states];
    failed[i] = "failed";
    set({ states: failed, message: e instanceof Error ? e.message : String(e) });
  } finally {
    if (gen === runGen) {
      setTouring(false);
      stopTalkTimer();
      if (activeRun === ac) activeRun = null;
      running = false;
    }
  }
  if (gen !== runGen || ac.signal.aborted) return;
  // A failed render (no key, a busy model) does not stop autoplay; a failed build step does: what follows needs it.
  const goOn = state.states[i] !== "failed" || step.kind === "render";
  if (state.phase === "on" && state.mode === "autoplay" && !state.paused && i + 1 < STEPS.length && goOn) {
    timer = setTimeout(() => {
      timer = null;
      if (gen === runGen && state.phase === "on" && !state.paused) void runStep(i + 1);
    }, READ_MS);
  }
}

/** The arrow: run the next step not yet done. */
export function next(): void {
  const i = state.states[state.index] === "done" || state.states[state.index] === "failed" ? state.index + 1 : state.index;
  if (i < STEPS.length) void runStep(i);
}
export function setPaused(paused: boolean): void {
  set({ paused });
  if (!paused && state.mode === "autoplay" && !running) next();
  if (paused) stopTimer();
}
export const isRunning = () => running;

/** The last step's button: a new, empty document. */
export function newOwnDocument(): void {
  const id = saveNewLocalDoc(newDocument("Untitled document"));
  closeTour();
  goTo(`d/${id}`);
}
/** Back to the organizer from the robot. */
export function openOrganizer(): void {
  if (state.docId) goTo(`d/${state.docId}/${TAB}`);
}

// Re-render subscribers when the open document changes (the width readout follows Talk's edits).
let unsubscribeDoc: (() => void) | null = null;
subscribeActiveLocal(() => {
  unsubscribeDoc?.();
  unsubscribeDoc = null;
  const s = activeLocal();
  if (s && s.docId === state.docId) unsubscribeDoc = s.session.subscribe(() => set({}));
});
