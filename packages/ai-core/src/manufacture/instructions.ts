/**
 * Assembly instructions from explode steps. The explode steps are the model's
 * own disassembly: step k moves some instances by a vector, and the picture
 * after step k has every instance at the sum of the vectors of the steps up to
 * k that list it. Building is that played backwards, so by default the
 * instructions run from the last explode step to the first ("assemble"), each
 * page showing the exploded state the parts start from; "disassemble" runs the
 * explode steps in order.
 *
 * On the page of explode step k:
 * - the instances the step moves are `moving`, drawn at their exploded place
 *   with an arrow to where they go;
 * - instances that an earlier explode step moves, and this one does not, are
 *   not in the picture yet (assemble: they go in later) or no longer (disassemble);
 * - the rest are `installed` (parts a later explode step moves, still home) or
 *   `base` (parts no step moves at all), drawn at home.
 * Pure: the picture is drawn elsewhere from `state` and `offsets`.
 */
import type { AssemblyData, Instance, ExplodeStep, M16 } from "../assembly";
import { fastenerOf } from "./frames";
import type { ManufactureDoc } from "./flat";
import type { Vec3 } from "../types";

export type InstanceState = "moving" | "installed" | "base" | "hidden";

export interface StepItem {
  /** The part's name, "M5 × 12 socket head screw" for a fastener. */
  name: string;
  quantity: number;
  /** Instance ids. */
  instances: string[];
  /** Fasteners only: moves in this step, or is mated to something that does. */
  via?: "moves" | "mated";
  kind?: string;
}

export interface InstructionStep {
  number: number;
  of: number;
  /** The explode step this page shows. */
  step_id: string;
  title: string;
  /** The way the parts move on this page, "50 mm along −Z" (into place when assembling). */
  motion: string;
  /** Unit direction and length of the move on this page, mm. */
  direction: Vec3;
  distance: number;
  parts: StepItem[];
  fasteners: StepItem[];
  moving: string[];
  state: Record<string, InstanceState>;
  /** Where each shown instance is drawn: the explode offset for this page. */
  offsets: Record<string, Vec3>;
  /** Where the moving instances start and end up on this page (assemble: the exploded place to home). */
  arrows: { instance: string; from: Vec3; to: Vec3 }[];
  notes: string[];
}

export interface InstructionsPlan {
  assembly: { id: string; name: string };
  direction: "assemble" | "disassemble";
  steps: InstructionStep[];
  /** Instances the steps never move: the base. */
  base: string[];
  warnings: string[];
}

export interface InstructionOptions {
  /** Assembly tab (id or name); the first one by default. */
  assembly?: string;
  direction?: "assemble" | "disassemble";
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** "+Z", "−X", or "(1, 0, 1)" along no single axis. */
export function axisText(v: Vec3): string {
  const l = len(v);
  if (l < 1e-9) return "no move";
  const u = v.map((x) => x / l);
  const k = u.findIndex((x) => Math.abs(x) > 0.999);
  if (k >= 0) return `${u[k] < 0 ? "−" : "+"}${"XYZ"[k]}`;
  return `(${u.map((x) => (Math.round(x * 100) / 100).toString()).join(", ")})`;
}

const sortSteps = (steps: Record<string, ExplodeStep>) =>
  Object.values(steps).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : (a.order ?? a.id) > (b.order ?? b.id) ? 1 : 0));

/** "Side plate 2", "Screw <3>", "Nut #4" are one part: the name without the instance number. */
const stem = (n: string) => n.replace(/\s*[#<(]?\d+[>)]?\s*$/, "").trim() || n;

/** What an instance is called on the page: its part's name, else its own without the number. */
function labelOf(doc: ManufactureDoc, i: Instance): { name: string; fastener: { label: string; kind: string } | null } {
  const f = fastenerOf(doc, i);
  if (f) return { name: f.label, fastener: f };
  const s = doc.studios.find((x) => x.id === i.source.tab);
  const props = (s?.ps.collections?.parts as Record<string, { name?: string }> | undefined)?.[i.source.part];
  const body = s?.regen?.bodies.find((b) => b.id === i.source.part);
  return { name: props?.name ?? (body?.name && !/^Part \d+$/.test(body.name) ? body.name : null) ?? stem(i.name), fastener: null };
}

/** "Z Idler A (1)" and "Rail 2" are copies of one folder; "Meanwell RS-25" is a model number. */
const copyless = (n: string) => n.replace(/(?:\s+\(\d+\)|\s+\d+)+$/, "").trim() || n;

/**
 * A step that moves whole list folders (an imported STEP's sub-assemblies) is
 * named after them: "Z Idler A, Z Idler B" says more than "Install 0, 0 (1)
 * and 16 more" when the file names its bodies by number. Only when those
 * folders hold most of what moves; the parts outside them follow by name.
 */
function folderHead(d: AssemblyData, moving: string[], live: (id: string) => Instance | null, items: StepItem[], away: (id: string) => boolean): { name: string; quantity: number }[] | null {
  const folders = d.folders ?? {};
  if (!Object.keys(folders).length || !moving.length) return null;
  const content = new Map<string, string[]>();
  for (const id of Object.keys(d.instances)) {
    const i = live(id);
    if (!i || i.kind !== "part") continue;
    const seen = new Set<string>();
    for (let f = i.folder; f && folders[f] && !seen.has(f); f = folders[f].parent ?? undefined) {
      seen.add(f);
      (content.get(f) ?? content.set(f, []).get(f)!).push(id);
    }
  }
  const movingSet = new Set(moving);
  // Whole: all of it moves, but for parts not in the picture on this step (a gantry goes in before its belts), and
  // every folder in it takes part: a Z assembly whose idlers wait is not what goes in with its drives.
  const sub = new Map<string, string[]>();
  for (const f of content.keys()) {
    const up = folders[f].parent;
    if (up) (sub.get(up) ?? sub.set(up, []).get(up)!).push(f);
  }
  const moves = (f: string) => content.get(f)!.some((id) => movingSet.has(id));
  const whole = new Set([...content].filter(([f, ids]) => moves(f) && ids.every((id) => movingSet.has(id) || away(id)) && (sub.get(f) ?? []).every(moves)).map(([f]) => f));
  const underWhole = (f: string) => {
    for (let up = folders[f].parent, n = 0; up && folders[up] && n < 64; up = folders[up].parent, n++) if (whole.has(up)) return true;
    return false;
  };
  const top = [...whole].filter((f) => !underWhole(f));
  const covered = new Set(top.flatMap((f) => content.get(f)!.filter((id) => movingSet.has(id))));
  if (covered.size * 2 < moving.length) return null;
  const named = new Map<string, { name: string; quantity: number; size: number }>();
  for (const f of top) {
    const name = copyless(folders[f].name);
    const it = named.get(name) ?? named.set(name, { name, quantity: 0, size: 0 }).get(name)!;
    it.quantity++;
    it.size += content.get(f)!.filter((id) => movingSet.has(id)).length;
  }
  const rest = items.map((x) => ({ name: x.name, quantity: x.instances.filter((id) => !covered.has(id)).length })).filter((x) => x.quantity);
  return [...[...named.values()].sort((a, b) => b.size - a.size || a.name.localeCompare(b.name)), ...rest];
}

export function buildSteps(doc: ManufactureDoc, o: InstructionOptions = {}): InstructionsPlan | { error: string } {
  const asm = o.assembly ? doc.assemblies.find((a) => a.id === o.assembly || a.name.toLowerCase() === o.assembly!.toLowerCase()) : doc.assemblies[0];
  if (!asm) return { error: o.assembly ? `No assembly ${JSON.stringify(o.assembly)}; assemblies: ${doc.assemblies.map((a) => `${a.name} (${a.id})`).join(", ") || "none"}.` : "This document has no assembly: create_tab type assembly, insert parts and add explode steps." };
  const explode = sortSteps(asm.data.explode_steps);
  if (!explode.length) return { error: `${asm.name} has no explode steps: add_explode_step (the instances that move together, and the translation) for each stage of the assembly; each becomes a page.` };
  const warnings: string[] = [];
  const live = (id: string) => {
    const i = asm.data.instances[id];
    return i && !i.suppressed && !i.hidden ? i : null;
  };
  const direction = o.direction ?? "assemble";
  const n = explode.length;
  // Cumulative offsets after each explode step, per instance.
  const cum: Record<string, Vec3>[] = [{}];
  const firstStep = new Map<string, number>();
  const lastStep = new Map<string, number>();
  explode.forEach((s, k) => {
    const prev = cum[k];
    const next: Record<string, Vec3> = { ...prev };
    for (const id of s.instances) {
      if (!live(id)) {
        if (!asm.data.instances[id]) warnings.push(`Step ${k + 1} lists ${id}, which is not an instance of ${asm.name}: skipped.`);
        continue;
      }
      next[id] = add(next[id] ?? [0, 0, 0], s.translate);
      if (!firstStep.has(id)) firstStep.set(id, k);
      lastStep.set(id, k);
    }
    cum.push(next);
  });
  const moved = new Set(explode.flatMap((s) => s.instances.filter(live)));
  const all = Object.values(asm.data.instances).filter((i) => !i.suppressed && !i.hidden && i.kind === "part");
  const base = all.filter((i) => !moved.has(i.id)).map((i) => i.id);
  // Instances a mate joins (through their connectors), for "fasteners involved".
  const connInst = (c: string) => asm.data.connectors[c]?.instance;
  const mated = new Map<string, Set<string>>();
  for (const m of Object.values(asm.data.mates)) {
    if (m.suppressed) continue;
    const a = connInst(m.a), b = connInst(m.b);
    if (!a || !b) continue;
    (mated.get(a) ?? mated.set(a, new Set()).get(a)!).add(b);
    (mated.get(b) ?? mated.set(b, new Set()).get(b)!).add(a);
  }
  const order = direction === "assemble" ? [...explode.keys()].reverse() : [...explode.keys()];
  const steps: InstructionStep[] = order.map((k, p) => {
    const step = explode[k];
    const moving = step.instances.filter((id) => live(id));
    const movingSet = new Set(moving);
    // Assemble starts from the picture after step k; disassemble from the one before it.
    const shown = direction === "assemble" ? cum[k + 1] : cum[k];
    const state: Record<string, InstanceState> = {};
    const offsets: Record<string, Vec3> = {};
    for (const i of all) {
      // Out of the picture only once no step at or after this one moves it: a part a later step carries along with its
      // sub-assembly (an X axis, built on the gantry, then the gantry lowered into the frame) stays between the two.
      const j = lastStep.get(i.id);
      if (movingSet.has(i.id)) state[i.id] = "moving";
      else if (j == null) state[i.id] = "base";
      else if (j < k) state[i.id] = "hidden";
      else state[i.id] = "installed";
      offsets[i.id] = shown[i.id] ?? [0, 0, 0];
    }
    const sign = direction === "assemble" ? -1 : 1;
    const t = step.translate;
    const dist = len(t);
    const dir: Vec3 = dist > 1e-9 ? [(sign * t[0]) / dist, (sign * t[1]) / dist, (sign * t[2]) / dist] : [0, 0, 0];
    const group = (ids: string[], fastenerPass: boolean): StepItem[] => {
      const m = new Map<string, StepItem>();
      for (const id of ids) {
        const i = asm.data.instances[id];
        const l = labelOf(doc, i);
        if (!!l.fastener !== fastenerPass) continue;
        const via = movingSet.has(id) ? "moves" : "mated";
        const key = `${l.name}|${via}`;
        const it = m.get(key) ?? { name: l.name, quantity: 0, instances: [], ...(fastenerPass ? { via, kind: l.fastener!.kind } : {}) } as StepItem;
        it.quantity++;
        it.instances.push(id);
        m.set(key, it);
      }
      return [...m.values()].sort((a, b) => (a.via === b.via ? a.name.localeCompare(b.name) : a.via === "moves" ? -1 : 1));
    };
    // Fasteners a moving part is mated to count too, unless they are not in the picture at all.
    const involved = new Set<string>(moving);
    for (const id of moving) for (const o2 of mated.get(id) ?? []) if (state[o2] && state[o2] !== "hidden" && labelOf(doc, asm.data.instances[o2]).fastener) involved.add(o2);
    const parts = group(moving, false);
    const fasteners = group([...involved], true);
    const notes: string[] = [];
    if (!moving.length) notes.push("This step lists no instances that exist: nothing moves.");
    if (moving.some((id) => (firstStep.get(id) ?? k) < k)) notes.push("Some of these parts also moved in an earlier explode step.");
    const verb = direction === "assemble" ? "Install" : "Remove";
    const loose = [...parts, ...fasteners.filter((f) => f.via === "moves")];
    const who = (folderHead(asm.data, moving, live, loose, (id) => state[id] === "hidden") ?? loose).map((x) => (x.quantity > 1 ? `${x.quantity} × ${x.name}` : x.name));
    const head = who.length <= 3 ? who.join(", ") : `${who.slice(0, 2).join(", ")} and ${who.length - 2} more`;
    return {
      number: p + 1, of: n, step_id: step.id, title: `${verb} ${head || "nothing"}`,
      motion: dist > 1e-9 ? `${Math.round(dist * 10) / 10} mm along ${axisText(dir as Vec3)}${direction === "assemble" ? " into place" : " out"}` : "no move",
      direction: dir, distance: dist, parts, fasteners, moving, state, offsets,
      arrows: moving.map((id) => ({ instance: id, from: shown[id] ?? [0, 0, 0], to: direction === "assemble" ? cum[k][id] ?? [0, 0, 0] : cum[k + 1][id] ?? [0, 0, 0] })),
      notes,
    };
  });
  return { assembly: { id: asm.id, name: asm.name }, direction, steps, base, warnings };
}

/** Pose of an instance for drawing: the solved pose when the host solved the assembly, else the saved one. */
export type Poses = Record<string, M16>;
