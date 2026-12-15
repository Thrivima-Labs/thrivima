/**
 * "Ask AI about this item" and "Capture window as context": the structured
 * model context that goes to the assistant with a picture of the view. The
 * app (right-click, the Assistant's camera button) and MCP (`capture_view`)
 * build it here, so a model reads the same fields from both.
 *
 * Privacy: building it reads only what the caller hands over; capturing is
 * the caller's explicit action, never automatic.
 */

import type { Vec3 } from "./types";

/** The four questions the right-click menu offers. */
export type AskPreset = "explain" | "improve" | "slow" | "dfm";

export const ASK_PRESETS: readonly { id: AskPreset; label: string; prompt: string }[] = [
  { id: "explain", label: "Explain this", prompt: "Explain what this is in the model: how it was made, what it depends on and what depends on it." },
  { id: "improve", label: "Improve this", prompt: "Suggest concrete improvements to this: design intent, robustness of its references, and simpler ways to build it." },
  { id: "slow", label: "Why is this slow", prompt: "Why is this slow to rebuild? Use the rebuild profile and suggest concrete performance fixes, slowest first." },
  { id: "dfm", label: "Suggest DFM fixes", prompt: "Suggest design-for-manufacturing fixes for this, with the process each assumes and the dimensions to change." },
];

/** What a picked ref is, in the words the context uses. */
export type PickedKind = "face" | "edge" | "vertex" | "feature" | "instance" | "sketch" | "part" | "plane" | "mate" | "other";

export function kindOfRef(ref: string): PickedKind {
  const k = ref.slice(0, Math.max(0, ref.indexOf(":")));
  switch (k) {
    case "face": return "face";
    case "edge": return "edge";
    case "vertex": return "vertex";
    case "feature": return "feature";
    case "instance": return "instance";
    case "sline":
    case "spoint":
    case "region": return "sketch";
    case "body": return "part";
    case "plane": return "plane";
    case "mate": return "mate";
    default: return "other";
  }
}

/**
 * A readable label for a ref when the host has no richer one (MCP): "End face
 * of Extrude 1", "Edge of Fillet 1", "Sketch 1 · line", "Top plane".
 */
export function labelRef(ref: string, names: { feature(id: string): string | undefined; body?(id: string): string | undefined }): string {
  const i = ref.indexOf(":");
  const kind = i < 0 ? ref : ref.slice(0, i);
  const rest = i < 0 ? "" : ref.slice(i + 1);
  const ownerOf = (name: string) => {
    const dot = name.indexOf(".");
    return dot > 0 ? names.feature(name.slice(0, dot)) : undefined;
  };
  switch (kind) {
    case "plane": return `${rest.charAt(0).toUpperCase()}${rest.slice(1)} plane`;
    case "feature": return names.feature(rest) ?? "Feature";
    case "body": return names.body?.(rest) ?? "Part";
    case "face": {
      const owner = ownerOf(rest);
      const which = rest.slice(rest.indexOf(".") + 1);
      return owner ? `${which === "start" ? "Start face" : which === "end" ? "End face" : "Face"} of ${owner}` : "Face";
    }
    case "edge":
    case "vertex": {
      const owners = rest.split("#")[0].split("|").map(ownerOf).filter(Boolean);
      return `${kind === "edge" ? "Edge" : "Vertex"}${owners.length ? ` of ${owners[owners.length - 1]}` : ""}`;
    }
    case "sline":
    case "spoint":
    case "region": {
      const owner = names.feature(rest.split(":")[0]) ?? "Sketch";
      return `${owner} · ${kind === "sline" ? "line" : kind === "spoint" ? "point" : "region"}`;
    }
    default: return ref;
  }
}

export interface ContextFeature {
  name: string;
  kind: string;
  suppressed: boolean;
  status?: "ok" | "warning" | "error";
  message?: string;
  /** Rebuild time of the last regeneration, ms. */
  ms?: number;
}

export interface ViewContextInput {
  tab: { kind: string; name: string };
  document?: string;
  picked: readonly { ref: string; label: string }[];
  variables: readonly { name: string; expr: string; value?: string }[];
  features: readonly ContextFeature[];
  units: string;
  camera: { position: Vec3; target: Vec3; up: Vec3; projection: "perspective" | "orthographic" } | null;
  /** The last error or toast the user saw, if any. */
  lastMessage?: { tone: string; title: string; description?: string } | null;
  /** Counts for the rebuild profile (the app knows them from the regeneration). */
  counts?: { bodies: number; faces: number; triangles?: number };
  /** Assembly solve time, ms, when the tab is an assembly. */
  solveMs?: number;
  /** Total rebuild time of the last regeneration, ms. */
  totalMs?: number;
  /** The brief geometry digest (inspect_geometry), when a server gave one: it stands in for the long forms it covers. */
  digest?: Record<string, unknown> | null;
}

export interface RebuildProfile {
  total_ms: number | null;
  /** The slowest ten features, slowest first. */
  slowest: { name: string; kind: string; ms: number; share: number }[];
  features_timed: number;
  bodies: number | null;
  faces: number | null;
  triangles: number | null;
  assembly_solve_ms: number | null;
}

const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

/** Per-feature regeneration ms from the last rebuild: the slowest ten, their share, and the model's size. */
export function rebuildProfile(input: Pick<ViewContextInput, "features" | "counts" | "solveMs" | "totalMs">): RebuildProfile {
  const timed = input.features.filter((f) => !f.suppressed && typeof f.ms === "number" && Number.isFinite(f.ms));
  const sum = timed.reduce((s, f) => s + (f.ms ?? 0), 0);
  const total = input.totalMs ?? (timed.length ? sum : null);
  const slowest = [...timed]
    .sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0))
    .slice(0, 10)
    .map((f) => ({ name: f.name, kind: f.kind, ms: round(f.ms ?? 0), share: sum > 0 ? round((f.ms ?? 0) / sum, 3) : 0 }));
  return {
    total_ms: total == null ? null : round(total),
    slowest,
    features_timed: timed.length,
    bodies: input.counts?.bodies ?? null,
    faces: input.counts?.faces ?? null,
    triangles: input.counts?.triangles ?? null,
    assembly_solve_ms: input.solveMs == null ? null : round(input.solveMs),
  };
}

/** How many of each a context keeps: a big model must not crowd out the question. */
export const CONTEXT_LIMITS = { picked: 40, variables: 80, features: 150 } as const;

export interface ViewContext {
  /** The JSON the model reads. */
  payload: Record<string, unknown>;
  /** The message block: the payload inside <model_context> tags. */
  text: string;
  /** About how many tokens the block costs (4 characters a token). */
  tokens: number;
}

/**
 * The model context for a question about the view: the picked refs with
 * their labels and kinds, the tab, the document's variables, the feature
 * tree (names, kinds, suppression, state), units, camera pose and the last
 * message the user saw; with `perf`, the rebuild profile too.
 */
export function buildViewContext(input: ViewContextInput, o: { perf?: boolean; preset?: AskPreset; capturedAt?: string } = {}): ViewContext {
  const cut = <T>(list: readonly T[], n: number) => ({ items: list.slice(0, n), more: Math.max(0, list.length - n) });
  const picked = cut(input.picked, CONTEXT_LIMITS.picked);
  const vars = cut(input.variables, CONTEXT_LIMITS.variables);
  const feats = cut(input.features, CONTEXT_LIMITS.features);
  // With the digest: its units, counts, geometry and tree (names: ~ suppressed, ! error, ? warning); a pick's kind is its ref's prefix.
  const g = input.digest?.ok ? input.digest : null;
  const geometry = g && Object.fromEntries(Object.entries(g).filter(([k]) => !["ok", "upto", "tokens_est", "tree", "note"].includes(k)));
  const tag = (f: ContextFeature) => `${f.suppressed ? "~" : ""}${f.name}${f.status === "error" ? "!" : f.status === "warning" ? "?" : ""}`;
  const errors = feats.items.filter((f) => f.message && f.status && f.status !== "ok");
  const payload: Record<string, unknown> = {
    ...(o.preset ? { question: o.preset } : {}),
    ...(o.capturedAt ? { captured_at: o.capturedAt } : {}),
    ...(input.document ? { document: input.document } : {}),
    tab: { kind: input.tab.kind, name: input.tab.name },
    ...(geometry ? { geometry } : { units: input.units }),
    picked: picked.items.map((p) => ({ ref: p.ref, label: p.label, ...(geometry ? {} : { kind: kindOfRef(p.ref) }) })),
    ...(picked.more ? { picked_more: picked.more } : {}),
    ...(geometry && !vars.items.length ? {} : { variables: vars.items.map((v) => ({ name: v.name, expr: v.expr, ...(v.value != null && v.value !== v.expr ? { value: v.value } : {}) })) }),
    ...(vars.more ? { variables_more: vars.more } : {}),
    features: geometry
      ? feats.items.map(tag)
      : feats.items.map((f) => ({
          name: f.name,
          kind: f.kind,
          ...(f.suppressed ? { suppressed: true } : {}),
          ...(f.status && f.status !== "ok" ? { status: f.status } : {}),
          ...(f.message && f.status !== "ok" ? { message: f.message } : {}),
        })),
    ...(geometry && errors.length ? { feature_errors: Object.fromEntries(errors.map((f) => [f.name, f.message])) } : {}),
    ...(feats.more ? { features_more: feats.more } : {}),
    ...(geometry && !input.camera
      ? {}
      : {
          camera: input.camera
            ? { position: input.camera.position.map((x) => round(x)), target: input.camera.target.map((x) => round(x)), up: input.camera.up.map((x) => round(x, 4)), projection: input.camera.projection }
            : null,
        }),
    ...(input.lastMessage ? { last_message: input.lastMessage } : {}),
    ...(o.perf ? { rebuild_profile: rebuildProfile(geometry ? { ...input, counts: undefined } : input) } : {}),
  };
  const text = `<model_context>\n${JSON.stringify(payload)}\n</model_context>`;
  return { payload, text, tokens: Math.ceil(text.length / 4) };
}

/** The message a preset sends: its question, then the context block. */
export function presetMessage(preset: AskPreset, picked: readonly { label: string }[]): string {
  const p = ASK_PRESETS.find((x) => x.id === preset)!;
  const what = picked.length ? ` (${picked.slice(0, 3).map((x) => x.label).join(", ")}${picked.length > 3 ? ` and ${picked.length - 3} more` : ""})` : "";
  return `${p.prompt}${what ? `\nAbout: ${what.slice(2, -1)}` : ""}`;
}
