/**
 * R7-I: design for manufacturing, for the Manufacturability panel and for
 * agents alike. The server's kernel runs the checks (gc-features
 * regen/dfm.rs, `POST …/dfm`); this module turns each issue's fix hint into
 * a plan of ops, applies chosen plans as one batch op (one undo step) after
 * a preview proved they clear their issues without breaking the rebuild,
 * and edits the document's DFM profile and waivers. Planners prefer, in
 * order: a driving parameter (set_param), a new feature (Fillet, Draft), a
 * direct edit (Offset face) last.
 */
import type { ChangeInfo, ToolDef, ToolResult } from "./engine";
import type { JsonSchema } from "./schema";
import type { Document, Feature, Op, ParamValue, PartStudio, RegenView, Tab } from "./types";

export const DFM_COLLECTION = "dfm";
export const DFM_PROFILE_KEY = "profile";
export const DFM_WAIVER_PREFIX = "waiver:";

export const DFM_PROCESSES = [
  { id: "injection_molding", label: "Injection moulding", short: "Moulding" },
  { id: "cnc_milling", label: "CNC milling", short: "CNC" },
  { id: "fdm", label: "3D print (FDM)", short: "FDM" },
  { id: "sla", label: "3D print (SLA)", short: "SLA" },
  { id: "sls", label: "3D print (SLS)", short: "SLS" },
  { id: "sheet_metal", label: "Sheet metal", short: "Sheet" },
] as const;
export type DfmProcess = (typeof DFM_PROCESSES)[number]["id"];
export const DFM_PROCESS_IDS: readonly string[] = DFM_PROCESSES.map((p) => p.id);
export const processLabel = (id: string): string => DFM_PROCESSES.find((p) => p.id === id)?.label ?? id;

export const NEEDS_DFM_KERNEL = "The manufacturability check needs a Thrivima server (its geometry kernel); this session has none.";

export interface DfmSource { id: string; publisher?: string; title?: string; url?: string; says?: string; typical?: boolean }
export interface DfmFixHint {
  kind: "set_param" | "add_feature" | "set_profile" | "move_hole" | "advice";
  feature?: string; feature_name?: string; key?: string; value?: unknown;
  feature_kind?: string; params?: Record<string, unknown>; direct?: boolean;
  alternatives?: { value?: unknown; params?: Record<string, unknown> }[];
  faces?: string[]; direction?: [number, number, number]; distance?: number;
  label?: string; merge?: string; text?: string; advice?: string;
}
export interface DfmIssue {
  id: string; check: string; check_label: string; process: string; part: string; part_name: string;
  severity: "error" | "warning" | "info"; title: string; message: string;
  measured: number | null; limit: number | null; unit: string; bound: "min" | "max";
  faces: string[]; edges: string[]; at: [number, number, number] | null; features: string[];
  rule: string; rule_label: string; rule_pack: string; material: string; guideline: string; source: DfmSource;
  fix: DfmFixHint | null; waived: boolean; waiver?: { issue: string; reason: string; author: string; at: string };
}
export interface DfmCheckRow { part: string; part_name: string; process: string; check: string; label: string; tier: "cheap" | "expensive"; status: "pass" | "fail" | "stale" | "n/a" | "error"; count: number; waived: number; ms: number; cached: boolean; note: string | null }
export interface DfmPartPlan { id: string; name: string; kind: string; processes: string[]; process_source: "request" | "made_by" | "guess"; made_by: string | null; material: string | null; suggested: { process: string; reason: string } }
export interface DfmReport {
  ok: true; tab: string; tier: string; parts: DfmPartPlan[]; checks: DfmCheckRow[]; issues: DfmIssue[];
  matrix: { part: string; part_name: string; process: string; label: string; errors: number; warnings: number; stale: number; verdict: string }[];
  summary: { errors: number; warnings: number; waived: number; passed: number; stale: number; not_applicable: number };
  gate: { mode: "off" | "warn" | "block"; declared: boolean; blocks: boolean; warns: boolean };
  profile: DfmProfile; cutters: { name: string; diameter: number; stickout: number | null; tab: string }[];
  rebuild_errors: { feature: string; message: string | null }[];
  timings: { total_ms: number; first_row_ms: number | null };
}
export interface DfmProfile {
  packs?: Record<string, number>; overrides?: Record<string, number>; gate?: "off" | "warn" | "block" | null;
  pull?: unknown; build_direction?: [number, number, number] | null; access?: string[] | null; nominal_wall?: number | null;
}
export interface DfmWaiver { issue: string; check: string; part: string; refs: string[]; reason: string; author: string; at: string }

/** One fix, as the preview lists it: the ops it makes and the issues it should clear. */
export interface DfmPlan {
  id: string;
  label: string;
  /** 1 a driving parameter, 2 a new feature, 3 a direct edit, 0 a DFM profile setting. */
  preference: 0 | 1 | 2 | 3;
  kind: DfmFixHint["kind"];
  issues: string[];
  ops: Op[];
  /** Other ops to try when these do not clear the issues (e.g. the draft the other way). */
  alternatives: Op[][];
}

export interface DfmHost {
  doc(): Document;
  apply(op: Op, change: ChangeInfo): Promise<{ ok: true } | { ok: false; error: string }>;
  newId(prefix: string): string;
  orderKeyBetween(a: string | null, b: string | null): string;
  readOnlyReason?(): string | null;
  /** POST …/dfm (gc-features regen/dfm.rs); `preview` ops ride on top of the head, never saved. */
  dfm?(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  regenTab?(tab: string, configuration?: string | null): Promise<RegenView | null>;
  /** Who waives (a user name, or the assistant). */
  author?(): string;
}

// ------------------------------------------------------------------ document

function studios(doc: Document): Tab[] {
  return Object.values(doc.tabs).filter((t) => t.kind.type === "part_studio").sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : 1));
}

/** A Component by id or name (default the first). */
export function dfmStudio(doc: Document, key: unknown): { tab?: Tab; error?: string } {
  const list = studios(doc);
  if (key == null || key === "") return list[0] ? { tab: list[0] } : { error: "The document has no Component." };
  const k = String(key);
  const t = list.find((x) => x.id === k) ?? list.find((x) => x.name.toLowerCase() === k.toLowerCase());
  return t ? { tab: t } : { error: `No Component ${JSON.stringify(k)}; Components: ${list.map((x) => `${x.name} (${x.id})`).join(", ") || "none"}.` };
}

const collectionsOf = (tab: Tab | undefined): Record<string, Record<string, unknown>> => ((tab?.kind as PartStudio & { type: string } | undefined)?.collections ?? {}) as Record<string, Record<string, unknown>>;

export function dfmProfileOf(tab: Tab | undefined): DfmProfile {
  return (collectionsOf(tab)[DFM_COLLECTION]?.[DFM_PROFILE_KEY] ?? {}) as DfmProfile;
}

export function dfmWaiversOf(tab: Tab | undefined): DfmWaiver[] {
  const c = collectionsOf(tab)[DFM_COLLECTION] ?? {};
  return Object.entries(c)
    .filter(([k, v]) => k.startsWith(DFM_WAIVER_PREFIX) && v && typeof v === "object")
    .map(([k, v]) => ({ issue: k.slice(DFM_WAIVER_PREFIX.length), ...(v as Omit<DfmWaiver, "issue">) }) as DfmWaiver);
}

/** The process each part declares (`parts[<body>].made_by`). */
export function madeByOf(tab: Tab | undefined): Record<string, string> {
  const parts = collectionsOf(tab).parts ?? {};
  const out: Record<string, string> = {};
  for (const [id, v] of Object.entries(parts)) {
    const m = (v as { made_by?: unknown } | null)?.made_by;
    if (typeof m === "string" && DFM_PROCESS_IDS.includes(m)) out[id] = m;
  }
  return out;
}

/** The gate the release dialog shows: off unless a part declares a process. */
export function dfmGateMode(tab: Tab | undefined): "off" | "warn" | "block" {
  if (!Object.keys(madeByOf(tab)).length) return "off";
  const g = dfmProfileOf(tab).gate;
  return g === "block" ? "block" : g === "off" ? "off" : "warn";
}

/** The op that records (or clears, with `reason` null) a waiver of `issue`. */
export function waiverOp(tab: string, issue: DfmIssue, reason: string | null, author: string, at = new Date().toISOString()): Op {
  return {
    op: "set_entry", tab, collection: DFM_COLLECTION, id: `${DFM_WAIVER_PREFIX}${issue.id}`,
    value: reason == null ? null : { check: issue.check, part: issue.part, refs: [...issue.faces, ...issue.edges], reason, author, at },
  };
}

export interface ProfileChange {
  /** part id → process (null clears it). */
  processes?: Record<string, string | null>;
  /** `<process>.<rule>[.<material>]` → value (null clears it). */
  overrides?: Record<string, number | null>;
  gate?: "off" | "warn" | "block" | null;
  pull?: unknown;
  build_direction?: [number, number, number] | null;
  access?: string[] | null;
  nominal_wall?: number | null;
}

/** Ops that change the profile and parts' processes (one batch); a summary for the history. */
export function profileOps(tab: Tab, change: ProfileChange, packVersions: Record<string, number> = {}): { ops: Op[]; label: string; error?: string } {
  const ops: Op[] = [];
  const words: string[] = [];
  const parts = collectionsOf(tab).parts ?? {};
  for (const [part, proc] of Object.entries(change.processes ?? {})) {
    if (proc != null && !DFM_PROCESS_IDS.includes(proc)) return { ops: [], label: "", error: `Unknown process ${JSON.stringify(proc)}; use ${DFM_PROCESS_IDS.join(", ")}.` };
    const cur = { ...((parts[part] ?? {}) as Record<string, unknown>) };
    if (proc == null) delete cur.made_by;
    else cur.made_by = proc;
    ops.push({ op: "set_entry", tab: tab.id, collection: "parts", id: part, value: Object.keys(cur).length ? cur : null });
    words.push(proc == null ? `${part}: no process` : `${part}: ${processLabel(proc)}`);
  }
  const prof: DfmProfile = { ...dfmProfileOf(tab) };
  let touched = false;
  if (change.overrides) {
    const o = { ...(prof.overrides ?? {}) };
    for (const [k, v] of Object.entries(change.overrides)) {
      if (!/^[a-z_]+\.[a-z_]+(\..+)?$/.test(k) || !DFM_PROCESS_IDS.includes(k.split(".")[0])) return { ops: [], label: "", error: `Override keys are <process>.<rule> or <process>.<rule>.<material> (list_dfm_checks lists the rules), not ${JSON.stringify(k)}.` };
      if (v == null) delete o[k];
      else if (typeof v !== "number" || !Number.isFinite(v)) return { ops: [], label: "", error: `Override ${k} must be a number.` };
      else o[k] = v;
      words.push(v == null ? `${k} reset` : `${k} = ${v}`);
    }
    prof.overrides = o;
    touched = true;
  }
  for (const key of ["gate", "pull", "build_direction", "access", "nominal_wall"] as const) {
    if (!(key in change)) continue;
    const v = change[key];
    if (key === "gate" && v != null && !["off", "warn", "block"].includes(String(v))) return { ops: [], label: "", error: "gate is off, warn or block." };
    if (v == null) delete prof[key];
    else (prof as Record<string, unknown>)[key] = v;
    words.push(`${key.replace("_", " ")} ${v == null ? "reset" : JSON.stringify(v)}`);
    touched = true;
  }
  // The packs the document was checked against: pinned when a process is declared.
  const declared = new Set([...Object.values(madeByOf(tab)), ...Object.values(change.processes ?? {}).filter((p): p is string => !!p)]);
  if (declared.size) {
    const packs = { ...(prof.packs ?? {}) };
    for (const p of declared) if (packs[p] == null && packVersions[p] != null) packs[p] = packVersions[p];
    if (JSON.stringify(packs) !== JSON.stringify(prof.packs ?? {})) {
      prof.packs = packs;
      touched = true;
    }
  }
  if (touched) ops.push({ op: "set_entry", tab: tab.id, collection: DFM_COLLECTION, id: DFM_PROFILE_KEY, value: prof });
  return { ops, label: `Manufacturability: ${words.join(", ") || "profile"}` };
}

// ------------------------------------------------------------------ planning

const expr = (v: unknown): ParamValue => ({ t: "expr", v: String(v) });

function lastOrder(tab: Tab): string | null {
  const fs = Object.values((tab.kind as PartStudio).features ?? {});
  return fs.reduce<string | null>((m, f) => (m == null || f.order > m ? f.order : m), null);
}

interface PlanCtx { host: Pick<DfmHost, "newId" | "orderKeyBetween">; tab: Tab; view: RegenView | null }

function paramValue(v: unknown): ParamValue {
  if (Array.isArray(v)) return { t: "refs", v: v.map(String) };
  if (typeof v === "boolean") return { t: "bool", v };
  return expr(v);
}

/** move_hole: the circle of the bore's sketch moves along `direction` (world) by `distance`. */
function moveHoleOps(c: PlanCtx, hint: DfmFixHint): { ops: Op[]; error?: string } {
  const face = hint.faces?.[0];
  if (!face || !hint.direction || !hint.distance) return { ops: [], error: "no hole to move" };
  const name = face.replace(/^face:/, "");
  const segs = name.split(".");
  const ps = c.tab.kind as PartStudio;
  const feat = ps.features[segs[0]];
  const circle = segs[segs.length - 1];
  const prof = feat?.params.profiles;
  const region = prof?.t === "refs" ? prof.v.find((r) => r.startsWith("region:")) : undefined;
  const sk = region?.split(":")[1];
  const sketch = sk ? ps.features[sk] : undefined;
  const geom = sketch?.params.geometry;
  if (!sketch || geom?.t !== "json") return { ops: [], error: `the hole ${face} is not a sketch circle this planner can move` };
  const g = structuredClone(geom.v) as { points: { id: string; x: number; y: number }[]; entities: { id: string; type: string; center?: string }[]; constraints?: unknown[] };
  const ent = g.entities.find((e) => e.id === circle && e.type === "circle");
  const pt = ent?.center ? g.points.find((p) => p.id === ent.center) : undefined;
  if (!pt) return { ops: [], error: `no circle ${circle} in ${sketch.name}` };
  const frames = (c.view as unknown as { sketch_frames?: Record<string, { x: number[]; y: number[] }> } | null)?.sketch_frames;
  const plane = sketch.params.plane?.t === "refs" ? sketch.params.plane.v[0] : "plane:top";
  const f = frames?.[sk!] ?? (c.view?.planes?.[plane] as { x: number[]; y: number[] } | undefined) ?? (plane === "plane:top" ? { x: [1, 0, 0], y: [0, 1, 0] } : undefined);
  if (!f) return { ops: [], error: `the frame of ${sketch.name} is unknown` };
  const d = hint.direction;
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  pt.x = Math.round((pt.x + dot(d, f.x) * hint.distance) * 1e6) / 1e6;
  pt.y = Math.round((pt.y + dot(d, f.y) * hint.distance) * 1e6) / 1e6;
  return { ops: [{ op: "set_param", tab: c.tab.id, feature: sketch.id, key: "geometry", value: { t: "json", v: g } }] };
}

/**
 * Plans for issues, merged: one Fillet for every sharp edge that wants the
 * same radius, one parameter edit per feature and key, one Draft per
 * neutral plane and angle. Issues without an automatic fix are listed in `manual`.
 */
export function planDfmFixes(doc: Document, tabId: string, issues: readonly DfmIssue[], host: Pick<DfmHost, "newId" | "orderKeyBetween">, view: RegenView | null = null): { plans: DfmPlan[]; manual: { issue: string; title: string; advice: string }[] } {
  const tab = doc.tabs[tabId];
  if (!tab || tab.kind.type !== "part_studio") return { plans: [], manual: [] };
  const c: PlanCtx = { host, tab, view };
  const groups = new Map<string, { hint: DfmFixHint; issues: DfmIssue[] }>();
  const manual: { issue: string; title: string; advice: string }[] = [];
  for (const i of issues) {
    const h = i.fix;
    if (!h || h.kind === "advice" || i.waived) {
      if (!i.waived) manual.push({ issue: i.id, title: i.title, advice: h?.text ?? "No automatic fix." });
      continue;
    }
    const key = h.merge ?? `${h.kind}:${i.id}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { hint: structuredClone(h), issues: [i] });
    else {
      g.issues.push(i);
      // Merging features: the refs add up (edges of one Fillet, faces of one Draft).
      if (h.kind === "add_feature" && h.params && g.hint.params) {
        for (const [k, v] of Object.entries(h.params)) {
          if (Array.isArray(v)) g.hint.params[k] = [...new Set([...(g.hint.params[k] as string[]), ...v.map(String)])];
        }
      }
    }
  }
  const plans: DfmPlan[] = [];
  let order = lastOrder(tab);
  let n = 0;
  for (const [, { hint, issues: list }] of groups) {
    const id = `plan-${list[0].id.replace(/^dfm-/, "")}`;
    const label = hint.label ?? list[0].title;
    let ops: Op[] = [];
    const alternatives: Op[][] = [];
    let preference: DfmPlan["preference"] = 1;
    if (hint.kind === "set_param") {
      // R8-A: a hint may set more than one parameter of the feature (`params`: a Hole's thread depth and its drill depth).
      const extra = (params: Record<string, unknown> | undefined): Op[] =>
        Object.entries(params ?? {}).map(([key, v]) => ({ op: "set_param", tab: tab.id, feature: hint.feature!, key, value: typeof v === "boolean" ? { t: "bool", v } : expr(v) }) as Op);
      ops = [{ op: "set_param", tab: tab.id, feature: hint.feature!, key: hint.key!, value: expr(hint.value) }, ...extra(hint.params)];
      for (const a of hint.alternatives ?? []) {
        if (a.value != null) alternatives.push([{ op: "set_param", tab: tab.id, feature: hint.feature!, key: hint.key!, value: expr(a.value) }, ...extra(hint.params)]);
        else if (a.params) alternatives.push(extra(a.params));
      }
    } else if (hint.kind === "add_feature") {
      preference = hint.direct ? 3 : 2;
      const make = (params: Record<string, unknown>): Op => {
        const o = host.orderKeyBetween(order, null);
        const f: Feature = { id: host.newId("dfm"), name: label, order: o, kind: hint.feature_kind!, suppressed: false, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, paramValue(v)])) };
        return { op: "add_feature", tab: tab.id, feature: f };
      };
      const op = make(hint.params ?? {});
      order = (op as { feature: Feature }).feature.order;
      ops = [op];
      for (const a of hint.alternatives ?? []) {
        const alt = make({ ...(hint.params ?? {}), ...(a.params ?? {}) }) as { op: "add_feature"; tab: string; feature: Feature };
        alt.feature.order = order;
        alt.feature.id = (op as { feature: Feature }).feature.id;
        alternatives.push([alt]);
      }
    } else if (hint.kind === "set_profile") {
      preference = 0;
      const prof = { ...dfmProfileOf(tab), [hint.key!]: hint.value };
      ops = [{ op: "set_entry", tab: tab.id, collection: DFM_COLLECTION, id: DFM_PROFILE_KEY, value: prof }];
    } else if (hint.kind === "move_hole") {
      const m = moveHoleOps(c, hint);
      if (!ops.length && m.error) {
        manual.push({ issue: list[0].id, title: list[0].title, advice: `${hint.label ?? "Move the hole"}: ${m.error}.` });
        continue;
      }
      ops = m.ops;
    }
    if (!ops.length) continue;
    n++;
    plans.push({ id, label, preference, kind: hint.kind, issues: list.map((i) => i.id), ops, alternatives });
  }
  void n;
  plans.sort((a, b) => a.preference - b.preference);
  return { plans, manual };
}

// ------------------------------------------------------------------ running

export interface DfmApplyOutcome {
  ok: boolean;
  error?: string;
  applied: { plan: string; label: string; issues: string[]; variant?: number }[];
  /** Issues the applied fixes raised that were not there before. */
  new_issues?: { id: string; title: string; part_name: string; severity: string }[];
  rolled_back: { plan: string; label: string; issues: string[]; reason: string }[];
  before: DfmReport["summary"] | null;
  after: DfmReport["summary"] | null;
  report?: DfmReport;
}

/**
 * Apply plans as one batch op (one undo step). Each is previewed first with
 * the others: a plan whose issues are still there (after its alternatives
 * were tried), or that breaks the rebuild, is left out and reported. When
 * the fixes clear their issues but raise new ones on the same part (a draft
 * that traps a shelled core), the plan's alternative is tried and the set
 * with the fewest new issues is applied; any left are reported.
 */
export async function applyDfmPlans(host: DfmHost, tabId: string, plans: readonly DfmPlan[], base: Record<string, unknown> = {}, before: DfmReport | null = null): Promise<DfmApplyOutcome> {
  const reason = host.readOnlyReason?.();
  if (reason) return { ok: false, error: reason, applied: [], rolled_back: [], before: before?.summary ?? null, after: null };
  if (!host.dfm) return { ok: false, error: NEEDS_DFM_KERNEL, applied: [], rolled_back: [], before: before?.summary ?? null, after: null };
  type Live = { plan: DfmPlan; alt: number; explored: boolean };
  let live: Live[] = plans.map((p) => ({ plan: p, alt: -1, explored: false }));
  const rolled: DfmApplyOutcome["rolled_back"] = [];
  const opsOf = (x: Live) => (x.alt < 0 ? x.plan.ops : x.plan.alternatives[x.alt]);
  const known = new Set((before?.issues ?? []).filter((i) => !i.waived).map((i) => i.id));
  const partOf = new Map((before?.issues ?? []).map((i) => [i.id, i.part]));
  let best: { live: Live[]; added: number; report: DfmReport } | null = null;
  let exploring: Live | null = null;
  for (let round = 0; round < 8 && live.length; round++) {
    const preview = live.flatMap(opsOf);
    let r: DfmReport;
    try {
      r = (await host.dfm({ ...base, tab: tabId, preview, fresh: false })) as unknown as DfmReport;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (exploring && best) {
        live = best.live.map((x) => ({ ...x }));
        exploring = null;
        continue;
      }
      // The preview itself failed: drop the last plan and try again.
      const bad = live.pop()!;
      rolled.push({ plan: bad.plan.id, label: bad.plan.label, issues: bad.plan.issues, reason: `the preview failed: ${msg}` });
      continue;
    }
    const open = new Set(r.issues.filter((i) => !i.waived).map((i) => i.id));
    const broken = r.rebuild_errors ?? [];
    const failing = live.filter((x) => x.plan.issues.some((i) => open.has(i)) || (broken.length > 0 && x.plan.kind === "add_feature" && broken.some((b) => opsOf(x).some((o) => o.op === "add_feature" && o.feature.id === b.feature))));
    if (!failing.length && !broken.length) {
      const added = before ? r.issues.filter((i) => !i.waived && !known.has(i.id)) : [];
      if (!best || added.length < best.added) best = { live: live.map((x) => ({ ...x })), added: added.length, report: r };
      exploring = null;
      const parts = new Set(added.map((i) => i.part));
      const next = added.length ? live.find((x) => !x.explored && x.alt + 1 < x.plan.alternatives.length && x.plan.issues.some((i) => parts.has(partOf.get(i) ?? ""))) : undefined;
      if (next && best.added > 0) {
        next.explored = true;
        next.alt += 1;
        exploring = next;
        continue;
      }
      break;
    }
    if (exploring && best) {
      // The alternative made things worse: back to the best set found.
      live = best.live.map((x) => ({ ...x, explored: x.plan === exploring!.plan ? true : x.explored }));
      exploring = null;
      break;
    }
    const next: Live[] = [];
    for (const x of live) {
      if (!failing.includes(x)) {
        next.push(x);
        continue;
      }
      if (x.alt + 1 < x.plan.alternatives.length) {
        next.push({ plan: x.plan, alt: x.alt + 1, explored: true });
        continue;
      }
      const why = x.plan.issues.some((i) => open.has(i)) ? "the issue was still there after the change" : `the rebuild failed: ${broken.map((b) => b.message ?? b.feature).join("; ")}`;
      rolled.push({ plan: x.plan.id, label: x.plan.label, issues: x.plan.issues, reason: why });
    }
    // A broken rebuild nobody owns: the direct edits go first, then the newest plan.
    if (next.length === live.length && broken.length && !failing.length) {
      const i = next.findIndex((x) => x.plan.preference === 3);
      const bad = next.splice(i >= 0 ? i : next.length - 1, 1)[0];
      rolled.push({ plan: bad.plan.id, label: bad.plan.label, issues: bad.plan.issues, reason: `the rebuild failed: ${broken.map((b) => b.message ?? b.feature).join("; ")}` });
    }
    live = next;
  }
  if (!best) return { ok: false, error: rolled.length ? "No fix could be applied without leaving its issue or breaking the rebuild; nothing changed." : "Nothing to apply.", applied: [], rolled_back: rolled, before: before?.summary ?? null, after: null };
  const chosen = best.live;
  const label = `Manufacturability fixes: ${chosen.map((x) => x.plan.label + (x.alt >= 0 ? " (other way)" : "")).join("; ")}`;
  const ops = chosen.flatMap(opsOf);
  const res = await host.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, { kind: "other", label });
  if (!res.ok) return { ok: false, error: res.error, applied: [], rolled_back: rolled, before: before?.summary ?? null, after: null };
  const added = before ? best.report.issues.filter((i) => !i.waived && !known.has(i.id)) : [];
  return {
    ok: true,
    applied: chosen.map((x) => ({ plan: x.plan.id, label: x.plan.label, issues: x.plan.issues, ...(x.alt >= 0 ? { variant: x.alt + 1 } : {}) })),
    rolled_back: rolled,
    ...(added.length ? { new_issues: added.map((i) => ({ id: i.id, title: i.title, part_name: i.part_name, severity: i.severity })) } : {}),
    before: before?.summary ?? null,
    after: best.report.summary,
    report: best.report,
  };
}

/** CSV of a report's issues (the panel's Export and agents share it). */
export function dfmCsv(r: Pick<DfmReport, "issues">): string {
  const cols = ["id", "part_name", "process", "check_label", "severity", "title", "measured", "limit", "unit", "faces", "edges", "rule_pack", "guideline", "source", "waived", "waiver_reason"];
  const esc = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = r.issues.map((i) => [i.id, i.part_name, processLabel(i.process), i.check_label, i.severity, i.title, i.measured, i.limit, i.unit, i.faces.join(" "), i.edges.join(" "), i.rule_pack, i.guideline, [i.source.publisher, i.source.title, i.source.url].filter(Boolean).join(" — ") + (i.source.typical ? " (typical)" : ""), i.waived ? "yes" : "", i.waiver?.reason ?? ""].map(esc).join(","));
  return [cols.join(","), ...rows].join("\n") + "\n";
}

// ------------------------------------------------------------------ tools

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const strList = (description: string): JsonSchema => ({ description, anyOf: [{ type: "string", minLength: 1 }, { type: "array", items: { type: "string", minLength: 1 }, minItems: 1 }] } as JsonSchema);
const TAB = str("Component tab id or name; default the first Component");
const list = (v: unknown): string[] | undefined => (v == null ? undefined : (Array.isArray(v) ? v : [v]).map(String));

/** An issue as a model reads it: what, where, how far off, why, and the plans. */
function issueView(i: DfmIssue, plans: DfmPlan[]) {
  const mine = plans.filter((p) => p.issues.includes(i.id));
  return {
    id: i.id, check: i.check, process: i.process, part: i.part, part_name: i.part_name, severity: i.severity, title: i.title, message: i.message,
    measured: i.measured, limit: i.limit, unit: i.unit, bound: i.bound, faces: i.faces, edges: i.edges, features: i.features,
    rule: `${i.rule_pack}:${i.rule}`, guideline: i.guideline,
    source: { publisher: i.source.publisher, title: i.source.title, url: i.source.url || undefined, typical: i.source.typical || undefined },
    waived: i.waived, ...(i.waiver ? { waiver: i.waiver } : {}),
    fix_plans: mine.map((p) => ({ id: p.id, label: p.label, kind: p.kind, preference: ["dfm profile", "parameter", "new feature", "direct edit"][p.preference], also_fixes: p.issues.filter((x) => x !== i.id) })),
    ...(mine.length ? {} : { fix_advice: i.fix?.text ?? i.fix?.advice ?? "No automatic fix." }),
  };
}

async function report(host: DfmHost, tab: Tab, args: Record<string, unknown>): Promise<{ r?: DfmReport; error?: string }> {
  if (!host.dfm) return { error: NEEDS_DFM_KERNEL };
  try {
    const r = (await host.dfm({ tab: tab.id, ...args })) as unknown as DfmReport;
    return { r };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export function dfmTools(host: DfmHost): ToolDef[] {
  const view = async (tab: string) => (host.regenTab ? await host.regenTab(tab).catch(() => null) : null);
  const runArgs = (a: Record<string, unknown>) => ({
    ...(a.parts != null ? { parts: list(a.parts) } : {}),
    ...(a.processes != null ? { processes: list(a.processes) } : {}),
    ...(a.checks != null ? { checks: list(a.checks) } : {}),
    ...(a.tier ? { tier: a.tier } : {}),
  });
  return [
    {
      name: "list_dfm_checks",
      description:
        "What the manufacturability check (run_dfm) knows: the processes (injection_molding, cnc_milling, fdm, sla, sls, sheet_metal), every check with its tier (cheap: every edit; expensive: ray casting), the versioned rule packs with each rule's limit (per material where it varies), unit, severity and source (publisher, title, URL; 'typical' where no published guideline backs it), and this Component's DFM profile (studio): each part's process (made_by), rule overrides, waivers, gate mode and the CAM cutters used for milling checks.",
      parameters: obj({ tab: TAB, process: { type: "string", enum: [...DFM_PROCESS_IDS], description: "Only this process" } }),
      async run(a) {
        if (!host.dfm) return { ok: false, error: NEEDS_DFM_KERNEL };
        const { tab, error } = dfmStudio(host.doc(), a.tab);
        if (!tab) return { ok: false, error: error! };
        try {
          const out = await host.dfm({ tab: tab.id, action: "catalog" });
          if (a.process) {
            const p = String(a.process);
            out.checks = (out.checks as { process: string }[]).filter((c) => c.process === p);
            out.packs = (out.packs as { process: string }[]).filter((c) => c.process === p);
          }
          return { ok: true, ...out };
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      },
    },
    {
      name: "run_dfm",
      description:
        "Run Thrivima's manufacturability check across every part against its process's rules (its made_by process; else the suggested one, flagged process_source: guess), or the processes given (several give a comparison matrix: which process suits each part). Returns issues with stable ids, severity, measured against limit with units, face and edge refs, the rule and its source, waived state, and fix_plans to pass to apply_dfm_fix; plus a pass/fail row per check, the matrix, and the release gate. Changes nothing.",
      parameters: obj({
        tab: TAB,
        parts: strList("Part ids or names (list_bodies); default every part"),
        processes: { ...strList(`Processes to check every part against (default each part's own): ${DFM_PROCESS_IDS.join(", ")}`), } as JsonSchema,
        checks: strList("Only these check ids (list_dfm_checks)"),
        tier: { type: "string", enum: ["all", "cheap", "expensive"], description: "cheap skips ray casting (wall thickness, undercuts, tool reach, access); default all" },
      }),
      async run(a) {
        const { tab, error } = dfmStudio(host.doc(), a.tab);
        if (!tab) return { ok: false, error: error! };
        const { r, error: e } = await report(host, tab, runArgs(a));
        if (!r) return { ok: false, error: e! };
        const { plans, manual } = planDfmFixes(host.doc(), tab.id, r.issues, host, await view(tab.id));
        return {
          ok: true,
          tab: { id: tab.id, name: tab.name },
          summary: r.summary,
          gate: r.gate,
          parts: r.parts.map((p) => ({ id: p.id, name: p.name, processes: p.processes, process_source: p.process_source, material: p.material, suggested: p.suggested })),
          ...(r.matrix.length > r.parts.length ? { matrix: r.matrix } : {}),
          issues: r.issues.map((i) => issueView(i, plans)),
          checks: r.checks.map((c) => ({ part: c.part, process: c.process, check: c.check, status: c.status, count: c.count, ...(c.note ? { note: c.note } : {}) })),
          fix_plans: plans.map((p) => ({ id: p.id, label: p.label, kind: p.kind, issues: p.issues })),
          ...(manual.length ? { no_automatic_fix: manual.length } : {}),
          timings_ms: r.timings,
          ...(r.parts.some((p) => p.process_source === "guess") ? { note: "Parts without a process were checked against the suggested one; set_dfm_profile with processes declares it (and turns the release gate on)." } : {}),
        };
      },
    },
    {
      name: "apply_dfm_fix",
      description:
        "Fix manufacturability issues: give issue ids (from run_dfm), plan ids (fix_plans), or all: true. Plans prefer editing a driving parameter (an extrude's draft, a Shell's thickness, a Fillet's or Rib's size, the sheet's bend radius), then adding a feature (Fillet, Draft), then a direct edit (Offset face). They are previewed together on the server first; a plan whose issue is still there (after trying its alternative, e.g. the draft the other way) or that breaks the rebuild is left out and reported in rolled_back. The rest is applied as one change (one undo step) named after each fix, and the check runs again: before and after summaries.",
      parameters: obj({
        tab: TAB,
        issues: strList("Issue ids (dfm-…) to fix"),
        plans: strList("Plan ids (plan-…) from run_dfm's fix_plans"),
        all: { type: "boolean", description: "Every issue that has an automatic fix" },
      }),
      mutates: true,
      async run(a) {
        const { tab, error } = dfmStudio(host.doc(), a.tab);
        if (!tab) return { ok: false, error: error! };
        const { r, error: e } = await report(host, tab, {});
        if (!r) return { ok: false, error: e! };
        const { plans, manual } = planDfmFixes(host.doc(), tab.id, r.issues, host, await view(tab.id));
        const wantIssues = list(a.issues) ?? [];
        const wantPlans = list(a.plans) ?? [];
        if (!a.all && !wantIssues.length && !wantPlans.length) return { ok: false, error: "Say which: issues (ids), plans (ids) or all: true." };
        const unknown = [...wantIssues.filter((i) => !r.issues.some((x) => x.id === i)), ...wantPlans.filter((p) => !plans.some((x) => x.id === p))];
        if (unknown.length) return { ok: false, error: `Not current: ${unknown.join(", ")}. Run run_dfm again for current ids (an issue that is gone is fixed already).` };
        const chosen = a.all ? plans : plans.filter((p) => wantPlans.includes(p.id) || p.issues.some((i) => wantIssues.includes(i)));
        const noFix = wantIssues.filter((i) => !plans.some((p) => p.issues.includes(i)));
        if (!chosen.length) return { ok: false, error: `No automatic fix for ${noFix.join(", ") || "these issues"}: ${manual.filter((m) => noFix.includes(m.issue)).map((m) => m.advice).join(" ") || "see each issue's fix_advice."}` };
        const out = await applyDfmPlans(host, tab.id, chosen, {}, r);
        const { report: after, ...rest } = out;
        return {
          ...rest,
          ...(after ? { remaining: after.issues.filter((i) => !i.waived).map((i) => ({ id: i.id, title: i.title, severity: i.severity })) } : {}),
          ...(noFix.length ? { without_automatic_fix: noFix } : {}),
        } as ToolResult;
      },
    },
    {
      name: "waive_dfm_issue",
      description: "Accept a manufacturability issue (as reviewed and fine): it stays listed, greyed with the reason and author, and no longer counts towards the badge or the release gate. The waiver is stored by the issue's face and edge refs (it shows in version diffs). Needs a reason.",
      parameters: obj({ tab: TAB, issue: str("Issue id (dfm-…) from run_dfm"), reason: str("Why it is acceptable") }, ["issue", "reason"]),
      mutates: true,
      async run(a) {
        const { tab, error } = dfmStudio(host.doc(), a.tab);
        if (!tab) return { ok: false, error: error! };
        const { r, error: e } = await report(host, tab, {});
        if (!r) return { ok: false, error: e! };
        const i = r.issues.find((x) => x.id === a.issue);
        if (!i) return { ok: false, error: `No current issue ${JSON.stringify(a.issue)}; run_dfm lists them.` };
        if (i.waived) return { ok: true, issue: i.id, note: "Already waived.", waiver: i.waiver };
        const op = waiverOp(tab.id, i, String(a.reason), host.author?.() ?? "assistant");
        const res = await host.apply(op, { kind: "other", label: `Waived ${i.title} on ${i.part_name}` });
        return res.ok ? { ok: true, issue: i.id, title: i.title, waived: true, reason: String(a.reason) } : { ok: false, error: res.error };
      },
    },
    {
      name: "unwaive_dfm_issue",
      description: "Remove a waiver: the issue counts again.",
      parameters: obj({ tab: TAB, issue: str("Issue id (dfm-…)") }, ["issue"]),
      mutates: true,
      async run(a) {
        const { tab, error } = dfmStudio(host.doc(), a.tab);
        if (!tab) return { ok: false, error: error! };
        const reason = host.readOnlyReason?.();
        if (reason) return { ok: false, error: reason };
        const w = dfmWaiversOf(tab).find((x) => x.issue === a.issue);
        if (!w) return { ok: false, error: `No waiver for ${JSON.stringify(a.issue)}; waivers: ${dfmWaiversOf(tab).map((x) => x.issue).join(", ") || "none"}.` };
        const res = await host.apply({ op: "set_entry", tab: tab.id, collection: DFM_COLLECTION, id: `${DFM_WAIVER_PREFIX}${w.issue}`, value: null }, { kind: "other", label: `Removed the waiver of ${w.check}` });
        return res.ok ? { ok: true, issue: w.issue, waived: false } : { ok: false, error: res.error };
      },
    },
    {
      name: "set_dfm_profile",
      description:
        "Set how parts are checked for manufacturability: processes (part id → process, null clears; stored as the part's made_by, which the BOM shows), rule overrides (\"<process>.<rule>\" or \"<process>.<rule>.<material>\" → value, null resets; list_dfm_checks names the rules), the release gate (warn: the default once a part declares a process; block: errors stop a release; off), the moulding pull direction, the printing build direction, milling setup directions (access: [\"+z\", \"-z\", …]) and the nominal wall for rib ratios. One change (one undo step).",
      parameters: obj({
        tab: TAB,
        processes: { type: "object", description: "part id → process or null", additionalProperties: { anyOf: [{ type: "string", enum: [...DFM_PROCESS_IDS] }, { type: "null" }] } } as JsonSchema,
        overrides: { type: "object", description: "rule key → number or null", additionalProperties: { anyOf: [{ type: "number" }, { type: "null" }] } } as JsonSchema,
        gate: { anyOf: [{ type: "string", enum: ["off", "warn", "block"] }, { type: "null" }] } as JsonSchema,
        pull: { description: 'Moulding pull direction: "plane:top" (+Z, default), a face or [x, y, z]; null resets', anyOf: [{ type: "string" }, { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 }, { type: "null" }] } as JsonSchema,
        build_direction: { description: "Printing build direction [x, y, z] (default +Z); null resets", anyOf: [{ type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 }, { type: "null" }] } as JsonSchema,
        access: { description: 'Milling setup directions, e.g. ["+z", "-z", "+x"] (default +z and -z); null resets', anyOf: [{ type: "array", items: { type: "string", pattern: "^[+-]?[xyzXYZ]$" }, minItems: 1 }, { type: "null" }] } as JsonSchema,
        nominal_wall: { anyOf: [{ type: "number", exclusiveMinimum: 0 }, { type: "null" }], description: "Nominal wall, mm (rib ratio); default a Shell's thickness, else measured" } as JsonSchema,
      }),
      mutates: true,
      async run(a) {
        const { tab, error } = dfmStudio(host.doc(), a.tab);
        if (!tab) return { ok: false, error: error! };
        const reason = host.readOnlyReason?.();
        if (reason) return { ok: false, error: reason };
        const { tab: _t, ...change } = a;
        let versions: Record<string, number> = {};
        if (host.dfm && change.processes) {
          try {
            const cat = await host.dfm({ tab: tab.id, action: "catalog" });
            versions = Object.fromEntries((cat.packs as { process: string; version: number }[]).map((p) => [p.process, p.version]));
          } catch {
            /* the pack version is pinned on the next change */
          }
        }
        const { ops, label, error: e } = profileOps(tab, change as ProfileChange, versions);
        if (e) return { ok: false, error: e };
        if (!ops.length) return { ok: false, error: "Nothing to change: give processes, overrides, gate, pull, build_direction, access or nominal_wall." };
        const res = await host.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, { kind: "other", label });
        if (!res.ok) return { ok: false, error: res.error };
        const t = host.doc().tabs[tab.id];
        return { ok: true, summary: label, made_by: madeByOf(t), profile: dfmProfileOf(t), gate: dfmGateMode(t) };
      },
    },
  ];
}

export const DFM_TOOL_NAMES = ["list_dfm_checks", "run_dfm", "apply_dfm_fix", "waive_dfm_issue", "unwaive_dfm_issue", "set_dfm_profile"] as const;
