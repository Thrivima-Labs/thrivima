/**
 * The mark the user last drew on the model while talking (MarkLayer.tsx),
 * and how "here" and "this" are resolved against it when the voice model
 * asks (get_pointed).
 *
 * The mark says where; the command says what kind of thing is meant. As in
 * pen-and-speech interfaces (Bolt's Put-That-There, Cohen and Oviatt's
 * QuickSet), the two are put together only once the command is known: a
 * fillet resolves the mark to edges, a hole to a spot on a face. What the
 * mark selects by itself follows CAD window selection
 * (viewport/strokeSelect.ts): only what lies wholly inside it.
 *
 * The user may draw several marks before speaking ("a hole here, here and
 * here"). They are numbered in the order drawn, so the user and the model
 * can name one ("mark 2"). They stay, across requests and Talk sessions,
 * until the user erases them (all, or one by hovering it) or leaves the tab:
 * a follow-up ("now make it bigger there") still points at the same place.
 */
import type { Frame, JsonSchema } from "@graphicad/ai-core";
import { sketchFrameOn, toSketchXY } from "@graphicad/ai-core/src/sketchFrame";
import { NEAR_PX, type MarkEdge, type MarkPick, type ScreenPoint } from "../../viewport/strokeSelect";

export interface Mark {
  pick: MarkPick;
  /** Date.now() when it was drawn. */
  at: number;
  /** The stroke as drawn, CSS px on the canvas: only right until the camera moves. */
  stroke?: readonly ScreenPoint[];
  /** A request has acted on it. It stays (a follow-up can point at it again), but "here" now means newer marks. */
  used?: boolean;
}

/** More marks than this is not pointing any more; the bar asks the user to erase some first. */
export const MAX_MARKS = 9;

let marks: readonly Mark[] = [];
const listeners = new Set<() => void>();
const changed = (next: readonly Mark[]) => {
  marks = next;
  for (const l of listeners) l();
};

/** Every mark, in the order drawn: mark n is getMarks()[n - 1]. A new array on each change (useSyncExternalStore). */
export const getMarks = (): readonly Mark[] => marks;

/** The latest mark. */
export const getMark = (): Mark | null => marks.at(-1) ?? null;

/** Adds a mark after the others; false when there are already {@link MAX_MARKS}. */
export function addMark(pick: MarkPick, stroke?: readonly ScreenPoint[], at = Date.now()): boolean {
  if (marks.length >= MAX_MARKS) return false;
  changed([...marks, { pick, at, ...(stroke ? { stroke } : {}) }]);
  return true;
}

/** Replaces every mark with this one (or none). */
export function setMark(pick: MarkPick | null, at = Date.now()): void {
  changed(pick ? [{ pick, at }] : []);
}

/** A request acted on the marks there are now: they stay, drawn fainter, and "here" means the next ones drawn. */
export const markUsed = () => marks.some((m) => !m.used) && changed(marks.map((m) => (m.used ? m : { ...m, used: true })));

/** Erases mark `index` (0-based); the ones after it move up a number. */
export const removeMark = (index: number) => index >= 0 && index < marks.length && changed(marks.filter((_, i) => i !== index));

/** Erases the latest mark. */
export const eraseLastMark = () => marks.length && changed(marks.slice(0, -1));

/** Erases every mark. */
export const clearMark = () => marks.length && changed([]);
export const clearMarks = clearMark;

export const subscribeMark = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};

export const markIsEmpty = (p: MarkPick) => !p.selected.length && !p.spot && !p.edges.length && !p.corners.length;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const ofKind = (refs: readonly string[], prefix: string) => refs.filter((r) => r.startsWith(prefix));

/** What a list of marks selects, in the voice bar's words: "3 marks: 1 edge · a spot · a spot". */
export function marksSummary(list: readonly Mark[]): string {
  const real = list.filter((m) => !markIsEmpty(m.pick));
  if (real.length <= 1) return real[0] ? markSummary(real[0].pick) : "nothing on the model";
  return `${real.length} marks: ${list.map((m, i) => (markIsEmpty(m.pick) ? "" : `${i + 1} ${markSummary(m.pick)}`)).filter(Boolean).join(" · ")}`;
}

/** What the mark selects, in the voice bar's words: "1 edge", "a spot on the model". */
export function markSummary(p: MarkPick): string {
  const e = ofKind(p.selected, "edge:").length, v = ofKind(p.selected, "vertex:").length, f = ofKind(p.selected, "face:").length;
  const bits = [e ? count(e, "edge") : "", v ? count(v, "corner") : "", f ? count(f, "face") : ""].filter(Boolean);
  if (bits.length) return bits.join(", ");
  if (p.spot) return p.shape === "line" ? "a line on the model" : "a spot on the model";
  return "nothing on the model";
}

// ------------------------------------------------------------------ resolving "here"

/** What the change needs at the mark. */
export type Want = "edges" | "point" | "faces" | "corners" | "any";
export const WANTS: readonly Want[] = ["edges", "point", "faces", "corners", "any"];

export interface Resolved {
  refs: string[];
  /**
   * high: the mark selects exactly this. medium: it follows from the mark
   * (the edges meeting at a circled corner, the face a spot is on). low: only
   * the nearest thing of that kind, which the mark missed. none: nothing.
   */
  confidence: "high" | "medium" | "low" | "none";
  /** How it was found, in words. */
  how: string;
}

const none = (how: string): Resolved => ({ refs: [], confidence: "none", how });

/**
 * The mark read for one kind of thing: the pen-and-speech rule. The gesture
 * alone may mean an edge, a corner or a spot; the command picks which.
 */
export function resolveMark(pick: MarkPick, want: Want): Resolved {
  const drawn = pick.shape === "loop" ? "inside the loop" : pick.shape === "line" ? "along the line" : "under the tap";
  switch (want) {
    case "edges": {
      const edges = ofKind(pick.selected, "edge:");
      if (edges.length) return { refs: edges, confidence: "high", how: `the ${count(edges.length, "edge")} ${drawn}` };
      const corner = pick.corners.find((c) => c.enclosed && c.edges.length);
      if (corner) return { refs: corner.edges, confidence: "medium", how: `the ${count(corner.edges.length, "edge")} that meet at the corner ${drawn}` };
      const near = [...pick.edges].sort((a, b) => a.gap - b.gap)[0];
      if (near && near.gap <= NEAR_PX) return { refs: [near.ref], confidence: "low", how: `no edge is ${drawn}; the nearest one is about ${Math.round(near.gap)} px from the middle of the mark` };
      return none(`no edge is at or near the mark`);
    }
    case "corners": {
      const corners = ofKind(pick.selected, "vertex:");
      if (corners.length) return { refs: corners, confidence: "high", how: `the ${count(corners.length, "corner")} ${drawn}` };
      const near = [...pick.corners].sort((a, b) => a.gap - b.gap)[0];
      if (near && near.gap <= NEAR_PX) return { refs: [near.ref], confidence: "low", how: `no corner is ${drawn}; the nearest one is about ${Math.round(near.gap)} px from the middle of the mark` };
      return none("no corner is at or near the mark");
    }
    case "faces": {
      const faces = ofKind(pick.selected, "face:");
      if (faces.length) return { refs: faces, confidence: "high", how: `the ${count(faces.length, "face")} ${drawn}` };
      if (pick.spot?.face) return { refs: [pick.spot.face], confidence: "medium", how: "the face the mark is drawn on" };
      if (pick.faces[0]) return { refs: [pick.faces[0].ref], confidence: "low", how: "the face most of the mark lies on" };
      return none("the mark is not on any face");
    }
    case "point": {
      if (pick.spot?.face) return { refs: [pick.spot.face], confidence: "high", how: "the spot where the mark is drawn, on this face" };
      if (pick.spot) return { refs: [], confidence: "low", how: "the mark is on the model but not on a face that can be sketched on" };
      return none("the mark is not on the model");
    }
    case "any": {
      if (pick.selected.length) return { refs: [...pick.selected], confidence: "high", how: `what is ${drawn}` };
      if (pick.spot?.face) return { refs: [pick.spot.face], confidence: "medium", how: "a spot on this face (nothing is wholly inside the mark)" };
      return none("nothing is at the mark");
    }
  }
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const roundTo = (n: number, step: number) => Math.round(n / step) * step;

/** A straight edge's direction in the words a person uses: "vertical", "along X". */
export function directionWord(dir: readonly number[] | null): string {
  if (!dir) return "curved";
  const [x, y, z] = dir.map(Math.abs);
  if (z > 0.95) return "vertical";
  if (x > 0.95) return "horizontal, along X";
  if (y > 0.95) return "horizontal, along Y";
  return "slanted";
}

const describeEdge = (e: MarkEdge) => ({ ref: e.ref, direction: directionWord(e.dir), length_mm: r1(e.length) });

/**
 * Where the mark is, in the words the sketch tools take: the face, the
 * position in the coordinates a new sketch on that face uses ((0, 0) is the
 * world origin projected onto it, sketchFrame.ts), and the size drawn.
 */
function placeOf(pick: MarkPick, frameOf: (face: string) => Frame | undefined): Record<string, unknown> | null {
  const at = pick.spot;
  if (!at) return null;
  const frame = at.face ? sketchFrameOn(at.face, frameOf(at.face), true) : undefined;
  const xy = (p: readonly [number, number, number]) => toSketchXY(frame!, p).map(r1);
  return {
    ...(at.face ? { face: at.face } : {}),
    ...(frame ? { sketch_xy: xy(at.point) } : { note: "This surface is not flat, so nothing can be sketched on it." }),
    ...(at.size && pick.shape === "loop" ? { drawn_diameter_mm: roundTo(at.size, at.size < 10 ? 0.5 : 1) } : {}),
    ...(at.size && pick.shape === "line" ? { drawn_length_mm: roundTo(at.size, at.size < 10 ? 0.5 : 1) } : {}),
    ...(frame && at.from && at.to ? { line_from_xy: xy(at.from), line_to_xy: xy(at.to) } : {}),
    ...(at.thickness ? { wall_thickness_mm: r1(at.thickness) } : {}),
  };
}

const NEXT: Record<Resolved["confidence"], string> = {
  high: "Act on exactly refs. For anything new placed at the mark (a hole, pocket, cut or boss) call sketch_at_mark, which draws it exactly where the user drew, and build on what it returns; never type coordinates for it yourself. Do not add or swap in any other edge or face. Say in a few words what you are doing (\"filleting the vertical edge, 2 mm\").",
  medium: "Before changing anything, say what this is in a few words (name edges by their direction) and ask the user to confirm or to say which one they mean.",
  low: "Nothing of that kind is inside the mark. Say which one is nearest (by its direction) and ask the user to confirm, or to draw again on it, before changing anything.",
  none: "Tell the user nothing of that kind is at the mark, and ask them to draw on or around the exact edge, corner or spot.",
};

const matches = (want: Want, ref: string) =>
  want === "edges" ? ref.startsWith("edge:") : want === "corners" ? ref.startsWith("vertex:") : want === "faces" ? ref.startsWith("face:") : want === "any";

type Marks = Mark | null | readonly Mark[];
const listOf = (m: Marks): readonly Mark[] => (m === null ? [] : "pick" in m ? [m] : m);

/**
 * Which marks a call is about: the one it names; else the marks no request has used yet ("here" after drawing
 * again means the new mark, not the hole made earlier); else all of them ("the same place").
 */
function chosen(m: Marks, raw: Record<string, unknown>): { list: { mark: Mark; n: number }[]; error?: string; earlier?: number[] } {
  const all = listOf(m).map((mark, i) => ({ mark, n: i + 1 }));
  const which = raw.mark;
  if (typeof which !== "number" || !Number.isInteger(which)) {
    const fresh = all.filter((x) => !x.mark.used);
    if (fresh.length && fresh.length < all.length) return { list: fresh, earlier: all.filter((x) => x.mark.used).map((x) => x.n) };
    return { list: all };
  }
  const one = all[which - 1];
  if (!one) return { list: [], error: `There is no mark ${which}: the user drew ${count(all.length, "mark")}.` };
  return { list: [one] };
}

const RANK: Resolved["confidence"][] = ["none", "low", "medium", "high"];

/** One mark read for `want`: what get_pointed says about it. */
function pointedOne(pick: MarkPick, want: Want, frameOf: (face: string) => Frame | undefined) {
  const r = resolveMark(pick, want);
  const place = want === "point" || want === "any" || want === "faces" ? placeOf(pick, frameOf) : null;
  const edges = r.refs.map((ref) => pick.edges.find((e) => e.ref === ref)).filter((e): e is MarkEdge => !!e).map(describeEdge);
  return { r, place, edges };
}

/**
 * The get_pointed result: the refs to act on for this kind of change, how sure that is, where the mark is,
 * and what to do next. With several marks, each is read on its own (`marks`), and `refs` holds them all.
 */
export function pointedResult(
  mark: Marks,
  selection: readonly string[],
  frameOf: (face: string) => Frame | undefined = () => undefined,
  want: Want = "any",
  raw: Record<string, unknown> = {},
): Record<string, unknown> {
  const pick = chosen(mark, raw);
  if (pick.error) return { ok: false, error: pick.error };
  const drawn = pick.list.filter((m) => !markIsEmpty(m.mark.pick));
  // Marks an earlier request used are still drawn: say so, so "the same place" can still reach them.
  const earlier = pick.earlier?.length
    ? { earlier_marks: pick.earlier, earlier_note: `Marks ${pick.earlier.join(", ")} were used by an earlier request and are left out here; pass mark to use one again when the user means it ("the same place", "mark ${pick.earlier[0]}").` }
    : {};
  if (drawn.length > 1) {
    const each = drawn.map(({ mark: m, n }) => ({ n, ...pointedOne(m.pick, want, frameOf) }));
    const refs = [...new Set(each.flatMap((e) => e.r.refs))];
    const confidence = each.map((e) => e.r.confidence).reduce((a, b) => (RANK.indexOf(b) < RANK.indexOf(a) ? b : a));
    return {
      ok: true,
      summary: `${drawn.length} marks: ${each.map((e) => `mark ${e.n}: ${e.r.how} (${e.r.confidence})`).join("; ")}`,
      want,
      refs,
      confidence,
      marks: each.map((e) => ({
        mark: e.n,
        refs: e.r.refs,
        confidence: e.r.confidence,
        found: e.r.how,
        ...(e.edges.length ? { edges: e.edges } : {}),
        ...(e.place ? { place: e.place } : {}),
      })),
      next: `${NEXT[confidence]} The user drew ${drawn.length} marks, numbered in the order drawn: act on all of them unless the user names some ("mark 2", "the first one"); a mark whose own confidence is not high needs the user's word first. For new geometry, sketch_at_mark puts one at every mark at once.`,
      ...earlier,
    };
  }
  const only = drawn[0]?.mark.pick ?? null;
  let r: Resolved = only ? resolveMark(only, want) : none("nothing is drawn on the model");
  // Clicked selection: when nothing was drawn, or the drawing has nothing of the kind wanted.
  if (!r.refs.length && want !== "point") {
    const clicked = selection.filter((s) => matches(want, s));
    if (clicked.length) r = { refs: clicked, confidence: "high", how: `what the user selected by clicking (${count(clicked.length, "item")})` };
  }
  const place = only && (want === "point" || want === "any" || want === "faces") ? placeOf(only, frameOf) : null;
  const edges = r.refs.map((ref) => only?.edges.find((e) => e.ref === ref)).filter((e): e is MarkEdge => !!e).map(describeEdge);
  return {
    ok: true,
    summary: r.refs.length ? `${r.how} (${r.confidence})` : r.how,
    want,
    refs: r.refs,
    confidence: r.confidence,
    found: r.how,
    ...(drawn[0] && listOf(mark).length > 1 ? { mark: drawn[0].n } : {}),
    ...earlier,
    ...(edges.length ? { edges } : {}),
    ...(place ? { place } : {}),
    next: NEXT[r.confidence],
  };
}

// ------------------------------------------------------------------ the tool

export const POINT_TOOL = "get_pointed";

export const POINT_TOOL_DESCRIPTION =
  'Resolve "here", "there", "this", "that" or "these" against what the user drew on the model (or clicked). Call it before acting whenever they point like that, with want set to what the change needs. It returns the refs to act on (exactly those), how sure that is, what to do next, and for new geometry the place: the face and the position on it in sketch coordinates. A mark is the spot the user drew on, never the whole face it sits on. The user may draw several marks, numbered in the order drawn: then each is read on its own under marks, and refs holds them all.';

/** The `mark` argument both mark tools take. */
const MARK_PARAM: JsonSchema = { type: "integer", minimum: 1, description: "Only this mark, numbered in the order the user drew them, when they name one (\"the second one\"); default every mark" };

export const POINT_TOOL_PARAMS: JsonSchema = {
  type: "object",
  properties: {
    want: {
      type: "string",
      enum: [...WANTS],
      description:
        "What the change needs at the mark: edges (fillet, chamfer), point (a new hole, pocket, boss, slot, text or sketch placed where the user drew), faces (shell, offset, delete or extrude a face), corners (a vertex), any (only to say what is marked)",
    },
    mark: MARK_PARAM,
  },
  required: ["want"],
  additionalProperties: false,
};

export const wantOf = (args: Record<string, unknown>): Want => ((WANTS as readonly unknown[]).includes(args.want) ? (args.want as Want) : "any");

// ------------------------------------------------------------------ sketching at the mark

/**
 * Drawing where the user drew is done here, not by the model: copying
 * coordinates from one tool result into another is where a language model
 * slips (it mixed world coordinates and face centres into a cut that landed
 * at the top of the face instead of where it was drawn). The model says what
 * shape and, if the user said, what size; the position and the drawn size
 * come straight from the mark.
 */
export const MARK_SKETCH_TOOL = "sketch_at_mark";

export const MARK_SKETCH_DESCRIPTION =
  "Draw a new sketch exactly where the user drew on the model: on the face they marked, centred on what they drew, as big as they drew it unless a size is given. With several marks on one face it puts one shape at each (one sketch); marks on different faces need one call per mark (mark). Use it for anything new placed \"here\": shape point for a hole (then add_hole at its points), circle for a round pocket, cut or boss, rectangle for a rectangular one (then add_extrude with its regions: operation remove for a cut or pocket, add for a boss). Give diameter, width or height only when the user said a size. Never compute or type the position yourself.";

export const MARK_SKETCH_PARAMS: JsonSchema = {
  type: "object",
  properties: {
    shape: { type: "string", enum: ["point", "circle", "rectangle"], description: "point for a hole centre; circle or rectangle for a pocket, cut or boss" },
    diameter: { type: "number", description: "Circle diameter in mm, only when the user said it (default: as drawn)" },
    width: { type: "number", description: "Rectangle width in mm along the sketch's X, only when the user said it (default: as drawn)" },
    height: { type: "number", description: "Rectangle height in mm along the sketch's Y, only when the user said it (default: as drawn)" },
    name: { type: "string", description: "Name for the sketch" },
    mark: MARK_PARAM,
  },
  required: ["shape"],
  additionalProperties: false,
};

export type MarkSketch = { ok: true; args: Record<string, unknown>; placed: string; depth?: Record<string, unknown> } | { ok: false; error: string };

/**
 * A wall up to this thick (mm) is cut through when the user gives no depth: a hole "here" in a box's side
 * means a hole in that side. Thicker material is not a wall; how deep to go there is the user's to say.
 */
export const WALL_MM = 6;

/** How deep a cut at the mark goes when the user gave no depth: through the marked wall only, never through the part. */
export function depthAdvice(thickness: number | undefined): Record<string, unknown> {
  if (!thickness) return { note: "The material's thickness under the mark is not known. Ask the user how deep, unless they said." };
  const t = r1(thickness);
  if (t <= WALL_MM) {
    return {
      wall_thickness_mm: t,
      unless_the_user_said_a_depth: `cut through this ${t} mm wall only: add_hole with end up_to_next, or add_extrude (operation remove) with end blind and depth ${t} mm`,
      only_if_the_user_said_through: "end through_all, which goes through every wall behind this one too",
    };
  }
  return {
    wall_thickness_mm: t,
    unless_the_user_said_a_depth: `the part is ${t} mm thick here, so ask how deep (or whether to go right through) before cutting`,
  };
}

type Placed = { entity: Record<string, unknown>; placed: string; asDrawn?: boolean; thickness?: number } | { error: string };

/** The shape for one mark, in the coordinates of a new sketch on its face. */
function shapeAt(pick: MarkPick, frame: Frame, raw: Record<string, unknown>, id: string): Placed {
  const spot = pick.spot!;
  const shape = raw.shape === "circle" || raw.shape === "rectangle" ? raw.shape : "point";
  const r2 = (n: number) => Math.round(n * 100) / 100;
  /** Drawn sizes in 0.5 mm steps: a doodle is not a dimension. */
  const nice = (n: number) => Math.max(0.5, Math.round(n * 2) / 2);
  const given = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
  // Where and how big the user drew, in the coordinates of a new sketch on that face: the box round the drawn outline.
  let [cx, cy] = toSketchXY(frame, spot.point);
  let w = 0, h = 0;
  const outline = (spot.outline ?? []).map((p) => toSketchXY(frame, p));
  if (pick.shape === "loop" && outline.length >= 3) {
    const xs = outline.map((p) => p[0]), ys = outline.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
    [w, h] = [x1 - x0, y1 - y0];
  }
  const at: [number, number] = [r2(cx), r2(cy)];
  const base = { id, fixed: true };
  const thickness = spot.thickness;
  if (shape === "point") return { entity: { ...base, type: "point", at }, placed: "a point", thickness };
  if (shape === "circle") {
    const d = given(raw.diameter) ?? (w && h ? nice((w + h) / 2) : spot.size ? nice(spot.size) : undefined);
    if (!d) return { error: "is a tap, so it has no size. Ask the user how big, then call again with diameter." };
    return { entity: { ...base, type: "circle", center: at, diameter: d }, placed: `a ${d} mm circle`, asDrawn: !given(raw.diameter), thickness };
  }
  const W = given(raw.width) ?? (w ? nice(w) : undefined), H = given(raw.height) ?? (h ? nice(h) : undefined);
  if (!W || !H) return { error: "has no width and height (draw a loop for a rectangle). Ask the user how big, then call again with width and height." };
  return { entity: { ...base, type: "rectangle", center: at, width: W, height: H }, placed: `a ${W} × ${H} mm rectangle`, asDrawn: !(given(raw.width) && given(raw.height)), thickness };
}

/** The create_sketch arguments that put `shape` where the mark (or each mark) is, or why it cannot. */
export function markSketchArgs(mark: Marks, frameOf: (face: string) => Frame | undefined, raw: Record<string, unknown>): MarkSketch {
  const pick = chosen(mark, raw);
  if (pick.error) return { ok: false, error: pick.error };
  const list = pick.list.filter((m) => m.mark.pick.spot);
  const several = listOf(mark).length > 1;
  const which = (n: number) => (several ? `Mark ${n}` : "The mark");
  if (!list.length) return { ok: false, error: "Nothing is drawn on the model. Ask the user to draw on the face where it should go." };
  const offFace = list.find((m) => !m.mark.pick.spot!.face);
  if (offFace) return { ok: false, error: `${which(offFace.n)} is not on a face of the part. Ask the user to draw on the face where it should go.` };
  const faces = [...new Set(list.map((m) => m.mark.pick.spot!.face!))];
  if (faces.length > 1) {
    return { ok: false, error: `The marks are on ${faces.length} different faces (${list.map((m) => `mark ${m.n} on ${m.mark.pick.spot!.face}`).join(", ")}). Call sketch_at_mark once for each mark, with mark set.` };
  }
  const face = faces[0];
  const frame = sketchFrameOn(face, frameOf(face), true);
  if (!frame) return { ok: false, error: "The marked surface is not flat, so nothing can be sketched on it. Ask the user to mark a flat face." };
  const shapes: Extract<Placed, { entity: unknown }>[] = [];
  for (const m of list) {
    const one = shapeAt(m.mark.pick, frame, raw, list.length > 1 ? `here${m.n}` : "here");
    if ("error" in one) return { ok: false, error: `${which(m.n)} ${one.error}` };
    shapes.push(one);
  }
  const name = typeof raw.name === "string" && raw.name.trim() ? { name: raw.name.trim() } : {};
  const args = { plane: face, ...name, entities: shapes.map((x) => x.entity) };
  // Through the thinnest marked wall: never deeper than one of the marks can take.
  const walls = shapes.map((x) => x.thickness).filter((t): t is number => !!t);
  const depth = depthAdvice(walls.length === shapes.length ? Math.min(...walls) : undefined);
  const use = raw.shape === "circle" || raw.shape === "rectangle" ? "" : list.length > 1 ? " (use its points for the holes)" : " (use its points for a hole)";
  const drawnSize = (x: (typeof shapes)[number]) => (x.asDrawn ? " (the size they drew)" : "");
  const placed = list.length > 1
    ? `${shapes.length} shapes, one where the user drew each mark (${list.map((m, i) => `mark ${m.n}: ${shapes[i].placed}${drawnSize(shapes[i])}`).join("; ")})${use}`
    : `${shapes[0].placed} where the user drew${drawnSize(shapes[0])}${use}`;
  return { ok: true, args, placed, depth };
}
