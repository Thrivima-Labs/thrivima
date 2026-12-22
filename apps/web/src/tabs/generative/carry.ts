/**
 * The analysis set-up of a Component, turned into a study's: the same held
 * faces, loads (as force vectors, which is what studies take), material and
 * target, so a part that failed its check goes into a study without being
 * described twice. What cannot be carried is said, never dropped quietly.
 */
import { plain } from "@graphicad/ai-core/src/verdict";

export interface CarryFace { ref: string; type: string; area?: number; normal?: number[] }
/** `fea` of GET …/parametric/discover. */
export interface FeaSetupInfo { has_setup: boolean; material?: string | null; fixtures: string[]; loads?: Record<string, unknown>[]; target_sf?: number | null }
export interface Carried {
  fixtures: string[];
  loads: { faces: string[]; force_n: [number, number, number] }[];
  /** One line per load carried, and one per load left out. */
  words: string[];
  left: string[];
  material: string | null;
  target: number | null;
}

type V = [number, number, number];
const AXES: Record<string, V> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const MATERIAL: Record<string, string> = { pla: "PLA", petg: "PETG", abs: "ABS", asa: "ASA", pa: "PA", resin: "resin", al6061: "al6061", steel1018: "steel1018" };

function unit(v: readonly number[] | undefined): V | null {
  const m = v ? Math.hypot(v[0], v[1], v[2]) : 0;
  return v && m > 1e-9 ? [v[0] / m, v[1] / m, v[2] / m] : null;
}

function directionOf(d: unknown, faces: Map<string, CarryFace>): V | null {
  if (Array.isArray(d)) return unit(d.map(Number));
  if (typeof d !== "string") return null;
  const m = /^([+-]?)([xyz])$/i.exec(d.trim());
  if (m) return AXES[m[2].toLowerCase()].map((c) => (m[1] === "-" ? -c : c) + 0) as V;
  const f = faces.get(d.trim());
  return f?.type === "plane" ? unit(f.normal) : null;
}

/** Straight into the faces, weighted by area; null when one is curved (its push has no single direction here). */
function into(refs: string[], faces: Map<string, CarryFace>): { dir: V; area: number } | null {
  const s = [0, 0, 0];
  for (const r of refs) {
    const f = faces.get(r), n = f?.type === "plane" ? unit(f.normal) : null;
    if (!n || !f?.area) return null;
    for (let k = 0; k < 3; k++) s[k] -= n[k] * f.area;
  }
  const dir = unit(s);
  return dir && { dir, area: Math.hypot(s[0], s[1], s[2]) };
}

export function carrySetup(fea: FeaSetupInfo | undefined, all: readonly CarryFace[]): Carried | null {
  if (!fea?.has_setup) return null;
  const faces = new Map(all.map((f) => [f.ref, f]));
  const out: Carried = { fixtures: [], loads: [], words: [], left: [], material: MATERIAL[String(fea.material ?? "").toLowerCase()] ?? null, target: fea.target_sf ?? null };
  out.fixtures = fea.fixtures.filter((r) => faces.has(r));
  if (out.fixtures.length < fea.fixtures.length) out.left.push(`${fea.fixtures.length - out.fixtures.length} held face(s) the last edit renamed`);
  for (const l of fea.loads ?? []) {
    const name = String(l.name ?? "a load"), refs = (Array.isArray(l.faces) ? l.faces : []).map(String);
    if (l.type === "gravity" || l.type === "acceleration") {
      out.left.push(`${name} (studies take forces only)`);
      continue;
    }
    if (!refs.length || refs.some((r) => !faces.has(r))) {
      out.left.push(`${name} (its face was renamed by an edit)`);
      continue;
    }
    const push = into(refs, faces);
    const dir = l.type === "pressure" ? push?.dir : l.direction != null ? directionOf(l.direction, faces) : push?.dir;
    const size = l.type === "pressure" ? Number(l.mpa) * (push?.area ?? 0) : Number(l.force_n);
    if (!dir || !(Math.abs(size) > 0)) {
      out.left.push(`${name} (pushes into a curved face: give it a direction)`);
      continue;
    }
    out.loads.push({ faces: refs, force_n: dir.map((c) => c * size) as V });
    const newtons = `${plain(Math.abs(size))} N`;
    out.words.push(`${name === newtons ? "" : `${name}: `}${newtons} along (${dir.map((c) => plain(c * Math.sign(size), 2)).join(", ")})`);
  }
  return out.fixtures.length && out.loads.length ? out : null;
}
