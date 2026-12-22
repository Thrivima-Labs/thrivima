/**
 * Plain words for a strength result: one verdict against the safety factor
 * the user asked for, what it means, what to change, and a gloss for each
 * term. The Analysis panel, the generative and shape-study dialogs and the
 * agents' FEA replies all read their sentences from here, so the panel and
 * the assistant never describe the same number two ways. Every sentence
 * quotes the number it is about; nothing here replaces a number with an
 * adjective.
 */

/** What "safe" means when nobody said: a printed part should carry twice its load. */
export const DEFAULT_TARGET_SF = 2;
/** Between the target and this many times it, the margin is thin. */
export const MARGINAL_RATIO = 1.5;
/** The print checks a candidate is held to (gc-gen PrintRules::default). */
export const PRINT_LIMITS = { min_member_mm: 0.8, overhang_area_pct: 5 } as const;
/** A voxel mesh whose volume is within this of the part's is a fair stand-in for it. */
export const MESH_ERROR_OK_PCT = 0.5;

export type Verdict = "safe" | "marginal" | "not_safe" | "unproven";
export const VERDICT_LABEL: Record<Verdict, string> = { safe: "Safe", marginal: "Marginal", not_safe: "Not safe", unproven: "Not proven" };

/** How far a run can be believed (gc-fea trust.rs), as the server sends it. */
export interface FeaTrust {
  level: "good" | "check" | "poor";
  summary: string;
  reasons: { code: string; level: string; text: string; fix: string }[];
  /** An element size that would settle it, when a finer mesh can. */
  refine_to_mm?: number | null;
  /** The safety factor to decide on: lower than the computed one while a finer mesh still lowers it. */
  cautious_safety_factor: number;
  elements_through?: number;
}

/** The run's trust block, or null for a run from before there was one. */
export function trustOf(out: Record<string, unknown>): FeaTrust | null {
  const t = out.trust as FeaTrust | undefined;
  return t && typeof t === "object" && Array.isArray(t.reasons) ? t : null;
}

/** One-line glosses, shown next to a term the first time it appears. */
export const GLOSSARY = {
  safety_factor: "how many times this load the part could carry before it fails; under 1 it fails",
  target: "the safety factor you want at least: 2 means it should carry twice the load",
  von_mises: "the stress that would break the filament itself",
  layer_tension: "the bond between printed layers failing in tension",
  layer_shear: "one layer sliding on the next",
  layer_band: "the layer that fails first",
  deflection: "how far the part moves under the load",
  mesh_error: `how far the analysis mesh's volume is from the part's; under ${MESH_ERROR_OK_PCT} % is fine`,
  element_size: "the edge length of the small pieces the part is cut into for the solve",
  tetrahedra: "the small four-sided pieces the part is cut into",
  residual: "how closely the solver's answer balances the loads; smaller is closer",
  equilibrium: "the supports push back with the load put on: the check that nothing went missing",
  cage: "a lattice of handles around the part; moving a handle bends the solid near it",
} as const;

/** How the weakest spot gives way, by the server's `governed_by`. */
export const FAILURE_MODE: Record<string, { term: string; gloss: string; letsGo: string }> = {
  layer_tension: { term: "layers pulled apart", gloss: GLOSSARY.layer_tension, letsGo: "the layers pull apart" },
  layer_shear: { term: "layer shear", gloss: GLOSSARY.layer_shear, letsGo: "the layers slide on each other" },
  filament: { term: "the material itself (von Mises)", gloss: GLOSSARY.von_mises, letsGo: "the plastic itself yields" },
};

/** A number as people read it: `sig` significant figures, thousands separated, never scientific notation. */
export function plain(v: number, sig = 3): string {
  if (!Number.isFinite(v)) return "—";
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a >= 10 ** sig) return Math.round(v).toLocaleString("en-US");
  const d = Math.min(20, Math.max(0, sig - 1 - Math.floor(Math.log10(a))));
  let s = v.toFixed(d);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
}

/** A ratio with its multiplication sign: 2.3×, 14×. */
export function times(r: number): string {
  // check-ui-allow glyph-icon: the multiplication sign of a ratio (2.3×), not an icon
  return `${!Number.isFinite(r) ? "—" : r >= 10 ? Math.round(r) : r.toFixed(1)}×`;
}

export function verdictOf(sf: number, target = DEFAULT_TARGET_SF): Exclude<Verdict, "unproven"> {
  if (!(sf >= target)) return "not_safe";
  return sf < MARGINAL_RATIO * target ? "marginal" : "safe";
}

/** The first words of a verdict line: "Safe by 2.3×", "Marginal: 1.2× your target", "Not safe: …". */
export function verdictPhrase(sf: number, target = DEFAULT_TARGET_SF): string {
  const v = verdictOf(sf, target);
  if (v === "safe") return `Safe by ${times(sf / target)}`;
  if (v === "marginal") return `Marginal: only ${times(sf / target)} your target of ${plain(target)}`;
  if (sf < 1) return `Not safe: it fails at this load (safety factor ${plain(sf)})`;
  return `Not safe: safety factor ${plain(sf)} is under your target of ${plain(target)}`;
}

export interface FeaFacts {
  sf: number;
  target: number;
  governedBy?: string;
  /** Print height of the critical layer, mm (0 = the bed). */
  heightMm?: number;
  deflectionMm?: number;
  /** Size of the total load applied, N (from the equilibrium check). */
  appliedN?: number;
  /** Decides the verdict: the cautious number, and "not proven" when the mesh cannot carry the claim. */
  trust?: FeaTrust | null;
  /** Where, in words with its preposition ("near the Upright's front face"); the panel knows, the agents may not. */
  place?: string | null;
}

export interface FeaWords {
  verdict: Verdict;
  label: string;
  ratio: number;
  /** "Safe by 2.3× · weakest at 7.8 mm up the print · bends 0.57 mm" */
  headline: string;
  /** "Would carry about 234 N before the layers pull apart (4.67 × the 50 N on it now)." */
  consequence: string;
  /** "On the Upright's front face, 7.8 mm up from the bed: the layer that fails first." */
  where: string;
  /** The whole verdict as one sentence, for aria-label and the agents. */
  sentence: string;
}

export function feaWords(f: FeaFacts): FeaWords {
  const t = f.trust;
  const cautious = t && t.cautious_safety_factor > 0 ? Math.min(f.sf, t.cautious_safety_factor) : f.sf;
  const read = verdictOf(cautious, f.target);
  // A weak mesh flatters a part, so "not safe" stands; only a pass needs proving.
  const verdict: Verdict = t?.level === "poor" && read !== "not_safe" ? "unproven" : read;
  const mode = f.governedBy ? FAILURE_MODE[f.governedBy] : undefined;
  // The computed number clears the line only until the mesh is refined.
  const slips = verdictOf(f.sf, f.target) !== read;
  const parts = [
    verdict === "unproven" ? `Not proven: the mesh is too coarse to trust safety factor ${plain(f.sf)}`
      : slips ? `${VERDICT_LABEL[read]}: about ${plain(cautious)} once the mesh error is allowed for (computed ${plain(f.sf)}), against your target of ${plain(f.target)}`
      : verdictPhrase(f.sf, f.target),
  ];
  if (f.heightMm != null && Number.isFinite(f.heightMm)) parts.push(`weakest at ${plain(f.heightMm, 2)} mm up the print`);
  if (f.deflectionMm != null && Number.isFinite(f.deflectionMm)) parts.push(`bends ${plain(f.deflectionMm, 2)} mm`);
  const letsGo = mode?.letsGo ?? "it fails";
  let consequence: string;
  if (f.appliedN && f.appliedN > 0 && Number.isFinite(f.sf)) {
    const fail = f.sf * f.appliedN;
    consequence = f.sf >= 1
      ? `Would carry about ${plain(fail)} N before ${letsGo} (${plain(f.sf)} × the ${plain(f.appliedN)} N on it now; a linear estimate).`
      : `Would give way at about ${plain(fail)} N, less than the ${plain(f.appliedN)} N on it now: ${letsGo} first.`;
  } else {
    consequence = f.sf >= 1 ? `Would carry about ${plain(f.sf)} times this load before ${letsGo}.` : `Gives way under this load: ${letsGo} first.`;
  }
  const up = f.heightMm != null && Number.isFinite(f.heightMm) ? `${plain(f.heightMm, 2)} mm up from the bed` : "";
  const where = [f.place ?? "", up].filter(Boolean).join(", ");
  const whereSentence = where ? `${where.charAt(0).toUpperCase()}${where.slice(1)}: ${GLOSSARY.layer_band}.` : "";
  const sentence = `${VERDICT_LABEL[verdict]}. Safety factor ${plain(f.sf)} against a target of ${plain(f.target)}: ${parts.join(", ")}. ${consequence}`;
  return { verdict, label: VERDICT_LABEL[verdict], ratio: f.sf / f.target, headline: parts.join(" · "), consequence, where: whereSentence, sentence };
}

/** "rotate 90° about Y (part +X up)" → "Rotating 90° about Y (part +X up)"; "as modelled" → "Printing it as modelled". */
export function orientationAction(label: string): string {
  return /^rotate\b/i.test(label) ? label.replace(/^rotate/i, "Rotating") : `Printing it ${label}`;
}

export interface FeaAdviceInput {
  sf: number;
  target: number;
  governedBy?: string;
  /** The orientation study, when it has run: the best row and the current one. */
  orientation?: { label: string; sf: number; current: number } | null;
  /** The orientation study is running now. */
  checking?: boolean;
  trust?: FeaTrust | null;
}
export type FeaAdviceAction = "orient" | "study" | "material" | "refine" | null;

/** One sentence of what to change, quoting the study's own number, and the button that does it. */
export function feaAdvice(a: FeaAdviceInput): { text: string; action: FeaAdviceAction; button?: string } {
  const t = a.trust;
  if (t?.level === "poor") {
    const fix = t.reasons[0]?.fix ?? "Use a smaller element size.";
    return t.refine_to_mm
      ? { text: `First make the number trustworthy: run it on ${plain(t.refine_to_mm)} mm elements.`, action: "refine", button: "Refine the mesh and re-run" }
      : { text: `First make the number trustworthy: ${fix.charAt(0).toLowerCase()}${fix.slice(1)}`, action: null };
  }
  const sf = t && t.cautious_safety_factor > 0 ? Math.min(a.sf, t.cautious_safety_factor) : a.sf;
  const v = verdictOf(sf, a.target);
  const o = a.orientation;
  if (o && o.sf > o.current * 1.05) {
    const enough = o.sf >= a.target && v !== "safe" ? `: enough for your target of ${plain(a.target)}` : "";
    return { text: `${orientationAction(o.label)} raises the safety factor to ${plain(o.sf)}, from ${plain(o.current)}${enough}.`, action: "orient", button: "Print it that way and re-run" };
  }
  const layers = a.governedBy === "layer_tension" || a.governedBy === "layer_shear";
  if (v !== "safe" && layers && a.checking) return { text: "The layers are what give way here; checking whether printing it another way helps.", action: null };
  if (v !== "safe") {
    const need = a.target / Math.max(sf, 1e-9);
    const why = o ? `No other print direction does better than ${plain(o.sf)}. ` : "";
    return {
      text: `${why}The weak spot needs about ${times(need)} its strength for your target: thicken the section there, or choose a stronger material.`,
      action: "material",
      button: "Choose another material",
    };
  }
  if (sf / a.target >= 2) {
    return { text: `It carries ${times(sf / a.target)} your target: a shape study can take material out and keep the safety factor at ${plain(a.target)} or more.`, action: "study", button: "Lighten it with a shape study" };
  }
  return { text: `Nothing needs to change for your target of ${plain(a.target)}.`, action: null };
}

/** How a generative candidate prints, in words (the server's orientation name stays in the detail). */
export function orientationWords(name: string): string {
  if (/^\+Z/i.test(name)) return "prints as shown, sitting on the bed";
  if (/^-Z/i.test(name)) return "prints upside down";
  if (/X up/i.test(name)) return "prints on its side";
  if (/Y up/i.test(name)) return "prints on its back";
  return `prints ${name}`;
}

/** A plain family name for a generative algorithm (the method itself goes in Why?). */
export function familyOf(algorithmKey: string | undefined, algorithm: string): string {
  const k = (algorithmKey ?? "").toLowerCase();
  if (k === "ga" || /ribs/i.test(algorithm)) return "Ribbed";
  if (k === "lattice" || /lattice/i.test(algorithm)) return "Lattice-filled";
  if (k === "bimodal" || /bimodal/i.test(algorithm)) return "Organic, crisp edges";
  if (k === "simp" || /topology/i.test(algorithm)) return "Organic";
  return "Reshaped";
}

export interface Pickable { id: string; rank: number; mass_g: number; safety_factor: number; target_safety_factor: number; safe: boolean; rejected: boolean; flags?: string[] }

/** The lightest candidate that clears the target and was not rejected (the ranking may put another first: it also weighs print checks). */
export function lightestSafe<T extends Pickable>(cs: readonly T[]): T | undefined {
  return cs.filter((c) => c.safe && !c.rejected).reduce<T | undefined>((m, c) => (!m || c.mass_g < m.mass_g ? c : m), undefined);
}

/** Which candidate to pick and why, in one or two sentences. */
export function recommend(cs: readonly Pickable[]): { pick: string | null; text: string } {
  const live = cs.filter((c) => !c.rejected);
  if (!live.length) return { pick: null, text: "No candidate can be used: every one was rejected." };
  const target = plain(live[0].target_safety_factor);
  const best = live[0];
  if (!live.some((c) => c.safe)) {
    return { pick: null, text: `None of these reaches your target safety factor of ${target}; #${best.rank} comes closest at ${plain(best.safety_factor)}. Do not treat any as safe.` };
  }
  const first = live.find((c) => c.safe)!;
  const light = lightestSafe(live)!;
  const all = live.every((c) => c.safe);
  const lead = all ? `Every candidate clears your target safety factor of ${target}` : `#${first.rank} is the first that clears your target safety factor of ${target}`;
  if (light.id === first.id) {
    return {
      pick: first.id,
      text: all
        ? `${lead}, so they are ranked by weight: #${first.rank} is the lightest (${plain(first.mass_g)} g). Pick #${first.rank}.`
        : `#${first.rank} is the lightest that clears your target safety factor of ${target} (${plain(first.mass_g)} g at ${plain(first.safety_factor)}); those under it come after. Pick #${first.rank}.`,
    };
  }
  const why = light.flags?.length ? `it is flagged: ${light.flags[0]}` : "it ranks lower on the print checks";
  return { pick: first.id, text: `${lead}. #${first.rank} ranks first at ${plain(first.mass_g)} g; #${light.rank} is lighter (${plain(light.mass_g)} g) but ${why}. Pick #${first.rank}, or #${light.rank} if that is acceptable.` };
}

/** "Like #1, 2.3 g heavier" for a candidate that is a near-copy of a better-ranked one of the same family; null otherwise. */
export function nearCopyOf<T extends Pickable & { family: string }>(c: T, earlier: readonly T[]): string | null {
  const twin = earlier.find((e) => e.family === c.family && Math.abs(e.safety_factor - c.safety_factor) <= 0.01 * Math.max(e.safety_factor, c.safety_factor) && Math.abs(e.mass_g - c.mass_g) <= 0.1 * e.mass_g);
  if (!twin) return null;
  const d = c.mass_g - twin.mass_g;
  return `Like #${twin.rank}, ${plain(Math.abs(d), 2)} g ${d >= 0 ? "heavier" : "lighter"}, same safety factor`;
}
