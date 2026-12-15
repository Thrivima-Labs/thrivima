/**
 * The standard parts library as an assembly insert source: "Standard
 * parts…" in Insert, and "Insert a screw in this hole…" on a hole's
 * right-click menu. Loaded with the assembly tab; the browser itself loads
 * on first use.
 */
import { FileSymlink, Library, Wrench } from "lucide-react";
import { pulleySite, type PulleySite } from "@graphicad/ai-core/src/library/beltSite";
import { classifyBore } from "@graphicad/ai-core/src/library/fasteners";
import type { Document } from "../doc/types";
import { RelationBelt } from "../tabs/icons";
import { registerInsertSource, type AssemblyInsertContext, type InsertHit } from "../tabs/assembly/insertSources";
import { isLinked } from "../tabs/assembly/crossDoc";
import { BELT_LOCAL_REASON, libraryAssembly, libraryHost, LINKED_LOCAL_REASON, requestLibrary, requestLinked, setLibraryAssembly } from "./bus";

/** The hole under a right-click: a concave cylinder of a metric screw size. */
export function holeAt(ctx: AssemblyInsertContext, hit: InsertHit): { size: string } | null {
  const g = ctx.geometry(hit.instance);
  const ref = hit.ref.slice(hit.ref.indexOf("/") + 1);
  const face = g?.body.faceInfo.find((f) => f.ref === ref);
  if (!face || face.type !== "cylinder" || !face.radius || !face.axis) return null;
  // On a hole the surface normal at the pick points at the axis.
  const g0 = g!.body;
  const n = g0.normals, idx = g0.indices;
  if (n && idx && face.count) {
    const v = idx[face.start];
    const p = [g0.positions[3 * v], g0.positions[3 * v + 1], g0.positions[3 * v + 2]];
    const o = face.axis.origin, d = face.axis.dir;
    const t = (p[0] - o[0]) * d[0] + (p[1] - o[1]) * d[1] + (p[2] - o[2]) * d[2];
    const radial = [p[0] - o[0] - d[0] * t, p[1] - o[1] - d[1] * t, p[2] - o[2] - d[2] * t];
    if (radial[0] * n[3 * v] + radial[1] * n[3 * v + 1] + radial[2] * n[3 * v + 2] >= 0) return null;
  }
  const c = classifyBore(2 * face.radius);
  const own = g!.holes.find((h) => Math.abs(((h.spec?.diameter ?? 0) / 2) - face.radius!) < 0.02);
  const size = own?.size || c.size;
  return size && (own || c.role !== "other") ? { size } : null;
}

registerInsertSource({
  id: "library",
  label: "Standard parts…",
  description: "Motors, servos, bearings, screws, pulleys, belts, gears, shafts and extrusions, made to size",
  icon: Library,
  keywords: ["library", "standard", "hardware", "content", "toolbox", "mcmaster", "screw", "bearing", "motor", "nema", "pulley"],
  reason: (ctx) => ctx.readOnlyReason,
  open: (ctx) => void requestLibrary({ target: { kind: "assembly", tabId: ctx.tabId, ctx } }),
  menuItems(ctx, hit) {
    const hole = holeAt(ctx, hit);
    if (!hole || ctx.readOnlyReason) return [];
    return [{
      label: `Insert ${hole.size} screw in this hole…`, icon: Wrench,
      onSelect: () => void requestLibrary({ target: { kind: "assembly", tabId: ctx.tabId, ctx }, fastener: { instance: hit.instance, ref: hit.ref } }),
    }];
  },
  attach(ctx) {
    setLibraryAssembly(ctx);
    return () => {
      if (libraryAssembly() === ctx) setLibraryAssembly(null);
    };
  },
});

/**
 * The two pulleys a belt goes round: the selection when it is exactly two GT2 library pulleys or idlers, else why not.
 */
export function selectedPulleys(doc: Document | null, ctx: AssemblyInsertContext): { pulleys: [PulleySite, PulleySite] } | { reason: string } {
  const sel = ctx.selection();
  const insts = ctx.instances().filter((i) => sel.includes(i.id));
  const sites = doc ? insts.map((i) => (!isLinked(i.source) ? pulleySite(doc as never, i) : null)) : [];
  const pulleys = sites.filter((x): x is PulleySite => !!x);
  if (pulleys.length === 2 && insts.length === 2) return { pulleys: [pulleys[0], pulleys[1]] };
  if (!sel.length) return { reason: "Select two GT2 pulleys first (ctrl-click the second)" };
  if (insts.length !== 2) return { reason: `Select exactly two GT2 pulleys (${insts.length} parts are selected)` };
  return { reason: "Both selected parts must be GT2 pulleys or idlers from the standard parts library" };
}

const beltReason = (ctx: AssemblyInsertContext): string | null => {
  const host = libraryHost();
  if (ctx.readOnlyReason) return ctx.readOnlyReason;
  if (!host?.server) return BELT_LOCAL_REASON;
  const r = selectedPulleys(host.doc(), ctx);
  return "reason" in r ? r.reason : null;
};

// SolidWorks' Belt/Chain feature: pick the pulleys and the belt follows where they are.
registerInsertSource({
  id: "belt",
  label: "Belt between pulleys…",
  description: "A closed GT2 belt round the two selected pulleys, exactly as they sit, with its teeth if you like; their joints turn together",
  icon: RelationBelt,
  keywords: ["belt", "gt2", "timing belt", "pulley", "chain", "loop", "drive"],
  reason: beltReason,
  open(ctx) {
    const r = selectedPulleys(libraryHost()?.doc() ?? null, ctx);
    if ("pulleys" in r) void requestLibrary({ target: { kind: "assembly", tabId: ctx.tabId, ctx }, belt: { pulleys: [r.pulleys[0].instance, r.pulleys[1].instance] } });
  },
  menuItems(ctx, hit) {
    if (beltReason(ctx) || !ctx.selection().includes(hit.instance)) return [];
    const r = selectedPulleys(libraryHost()?.doc() ?? null, ctx);
    if (!("pulleys" in r)) return [];
    return [{
      label: "Add a belt round these pulleys…", icon: RelationBelt,
      onSelect: () => void requestLibrary({ target: { kind: "assembly", tabId: ctx.tabId, ctx }, belt: { pulleys: [r.pulleys[0].instance, r.pulleys[1].instance] } }),
    }];
  },
});

// Insert from another document: a shared library document's parts, pinned to a version.
registerInsertSource({
  id: "linked",
  label: "Insert from another document…",
  description: "A part from another document, such as a shared library of standard parts, pinned to one of its versions or following its changes",
  icon: FileSymlink,
  keywords: ["linked", "other document", "library document", "shared", "reference", "version", "external", "derived"],
  reason: (ctx) => ctx.readOnlyReason ?? (libraryHost()?.server ? null : LINKED_LOCAL_REASON),
  open: (ctx) => void requestLinked(ctx),
  menuItems(ctx, hit) {
    const inst = ctx.instances().find((i) => i.id === hit.instance);
    if (!inst || !isLinked(inst.source)) return [];
    return [{ label: `Version of “${inst.source.document_name || "its document"}”…`, icon: FileSymlink, onSelect: () => void requestLinked(ctx) }];
  },
});
