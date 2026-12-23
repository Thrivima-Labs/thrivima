/**
 * What Export lists on a phone, as data so its order is a test: the header menu's own items (ExportMenu.tsx), what works
 * first and in words that say what a file is for; then pictures; then what the workshop needs. What can't be made now
 * is kept apart with its reason, since a finger gets no tooltip.
 */
import type { MenuActionItem } from "../../ui";

export interface ExportRow {
  id: string;
  label: string;
  hint?: string;
  icon?: MenuActionItem["icon"];
  onSelect: () => void;
}
export interface PhoneExports {
  files: ExportRow[];
  pictures: ExportRow[];
  making: ExportRow[];
  /** Can't be made now; `hint` is why. */
  later: ExportRow[];
  /** Of `later`, those that only want an account: short names for "Sign in for more file types". */
  signIn: string[];
}

/** By command id: the name, what it is for, and a short name. Others keep the name their tab gave them. */
const NAMES: Record<string, [label: string, hint?: string, short?: string]> = {
  "export.stl": ["3D print file (STL)", "For a 3D printer or a printing shop", "STL"],
  "export.part.stl": ["3D print file (STL)", "For a 3D printer or a printing shop", "STL"],
  "export.part.stlFine": ["Finer 3D print file (STL)", "Rounder curves, a bigger file", "finer STL"],
  "export.part.3mf": ["3D print file (3MF)", "With the part's name in it", "3MF"],
  "export.parts.3mf": ["All parts in one file (3MF)", "For a 3D printer or a printing shop", "3MF"],
  "export.parts.stlZip": ["Each part on its own (STL, zip)", undefined, "STL"],
  "export.step": ["File for other CAD apps (STEP)", "The exact shape", "STEP"],
  "export.part.step": ["One part for other CAD apps (STEP)", "The exact shape", "STEP"],
  "export.dxf": ["Flat pattern (DXF)", "For a laser cutter", "DXF"],
  "import.download": ["The file you imported", undefined, "the file you imported"],
  "analysis.screenshot": ["Picture of this view"],
  "view.renderPng": ["Picture in high quality"],
  "view.renderPngTransparent": ["Picture without a background"],
  "dfm.exportPdf": ["Manufacturability report (PDF)"],
  "dfm.exportCsv": ["Manufacturability report (CSV)"],
};
const FILES = ["export.stl", "export.part.stl", "export.parts.3mf", "export.part.3mf", "export.parts.stlZip", "export.step", "export.part.step", "export.dxf", "export.part.stlFine", "import.download"];
const PICTURES = ["analysis.screenshot", "view.renderPng", "view.renderPngTransparent"];
/** The reasons that mean "no account": a guest signs in, and nobody has to know there is a server. */
const NEEDS_ACCOUNT = /\bserver\b/i;
const isMaking = (id: string) => id.startsWith("manufacture.") || id.startsWith("dfm.");

const place = (order: readonly string[], id: string) => (order.indexOf(id) + 1 || order.length + 1);

export function phoneExports(items: readonly MenuActionItem[]): PhoneExports {
  const can = new Set(items.filter((i) => !i.disabled).map((i) => i.id));
  // One STL is enough of one thing: the exact one of the whole design where there is a server, else the part's own. "Each
  // part" is for several parts with none chosen; with one part, or one chosen, it repeats what stands above it.
  const one = can.has("export.part.stl");
  const repeats = new Set<string>([
    ...(can.has("export.stl") && one ? ["export.part.stl"] : []),
    ...(one ? ["export.parts.stlZip", "export.parts.3mf"] : []),
    ...(one || can.has("export.parts.stlZip") ? ["export.stl", "export.part.stl", "export.part.3mf"].filter((id) => !can.has(id)) : []),
    ...(items.some((i) => i.id === "export.step") ? ["export.part.step"].filter((id) => !can.has(id)) : []),
  ]);
  const out: PhoneExports = { files: [], pictures: [], making: [], later: [], signIn: [] };
  for (const i of [...items].sort((a, b) => place(FILES, a.id ?? "") - place(FILES, b.id ?? ""))) {
    const id = i.id ?? i.label;
    if (repeats.has(id)) continue;
    const [label, hint, short] = NAMES[id] ?? [i.label];
    if (i.disabled) {
      out.later.push({ id, label, hint: i.disabledReason, icon: i.icon, onSelect: i.onSelect });
      const name = short ?? (isMaking(id) ? "files for the workshop" : null);
      if (NEEDS_ACCOUNT.test(i.disabledReason ?? "") && name && !out.signIn.includes(name)) out.signIn.push(name);
      continue;
    }
    const to = PICTURES.includes(id) ? out.pictures : isMaking(id) ? out.making : out.files;
    to.push({ id, label, hint, icon: i.icon, onSelect: i.onSelect });
  }
  out.pictures.sort((a, b) => place(PICTURES, a.id) - place(PICTURES, b.id));
  return out;
}

/** What is left to say once "Sign in for more file types" has said the rest. */
export const otherReasons = (later: readonly ExportRow[]): ExportRow[] => later.filter((r) => !NEEDS_ACCOUNT.test(r.hint ?? ""));
