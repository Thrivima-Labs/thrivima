/**
 * Verification after a change: which features a change broke. A feature that
 * rebuilt before and fails now, or a new feature that fails, is a failure;
 * the host reverts the change and the model gets the kernel's message.
 * Warnings are kept and reported.
 */
import type { Document, FeatureStatus, PartStudio } from "./types";

export interface Failure {
  id: string;
  name: string;
  message: string;
}

export interface Verdict {
  failures: Failure[];
  warnings: Failure[];
}

export function partStudio(doc: Document, tab: string): PartStudio | null {
  const t = doc.tabs[tab];
  return t?.kind.type === "part_studio" ? t.kind : null;
}

export function judge(before: Record<string, FeatureStatus>, after: Record<string, FeatureStatus>, doc: Document, tab: string): Verdict {
  const ps = partStudio(doc, tab);
  const name = (id: string) => ps?.features[id]?.name ?? id;
  const failures: Failure[] = [];
  const warnings: Failure[] = [];
  for (const [id, st] of Object.entries(after)) {
    if (ps && !ps.features[id]) continue;
    if (ps?.features[id]?.suppressed) continue;
    const was = before[id]?.status;
    if (st.status === "error" && was !== "error") failures.push({ id, name: name(id), message: statusMessage(name(id), st) });
    else if (st.status === "warning" && was !== "warning") warnings.push({ id, name: name(id), message: st.message?.trim() || "rebuilds with a warning" });
  }
  return { failures, warnings };
}

/** The failures as one sentence each, for the model. */
export function failureText(failures: readonly Failure[]): string {
  return failures.map((f) => `${f.name} (${f.id}): ${f.message}`).join("; ");
}

/**
 * Bodies with the names users gave them (the Component's `parts`
 * collection, where the Parts list writes renames) instead of the kernel's
 * "Part N", so every tool names a part the way the user sees it.
 */
export function withPartNames<T extends { id: string; name?: string }>(bodies: readonly T[], p: PartStudio | null): T[] {
  const named = (p?.collections?.parts ?? {}) as Record<string, { name?: unknown } | null | undefined>;
  return bodies.map((b) => {
    const n = named[b.id]?.name;
    return typeof n === "string" && n.trim() ? { ...b, name: n.trim() } : b;
  });
}

/**
 * What an inserted part is called before copies are numbered. A part still named the kernel's "Part N" that is
 * the only solid in its Component takes the Component's name: one part per Component is the usual way to model,
 * and naming instances after the part made a 44-part jet engine read "Part 1", "Part 1 (2)" … "Part 1 (43)" in the
 * assembly tree, the interference report and the BOM (jet-engine run, 2026-12-06). A name the user gave the part wins.
 */
export function instanceBaseName(partName: string | undefined, componentName: string, solids: number): string {
  const n = partName?.trim();
  if (n && !/^Part \d+$/.test(n)) return n;
  // A Component still called "Component N" says no more than "Part N" does, so nothing changes for it.
  const c = componentName.trim();
  return solids === 1 && c && !/^Component \d+$/.test(c) ? c : n || "Part";
}

/** withPartNames, and the colour the user gave each part in the Parts list (it wins over the rebuild's). */
export function withPartLooks<T extends { id: string; name?: string; color?: readonly [number, number, number] }>(bodies: readonly T[], p: PartStudio | null): T[] {
  const props = (p?.collections?.parts ?? {}) as Record<string, { color?: unknown } | null | undefined>;
  return withPartNames(bodies, p).map((b) => {
    const c = props[b.id]?.color;
    return Array.isArray(c) && c.length >= 3 && c.slice(0, 3).every((v) => typeof v === "number") ? { ...b, color: [c[0], c[1], c[2]] as [number, number, number] } : b;
  });
}

/** What went wrong with a feature, never empty for an error (F42): the kernel's words, or a sentence that says where to look. */
export function statusMessage(name: string, st: FeatureStatus | undefined): string {
  const m = st?.message?.trim();
  if (m) return m;
  return st?.status === "error" ? `${name} fails to rebuild and the kernel gave no reason; check its references and sizes (get_feature).` : "";
}
