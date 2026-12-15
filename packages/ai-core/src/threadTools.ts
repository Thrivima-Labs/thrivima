/**
 * R8-B: thread representation levels and modeled-thread information.
 *
 * Every thread (a Thread feature or a tapped Hole) is Cosmetic (the solid
 * is unchanged, drawings show the thin-line thread), Modeled (real helical
 * geometry in the solid and its mass) or Simplified (no decoration). A part
 * can override the level for every thread on it: `collections.parts[<body
 * id>].thread_representation`, written with `set_entry` like the part's name
 * and material, so it undoes exactly. The kernel reports what it did per
 * thread in the rebuild (`thread_models`), which `get_thread_info` returns.
 */
import type { ChangeInfo, EngineHost, ToolDef, ToolResult } from "./engine";
import { resolveFeature } from "./engine";
import type { JsonSchema } from "./schema";
import { show } from "./schema";
import type { Feature, Op, PartStudio } from "./types";
import { partStudio, withPartNames } from "./verify";

export const THREAD_LEVELS = ["modeled", "cosmetic", "simplified"] as const;
export type ThreadLevel = (typeof THREAD_LEVELS)[number];
/** The part-property key of the per-part override. */
export const PART_THREAD_KEY = "thread_representation";

/** One thread as the kernel built it (the regenerate JSON's `thread_models`). */
export interface ThreadModelView {
  feature: string;
  body: string;
  face: string;
  designation: string;
  owner: "thread" | "hole";
  representation: ThreadLevel;
  source: "feature" | "body";
  feature_representation: ThreadLevel;
  body_representation?: ThreadLevel;
  geometry?: {
    profile: string;
    internal: boolean;
    major_mm: number;
    minor_mm: number;
    pitch_mm: number;
    flank_angle_deg: number;
    taper: number;
    length_mm: number;
    hand: "right" | "left";
    starts: number;
    start_angle_deg: number;
    runout_mm: number;
    open_start: boolean;
    open_end: boolean;
    surface_diameter_mm: number;
    start: [number, number, number];
    end: [number, number, number];
  };
  volume_delta_mm3?: number;
  tool_cache?: "hit" | "miss";
  result_cache?: "hit" | "miss";
  build_ms?: number;
  warning?: string;
  error?: string;
}

type Commit = (op: Op, change: ChangeInfo, extra?: Record<string, unknown>) => Promise<ToolResult>;

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const LEVEL: JsonSchema = { type: "string", enum: [...THREAD_LEVELS], description: "modeled: real helical geometry in the solid (changes the mass, slower to rebuild); cosmetic: the solid unchanged, drawings show the thin-line thread (the default); simplified: no decoration." };

function studio(host: Pick<EngineHost, "doc" | "tabId">): PartStudio {
  const p = partStudio(host.doc(), host.tabId());
  if (!p) throw new Error("not a Component");
  return p;
}

/** A thread-bearing feature: a Thread, or a tapped Hole. */
function threadFeature(p: PartStudio, key: unknown): { feature?: Feature; param?: string; error?: string } {
  const { feature: f, error } = resolveFeature(p, key);
  if (!f) return { error };
  if (f.kind === "thread") return { feature: f, param: "representation" };
  if (f.kind === "hole") {
    const type = f.params.type?.v;
    // R8-A's tapered_tapped (NPT, Rc) holes carry a thread mark too.
    if (type !== "tapped" && type !== "tapered_tapped") return { error: `${f.name} is a ${typeof type === "string" ? type : "clearance"} hole: only a tapped hole has a thread. Set its type to tapped first (edit_feature ${f.id} {type: "tapped"}).` };
    return { feature: f, param: "thread_representation" };
  }
  return { error: `${f.name} is a ${f.kind}, not a thread: name a Thread feature or a tapped Hole (get_thread_info lists them).` };
}

/** Why a level is in effect, in words. */
function why(t: ThreadModelView): string {
  if (t.source === "body") return `the part's setting (${t.representation}) overrides the feature's (${t.feature_representation})`;
  return `the feature's own setting`;
}

function row(t: ThreadModelView, p: PartStudio, partName: (id: string) => string): Record<string, unknown> {
  const f = p.features[t.feature];
  const g = t.geometry;
  return {
    feature: { id: t.feature, name: f?.name ?? t.feature, kind: f?.kind },
    part: { id: t.body, name: partName(t.body) },
    face: `face:${t.face}`,
    designation: t.designation,
    representation: t.representation,
    why: why(t),
    feature_representation: t.feature_representation,
    ...(t.body_representation ? { part_representation: t.body_representation } : {}),
    ...(g
      ? {
          geometry: {
            profile: g.profile,
            internal: g.internal,
            major_mm: r3(g.major_mm),
            minor_mm: r3(g.minor_mm),
            pitch_mm: r3(g.pitch_mm),
            flank_angle_deg: g.flank_angle_deg,
            taper: g.taper ? `1:${Math.round(1 / Math.abs(g.taper))} on the diameter` : "parallel",
            length_mm: r3(g.length_mm),
            hand: g.hand,
            starts: g.starts,
            start_angle_deg: r3(g.start_angle_deg),
            runout_mm: r3(g.runout_mm),
            ends: `${g.open_start ? "leaves through" : "vanishes at"} the start, ${g.open_end ? "leaves through" : "vanishes at"} the end`,
            start: g.start.map(r3),
            end: g.end.map(r3),
          },
        }
      : {}),
    ...(t.volume_delta_mm3 != null ? { volume_delta_mm3: r3(t.volume_delta_mm3) } : {}),
    ...(t.tool_cache ? { cache: { tool: t.tool_cache, result: t.result_cache ?? "miss" } } : {}),
    ...(t.build_ms != null ? { build_ms: Math.round(t.build_ms) } : {}),
    ...(t.warning ? { warning: t.warning } : {}),
    ...(t.error ? { error: t.error } : {}),
  };
}

export function threadTools(host: EngineHost, commit: Commit): ToolDef[] {
  const threadsNow = (): ThreadModelView[] => (host.regen()?.thread_models ?? []) as ThreadModelView[];
  const names = () => {
    const bodies = withPartNames(host.regen()?.bodies ?? [], partStudio(host.doc(), host.tabId()));
    return (id: string) => bodies.find((b) => b.id === id)?.name ?? id;
  };
  /** A part by id, body:<id> or name (as set_part takes it). */
  const findPart = (key: unknown): { id?: string; name?: string; error?: string } => {
    const p = studio(host);
    const bodies = withPartNames(host.regen()?.bodies ?? [], p);
    const k = String(key ?? "").replace(/^body:/, "");
    const b = bodies.find((x) => x.id === k) ?? bodies.find((x) => x.name?.toLowerCase() === k.toLowerCase());
    const known = (p.collections?.parts ?? {}) as Record<string, unknown>;
    if (b) return { id: b.id, name: b.name ?? b.id };
    if (known[k]) return { id: k, name: k };
    return { error: `No part ${show(key)}; parts: ${bodies.map((x) => `${x.name ?? x.id} (body:${x.id})`).join(", ") || "none yet"}.` };
  };

  return [
    {
      name: "set_thread_representation",
      description:
        "Set how threads are represented: modeled (real helical geometry that changes the solid and its mass), cosmetic (the solid unchanged; drawings show the thin-line thread; the default) or simplified (no decoration). Give feature (a Thread feature or a tapped Hole) to set that thread's own level, or part to override every thread on that part (the part's setting wins; level inherit clears it). Undoes exactly. The result lists the threads with the level now in effect and why.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["level"],
        properties: {
          level: { type: "string", enum: [...THREAD_LEVELS, "inherit"], description: `${LEVEL.description} inherit (parts only): drop the part's override so each feature's own level applies.` },
          feature: { type: "string", description: "A Thread feature or tapped Hole: id or name" },
          part: { type: "string", description: "A part: its id, body:<id> or name (list_bodies)" },
        },
      },
      mutates: true,
      async run(a) {
        const level = String(a.level);
        if ((a.feature == null) === (a.part == null)) return { ok: false, error: "Give feature (one thread) or part (every thread on it), not both or neither." };
        const p = studio(host);
        const tab = host.tabId();
        let res: ToolResult;
        if (a.feature != null) {
          if (level === "inherit") return { ok: false, error: "inherit clears a part's override: give part, or a level (modeled, cosmetic, simplified) for the feature." };
          const { feature: f, param, error } = threadFeature(p, a.feature);
          if (!f || !param) return { ok: false, error: error! };
          res = await commit({ op: "set_param", tab, feature: f.id, key: param, value: { t: "choice", v: level } }, { kind: "edit", features: [f.id], label: `${f.name}: ${level} thread` });
        } else {
          const part = findPart(a.part);
          if (!part.id) return { ok: false, error: part.error! };
          const known = (p.collections?.parts ?? {}) as Record<string, Record<string, unknown>>;
          const value: Record<string, unknown> = { ...(known[part.id] ?? {}) };
          if (level === "inherit") delete value[PART_THREAD_KEY];
          else value[PART_THREAD_KEY] = level;
          const label = level === "inherit" ? `${part.name}: threads as each feature says` : `${part.name}: all threads ${level}`;
          res = await commit({ op: "set_entry", tab, collection: "parts", id: part.id, value: Object.keys(value).length ? value : null }, { kind: "other", label });
        }
        if (!res.ok) return res;
        const pn = names();
        const p2 = studio(host);
        return { ...res, threads: threadsNow().map((t) => row(t, p2, pn)) };
      },
    },
    {
      name: "get_thread_info",
      description:
        "The threads of the Component (Thread features and tapped Holes), each with the representation in effect (modeled, cosmetic, simplified) and why (its own setting or the part's override), its geometry (profile, major and minor diameter, pitch, flank angle, taper, length, hand, starts, runout, start and end points), for a modeled thread the volume it removed and whether the kernel reused a cached build, and any warning or error with its fix. Filter by part or feature.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          part: { type: "string", description: "Only this part (id, body:<id> or name)" },
          feature: { type: "string", description: "Only this feature (id or name)" },
        },
      },
      async run(a) {
        const regen = host.regen();
        if (!regen) return { ok: false, error: host.kernelReason?.() ?? "Nothing is rebuilt yet: threads are reported by the geometry kernel." };
        const p = studio(host);
        let list = threadsNow();
        if (a.part != null) {
          const part = findPart(a.part);
          if (!part.id) return { ok: false, error: part.error! };
          list = list.filter((t) => t.body === part.id);
        }
        if (a.feature != null) {
          const { feature: f, error } = resolveFeature(p, a.feature);
          if (!f) return { ok: false, error: error! };
          list = list.filter((t) => t.feature === f.id);
        }
        const pn = names();
        const rows = list.map((t) => row(t, p, pn));
        const modeled = list.filter((t) => t.representation === "modeled" && t.volume_delta_mm3 != null);
        return {
          ok: true,
          threads: rows,
          ...(rows.length ? {} : { note: "No threads: add_thread on a cylindrical or conical face, or add_hole with type tapped." }),
          ...(modeled.length ? { modeled_volume_removed_mm3: r3(modeled.reduce((s, t) => s + (t.volume_delta_mm3 ?? 0), 0)) } : {}),
        };
      },
    },
  ];
}
