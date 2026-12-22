/**
 * check_strength: one call from "will this bracket hold 20 kg?" to a checked
 * answer. It fills in what the user did not say (what is held, where the load
 * goes, the material) from the geometry, the saved set-up and the part, says
 * each thing it assumed, runs, refines once when the mesh cannot carry the
 * answer, and saves the set-up as one undo step. Called again after a change
 * it answers the same question and reports before and after. Deterministic:
 * the choices are the server's (gc_features regen/fea_setup.rs), not a model's.
 */
import type { ToolDef, ToolResult } from "./engine";
import { ask, describeFeaItem, DIRECTION, FACES, FEA_COLLECTION, facesArg, feaInWords, FEA_MATERIALS, feaSetupOf, feaTargetOf, obj, TAB, TARGET_KEY, tabOf, trustView, withAnchors, type FeaEntry, type FeaHost } from "./fea";
import type { Op, Tab } from "./types";
import { DEFAULT_TARGET_SF, plain, trustOf } from "./verdict";

const G = 9.80665;

/** The library material a part's own material name means, if any. */
export function libraryMaterial(name: unknown): string | null {
  const s = String(name ?? "").toLowerCase();
  if (!s) return null;
  const rules: [RegExp, (typeof FEA_MATERIALS)[number]][] = [
    [/petg/, "petg"], [/\bpla\b/, "pla"], [/\babs\b/, "abs"], [/\basa\b/, "asa"], [/nylon|\bpa\d*\b/, "pa"], [/resin/, "resin"],
    [/6061|alumini?um/, "al6061"], [/1018|mild steel|^steel$/, "steel1018"],
  ];
  return rules.find(([r]) => r.test(s))?.[1] ?? null;
}

function partMaterial(tab: Tab, part: unknown): string | null {
  if (tab.kind.type !== "part_studio") return null;
  const parts = (tab.kind.collections?.parts ?? {}) as Record<string, { name?: string; material?: unknown }>;
  const rows = Object.entries(parts);
  const mine = part ? rows.filter(([id, p]) => id === part || p?.name === part) : rows;
  const names = new Set(mine.map(([, p]) => libraryMaterial(typeof p?.material === "object" ? (p.material as { name?: string } | null)?.name : p?.material)).filter(Boolean));
  return names.size === 1 ? ([...names][0] as string) : null;
}

export interface StrengthNumbers { safety_factor: number; cautious_safety_factor: number; deflection_mm: number; max_stress_mpa: number }
/** The last answer per document and tab, for before and after. */
const LAST = new Map<string, { question: string; numbers: StrengthNumbers }>();
const KEEP = 50;

function numbersOf(out: Record<string, unknown>): StrengthNumbers {
  const o = (k: string) => (out[k] ?? {}) as Record<string, unknown>;
  const sf = Number(o("min_safety_factor").value);
  return { safety_factor: sf, cautious_safety_factor: trustOf(out)?.cautious_safety_factor ?? sf, deflection_mm: Number(o("max_deflection").mm), max_stress_mpa: Number(o("max_von_mises").mpa) };
}

/** What was asked: the holds and loads, without face names (an edit may rename them) or the material (a change worth comparing). */
function questionOf(setup: Record<string, FeaEntry>): string {
  return stable(Object.keys(setup).filter((k) => setup[k].kind !== "study").sort().map((k) => {
    const { anchors: _a, faces: _f, ...rest } = setup[k];
    return [k, rest];
  }));
}

/** Compared without key order: the document hands keys back sorted. */
function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1))) : x)) ?? "";
}

/** Put faces an edit renamed back; what could not be matched is returned by name. */
export async function repairSetup(host: FeaHost, tab: Tab, setup: Record<string, FeaEntry>): Promise<{ setup: Record<string, FeaEntry>; repaired: string[]; lost: string[]; error?: string }> {
  if (!Object.values(setup).some((e) => Array.isArray(e.faces))) return { setup, repaired: [], lost: [] };
  const r = await ask(host, { tab: tab.id, action: "repair", setup });
  if (r.error) return { setup, repaired: [], lost: [], error: r.error };
  const out = { ...setup };
  const repaired: string[] = [], lost: string[] = [];
  for (const m of (r.out!.missing ?? []) as { id: string; name: string; face: string; suggestion?: string; why?: string }[]) {
    if (!m.suggestion) {
      lost.push(m.name);
      continue;
    }
    const e = out[m.id];
    const faces = [...new Set((e.faces as string[]).map((f) => (f === m.face ? m.suggestion! : f)))];
    out[m.id] = { ...e, faces };
    repaired.push(`${m.name}: its face was renamed by an edit; now on ${m.suggestion} (${m.why}).`);
  }
  return { setup: out, repaired, lost };
}

/** Save several entries as one undo step, each with what its faces look like (so a later edit can find them again). */
async function saveEntries(host: FeaHost, tab: Tab, setup: Record<string, FeaEntry>, ids: string[], label: string): Promise<ToolResult> {
  const reason = host.readOnlyReason?.();
  if (reason) return { ok: false, error: reason };
  const check = await ask(host, { tab: tab.id, action: "check", setup });
  if (check.error) return { ok: false, error: check.error };
  const items = (check.out!.items ?? []) as Record<string, unknown>[];
  const ops: Op[] = ids.map((id) => ({ op: "set_entry", tab: tab.id, collection: FEA_COLLECTION, id, value: withAnchors(setup[id], items.find((i) => i.id === id)) }));
  const r = await host.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, { kind: "other", label });
  return r.ok ? { ok: true, summary: label } : { ok: false, error: r.error };
}

/** The panel's "Suggest a set-up": fills in only what is missing (material, support, load), and says why it chose each. */
export async function suggestSetup(host: FeaHost, tab: Tab, forceN: number): Promise<ToolResult> {
  const setup: Record<string, FeaEntry> = { ...feaSetupOf(tab) };
  const has = (k: string) => Object.values(setup).some((e) => e.kind === k);
  const ids: string[] = [], why: string[] = [];
  if (setup.study?.material == null) {
    const own = partMaterial(tab, setup.study?.part);
    setup.study = { ...(setup.study ?? { kind: "study" }), material: own ?? "petg" } as FeaEntry;
    ids.push("study");
    why.push(own ? `Material ${own}, from the part.` : "Material PETG, printed solid: change it if it is something else.");
  }
  if (!has("fixture") || !has("load")) {
    const p = await ask(host, { tab: tab.id, action: "propose", setup, ...(setup.study.part ? { part: setup.study.part } : {}) });
    if (p.error) return { ok: false, error: p.error };
    const f = p.out!.fixture as Row, l = p.out!.load as Row;
    if (!has("fixture")) {
      const id = host.newId("fx");
      setup[id] = { kind: "fixture", name: "Held", faces: f.faces };
      ids.push(id);
      why.push(`Held at ${f.what}: ${f.why}.`);
    }
    if (!has("load")) {
      const id = host.newId("ld");
      setup[id] = { kind: "load", type: "force", name: `${plain(forceN)} N`, faces: l.faces, force_n: forceN, direction: "-z" };
      ids.push(id);
      why.push(`${plain(forceN)} N straight down on ${l.what}: ${l.why}.`);
    }
  }
  if (!ids.length) return { ok: true, assumptions: [] };
  const r = await saveEntries(host, tab, setup, ids, "Suggested an analysis set-up");
  return r.ok ? { ...r, assumptions: why } : r;
}

/** The panel's "Find them again": put renamed faces back, or name what must be picked by hand. */
export async function reattachSetup(host: FeaHost, tab: Tab): Promise<ToolResult> {
  const saved = feaSetupOf(tab);
  const r = await repairSetup(host, tab, saved);
  if (r.error) return { ok: false, error: r.error };
  if (r.lost.length) return { ok: false, error: `No face now looks like the one ${r.lost.join(", ")} was on: open it, select the new face and choose Move it to the selected faces.` };
  const ids = Object.keys(saved).filter((id) => stable(saved[id]) !== stable(r.setup[id]));
  if (!ids.length) return { ok: true, assumptions: [] };
  const s = await saveEntries(host, tab, r.setup, ids, "Re-attached the analysis set-up");
  return s.ok ? { ...s, assumptions: r.repaired } : s;
}

interface Row { faces: string[]; what: string; why: string }

export function strengthTool(host: FeaHost): ToolDef {
  return {
    name: "check_strength",
    description:
      "Will it hold? One call from a plain request to a checked answer. Give the load (load_kg or load_n); what is held, where the load goes and the material are taken from the saved set-up, else proposed from the geometry (bolt holes, resting face, farthest face), and every assumption is listed: tell the user those. " +
      "Runs, checks the mesh, refines once if needed, saves the set-up as one undo step. After changing the part call it again with {} for before and after. " +
      'Example: {"load_kg": 20}.',
    parameters: obj({
      tab: TAB,
      part: { type: "string", minLength: 1, description: "Part id or name, when there are several" },
      load_kg: { type: "number", exclusiveMinimum: 0, maximum: 1e6, description: "Mass it must carry, kg" },
      load_n: { type: "number", exclusiveMinimum: 0, maximum: 1e8, description: "Or the force, N" },
      direction: DIRECTION,
      load_faces: FACES,
      fixed_faces: FACES,
      material: { type: "string", minLength: 1, description: `One of ${FEA_MATERIALS.join(", ")}` },
      target_safety_factor: { type: "number", exclusiveMinimum: 0, maximum: 20, description: "Default the saved one, or 2" },
    }),
    example: { load_kg: 20 },
    mutates: true,
    async run(a): Promise<ToolResult> {
      const { tab, error } = tabOf(host, a.tab);
      if (!tab) return { ok: false, error: error! };
      const saved = feaSetupOf(tab);
      const assumed: string[] = [];
      const fixed = await repairSetup(host, tab, saved);
      if (fixed.error) return { ok: false, error: fixed.error };
      const setup: Record<string, FeaEntry> = { ...fixed.setup };
      assumed.push(...fixed.repaired);
      const lost = (kind: string) => fixed.lost.length > 0 && Object.values(setup).some((e) => e.kind === kind && fixed.lost.includes(String(e.name ?? "")));

      // Material
      const study: FeaEntry = { ...(setup.study ?? { kind: "study" }) } as FeaEntry;
      if (a.material != null) study.material = a.material;
      if (a.part != null) study.part = a.part;
      if (study.material == null) {
        const own = partMaterial(tab, study.part);
        study.material = own ?? "petg";
        assumed.push(own ? `Material ${own}, from the part.` : "Material PETG, printed solid: nobody said. Pass material to change it.");
      }
      setup.study = study;

      // Load size
      const force = a.load_n != null ? Number(a.load_n) : a.load_kg != null ? Number(a.load_kg) * G : null;
      const hasFixture = Object.values(setup).some((e) => e.kind === "fixture");
      const loads = Object.entries(setup).filter(([, e]) => e.kind === "load");
      if (force == null && !loads.length) return { ok: false, error: "How much must it carry? Give load_kg or load_n; ask the user if they have not said." };
      if (force == null && lost("load")) return { ok: false, error: `The faces of ${fixed.lost.join(", ")} are gone and none now looks like them: pass load_faces with the load again.` };

      // What is held and where it is pushed: named, else saved, else proposed.
      const fixedFaces = facesArg(a.fixed_faces), loadFaces = facesArg(a.load_faces);
      const oldForce = loads.find(([, e]) => (e.type ?? "force") === "force");
      const needFixture = !fixedFaces.length && (!hasFixture || lost("fixture"));
      const needLoad = force != null && !loadFaces.length && (!oldForce || lost("load"));
      let direction: unknown = a.direction ?? (force != null ? oldForce?.[1].direction : undefined);
      let other: Record<string, unknown> = {};
      if (needFixture || needLoad) {
        const p = await ask(host, { tab: tab.id, action: "propose", setup, ...(a.direction != null ? { direction: a.direction } : {}), ...(study.part ? { part: study.part } : {}) });
        if (p.error) return { ok: false, error: p.error };
        const f = p.out!.fixture as Row, l = p.out!.load as Row;
        if (needFixture) {
          for (const [id, e] of Object.entries(setup)) if (e.kind === "fixture") delete setup[id];
          setup[host.newId("fx")] = { kind: "fixture", name: "Held", faces: f.faces };
          assumed.push(`Held rigidly at ${f.what}: ${f.why}.`);
          other = { ...other, fixed_faces: ((p.out!.other_fixtures ?? []) as Row[]).map((x) => ({ what: x.what, faces: x.faces })) };
        }
        if (needLoad) {
          loadFaces.push(...l.faces);
          assumed.push(`The load is spread over ${l.what}, the reachable face farthest from the support.`);
          other = { ...other, load_faces: ((p.out!.other_loads ?? []) as Row[]).map((x) => ({ what: x.what, faces: x.faces })) };
        }
      }
      if (fixedFaces.length) {
        for (const [id, e] of Object.entries(setup)) if (e.kind === "fixture") delete setup[id];
        setup[host.newId("fx")] = { kind: "fixture", name: "Held", faces: fixedFaces };
      }
      if (force != null) {
        if (direction == null) {
          direction = "-z";
          assumed.push("The load pulls straight down (-Z).");
        }
        const others = loads.filter(([id]) => id !== oldForce?.[0]);
        const id = oldForce?.[0] ?? host.newId("ld");
        const name = a.load_kg != null ? `${plain(Number(a.load_kg))} kg` : `${plain(force)} N`;
        setup[id] = { kind: "load", type: "force", name, faces: loadFaces.length ? loadFaces : oldForce![1].faces, force_n: Math.round(force * 1000) / 1000, direction };
        if (others.length) assumed.push(`Also acting, from the saved set-up: ${others.map(([, e]) => describeFeaItem(e)).join("; ")}.`);
      } else if (loadFaces.length || a.direction != null) {
        if (!oldForce) return { ok: false, error: "There is no saved force to move: give load_kg or load_n too." };
        setup[oldForce[0]] = { ...oldForce[1], ...(loadFaces.length ? { faces: loadFaces } : {}), ...(a.direction != null ? { direction: a.direction } : {}) };
      }

      const target = a.target_safety_factor != null ? Number(a.target_safety_factor) : feaTargetOf(tab);
      const check = await ask(host, { tab: tab.id, action: "check", setup });
      if (check.error) return { ok: false, error: check.error, ...(assumed.length ? { assumptions: assumed } : {}) };
      const items = (check.out!.items ?? []) as Record<string, unknown>[];
      for (const id of Object.keys(setup)) setup[id] = withAnchors(setup[id], items.find((i) => i.id === id));

      // Saved before the solve, as one undo step: the panel then shows what was run, and a refused run can be fixed there.
      const keep: Record<string, FeaEntry> = { ...setup, study: { ...setup.study } };
      if (a.target_safety_factor != null || target !== DEFAULT_TARGET_SF) keep.study[TARGET_KEY] = target;
      const before = { ...saved } as Record<string, FeaEntry>;
      if (saved.study && feaTargetOf(tab) !== DEFAULT_TARGET_SF) before.study = { ...saved.study, [TARGET_KEY]: feaTargetOf(tab) };
      const save = async (was: Record<string, FeaEntry>, is: Record<string, FeaEntry>, label: string): Promise<Record<string, unknown>> => {
        const ids = [...new Set([...Object.keys(was), ...Object.keys(is)])].filter((id) => stable(was[id]) !== stable(is[id]));
        if (!ids.length) return { saved: true };
        const ops: Op[] = ids.map((id) => ({ op: "set_entry", tab: tab.id, collection: FEA_COLLECTION, id, value: is[id] ?? null }));
        const s = await host.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, { kind: "other", label });
        return s.ok ? { saved: true, summary: label } : { saved: false, not_saved: s.error };
      };
      const savedNote = await save(before, keep, "Set up the strength check");

      let r = await ask(host, { tab: tab.id, action: "run", setup });
      if (r.error) return { ok: false, error: r.error, ...(assumed.length ? { assumptions: assumed } : {}), ...savedNote };
      const finer = trustOf(r.out!)?.level === "poor" ? trustOf(r.out!)!.refine_to_mm : null;
      if (finer) {
        const again = await ask(host, { tab: tab.id, action: "run", setup, element_size: finer });
        if (!again.error) {
          r = again;
          await save(keep, { ...keep, study: { ...keep.study, element_size: finer } }, `Refined the analysis mesh to ${plain(finer)} mm`);
        }
      }
      const out = r.out!;

      const now = numbersOf(out);
      const key = `${host.doc().id}:${tab.id}`;
      const question = questionOf(setup);
      const last = LAST.get(key);
      LAST.delete(key);
      LAST.set(key, { question, numbers: now });
      if (LAST.size > KEEP) LAST.delete(LAST.keys().next().value!);
      const pct = (x: number, y: number) => `${x >= y ? "+" : ""}${Math.round(((x - y) / Math.max(Math.abs(y), 1e-12)) * 100)} %`;
      const words = feaInWords(out, target);
      const sf = (out.min_safety_factor ?? {}) as Record<string, unknown>;
      const mode = String(sf.governed_by ?? "");
      const next =
        words.verdict === "Not proven" ? "Do not give this as a pass: say what trust.fixes says."
          : words.verdict === "Not safe" ? `${mode.startsWith("layer") ? "Try print_orientation_study first (the layers give way), then t" : "T"}hicken or fillet at weakest_at_mm (find_faces near it, edit_feature or add_fillet), then check_strength {} for before and after.`
          : now.cautious_safety_factor >= 2 * target ? "There is margin: create_shape_study (or a thinner section) can make it lighter; check_strength {} re-checks."
          : "It meets the target; no change is needed.";
      return {
        ok: true,
        ...words,
        ...now,
        weakest_at_mm: sf.at_mm,
        governed_by: sf.governed_by,
        trust: trustView(out),
        assumptions: assumed,
        ...(Object.keys(other).length ? { other_choices: other } : {}),
        set_up: Object.values(setup).map(describeFeaItem),
        part: out.part,
        ...(last && last.question === question && JSON.stringify(last.numbers) !== JSON.stringify(now)
          ? { before: last.numbers, change: { safety_factor: pct(now.safety_factor, last.numbers.safety_factor), deflection: pct(now.deflection_mm, last.numbers.deflection_mm) } }
          : {}),
        element_size_mm: out.element_size_mm,
        ...savedNote,
        next,
      };
    },
  };
}
