/**
 * Guided lessons (learn/lessons): what a lesson is, as data.
 *
 * A lesson is a short course on the real app over a document made for it.
 * Each step says what to do and why, how to tell it is done (by reading the
 * live document or the app's commands), which control it needs, and how to
 * do it for the learner: tool calls through the Assistant's validated tools,
 * app commands or document ops. The same steps serve every way through a
 * lesson: watched (Show me), stepped (Step by step), done by the learner
 * (Let me try), and coached by voice.
 *
 * Listing a lesson needs only its LessonMeta (lessons/index.ts, in the first
 * load); the steps load with the lesson (lessons/load.ts).
 */
import type { Document, Op } from "../../doc/types";
import type { CoachTarget, LessonUi } from "../coach";

export type TrackId =
  | "start"
  | "sketch"
  | "solid"
  | "patterns"
  | "sheet-metal"
  | "cnc"
  | "surfaces"
  | "assemblies"
  | "drawings"
  | "projects"
  | "versions"
  | "mbd"
  | "sculpt"
  | "capstone"
  | "code";

export type Level = 1 | 2 | 3 | 4 | 5;

/** What a lesson's card and lists need: no steps, no checks. */
export interface LessonMeta {
  id: string;
  title: string;
  summary: string;
  minutes: number;
  track: TrackId;
  /** 1 = first steps … 5 = advanced. */
  level: Level;
  /** Document template the lesson starts from. */
  start: "blank" | "sample";
  tab: "part_studio" | "scad";
  /** Component geometry is built on a Thrivima server: local mode can't show the result. */
  needsServer?: boolean;
  /** Lessons worth doing first (soft: the lesson still opens). */
  prerequisites?: string[];
  /** Tool reference pages this lesson teaches (feature kinds, "sketch", tab topics). */
  tools?: string[];
  /** Number of steps (checked against the lesson by learn/lessons tests). */
  stepCount: number;
  /** Number of setup steps run before the first one (a lesson that starts from another's work). */
  setupCount?: number;
}

/** What a demo call can read: the results of the step's earlier calls and the document as it is now. */
export interface DemoContext {
  results: unknown[];
  doc: Document;
  /** The lesson's tab id in the document. */
  tab: string;
}

/**
 * One thing "Do it for me" does.
 * - `tool`: an Assistant tool (`create_sketch`, `add_extrude`, `find_edges`…). `args` may be a function of the
 *   context; strings of the form `${N.path}` take a value from the step's N-th result (ai/agent/scripted.ts).
 * - `command`: an app command (`panel.dfm`, `sheet.flatPattern`…).
 * - `op`: a document op on the lesson's tab.
 * - `click`: presses a control on screen (a dock button, a pane switch), found as coach marks find it.
 */
export type DemoCall =
  | { tool: string; args?: unknown | ((c: DemoContext) => unknown) }
  | { command: string; args?: unknown }
  | { op: (c: DemoContext) => Op }
  | { click: CoachTarget }
  /**
   * Anything else, such as a server call (versions, branches and reviews are server records, not document
   * ops). Its result joins the step's results like a tool's. Steps that need the server mark needsKernel.
   */
  | { run: (c: DemoContext) => unknown };

export interface LessonStep {
  title: string;
  /** What to do, in one or two sentences, naming the controls. */
  hint: string;
  /** Why: the idea behind the step, read in Show me and by the tutor. */
  body?: string;
  /**
   * "do" (default): done when `done` says so. "read": an idea to take in, with nothing to do;
   * done when the learner moves on (or after a pause in Show me). A read step may carry a `demo`
   * that shows something leaving no trace in the document (CAM toolpaths, a simulation, G-code):
   * moving on runs it, and the step stays put if it fails.
   */
  kind?: "do" | "read";
  /** Whether the step is done; `ui` asks about commands and controls on screen (coach.ts). */
  done: (doc: Document, ui: LessonUi) => boolean;
  /** What is still missing, for "Check my work" and the tutor: null when nothing is. */
  diagnose?: (doc: Document, ui: LessonUi) => string | null;
  /** The real control the coach mark rings while this is the current step; with several, the first on screen. */
  target?: CoachTarget | CoachTarget[];
  /** How "Do it for me" (and Show me) does the step. */
  demo?: DemoCall[];
  /**
   * The demo needs the exact kernel (real faces and edges, sheet metal, DFM, CAM): the quick replay
   * test (lessons.test.ts, no kernel) stops here, and e2e/lessons.mjs checks it against a server.
   */
  needsKernel?: boolean;
}

export interface Lesson extends Omit<LessonMeta, "stepCount" | "setupCount"> {
  steps: LessonStep[];
  /**
   * Work to do before the first step, so a lesson can start where another one ended (the capstone's
   * parts, a model to review): the demos of these steps run in order when the lesson starts, with no
   * checks. Usually an earlier lesson's steps.
   */
  setup?: LessonStep[];
}

export interface Track {
  id: TrackId;
  title: string;
  /** One line under the title. */
  blurb: string;
}

/** The tracks Learn shows, in order. A track without lessons is left out. */
export const TRACKS: readonly Track[] = [
  { id: "start", title: "Start here", blurb: "Your first part, variables and the OpenSCAD Customizer." },
  { id: "sketch", title: "Sketching", blurb: "Lines, shapes, constraints and dimensions: the 2D behind every feature." },
  { id: "solid", title: "Solid modelling", blurb: "Extrude, revolve, sweep, loft, fillet, shell, holes and threads." },
  { id: "patterns", title: "Patterns, mirrors and bodies", blurb: "Repeat, mirror, combine and split." },
  { id: "sheet-metal", title: "Sheet metal", blurb: "Flanges, bends, reliefs and flat patterns that a shop can cut and bend." },
  { id: "cnc", title: "Design for CNC", blurb: "Parts a mill can make: radii, depths, walls and holes, then CAM to G-code." },
  { id: "surfaces", title: "Surfaces and freeform", blurb: "Lofted and swept surfaces, thicken, and checking curvature." },
  { id: "sculpt", title: "Sculpting", blurb: "Push and pull a part's surfaces with cages and lattices: organic, ergonomic shapes on an exact model." },
  { id: "assemblies", title: "Assemblies and motion", blurb: "Mates, relations, interference and explode." },
  { id: "drawings", title: "Drawings and BOM", blurb: "Views, dimensions, GD&T and the bill of materials." },
  { id: "mbd", title: "Model-based definition", blurb: "Datums, GD&T and tolerances on the 3D model itself, checked against it and handed to manufacturing." },
  { id: "versions", title: "Version control and reviews", blurb: "Versions, branches, merges, design reviews and releases: change a design safely with a team." },
  { id: "projects", title: "Projects", blurb: "Whole parts and products, each a level harder than the last." },
  { id: "capstone", title: "Capstone: RD-12 robot dog", blurb: "Design a 12-servo walking robot from a blank document: layout, parts, assemblies, motion and manufacturing." },
  { id: "code", title: "Code and OpenSCAD", blurb: "Models written as code, with sliders." },
];
