/**
 * The links a robot export sees (R5F-28): rigid groups, everything fastened
 * to them, and the hardware on them, folded into one link each. An SO-101
 * with 6 servos, 50 screws and their fastened mates exports as its 7 links
 * and 6 joints, not 51 and 50.
 *
 * Pure, and the seam for R6-B's robot builder: `robotOf({ …, links:
 * linksForExport(…) })` (robot.ts) uses these in place of the bare groups.
 * Also the hardware test the DOF and "links can move" counts use, and a
 * part's density for the URDF masses (a library part's datasheet mass, so
 * a servo is not a guessed density).
 */
import { bomPartKey } from "@graphicad/ai-core/src/bomRows";
import { FASTENER_FAMILIES, libraryInfo, libraryMeta } from "@graphicad/ai-core/src/library/meta";
import type { Document } from "../../doc/types";
import { partMaterial } from "../bomData";
import { isHardware } from "../hardware";
import { isLinked } from "./crossDoc";
import type { RigidGroup } from "./instanceTree";
import type { Instance } from "./model";

export interface ExportLink { id: string; name: string; instances: string[] }

interface LinkInput {
  instances: readonly Pick<Instance, "id" | "name" | "suppressed" | "fixed">[];
  groups: readonly RigidGroup[];
  mates: readonly { id: string; kind: string; a: string; b: string; suppressed: boolean }[];
  connectors: Record<string, { instance: string }>;
  /** Hardware (screws, nuts, washers, spacers, inserts): it rides on a link and never makes one. */
  hardware: (instanceId: string) => boolean;
}

/**
 * Links from rigid groups, merged where a fastened mate joins two of them
 * (or a part to one), with the hardware fastened or grouped to them. A part
 * in no group that nothing is fastened to is left out, as the robot builder
 * makes it a link of its own when a joint touches it.
 */
export function linksForExport(a: LinkInput): ExportLink[] {
  const live = new Map(a.instances.filter((i) => !i.suppressed).map((i) => [i.id, i]));
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    // Path halving keeps long screw chains cheap.
    while (parent.get(x) !== r) {
      const n = parent.get(x)!;
      parent.set(x, r);
      x = n;
    }
    return r;
  };
  const touch = (x: string) => {
    if (!parent.has(x)) parent.set(x, x);
  };
  const union = (x: string, y: string) => {
    touch(x);
    touch(y);
    const rx = find(x), ry = find(y);
    if (rx !== ry) parent.set(rx, ry);
  };
  const groups = a.groups.filter((g) => !g.suppressed);
  for (const g of groups) {
    const members = g.instances.filter((id) => live.has(id));
    members.forEach(touch);
    for (const m of members.slice(1)) union(members[0], m);
  }
  for (const m of a.mates) {
    if (m.suppressed || m.kind !== "fastened") continue;
    const ia = a.connectors[m.a]?.instance, ib = a.connectors[m.b]?.instance;
    if (ia && ib && live.has(ia) && live.has(ib)) union(ia, ib);
  }
  const comps = new Map<string, string[]>();
  for (const id of parent.keys()) comps.set(find(id), [...(comps.get(find(id)) ?? []), id]);
  const links: ExportLink[] = [];
  const used = new Set<string>();
  // Named after the biggest group in it (the link the user made), else its first real part.
  for (const members of comps.values()) {
    const parts = members.filter((id) => !a.hardware(id));
    if (!parts.length) continue;
    const g = groups.filter((x) => x.instances.some((id) => members.includes(id))).sort((p, q) => q.instances.length - p.instances.length)[0];
    let id = g?.id ?? `fixed:${parts[0]}`;
    if (used.has(id)) id = `${id}:${parts[0]}`;
    used.add(id);
    const order = a.instances.map((i) => i.id);
    links.push({ id, name: g?.name ?? live.get(parts[0])!.name, instances: [...members].sort((p, q) => order.indexOf(p) - order.indexOf(q)) });
  }
  return links.sort((p, q) => p.name.localeCompare(q.name, undefined, { numeric: true }));
}

/** Whether an instance is hardware: a library fastener, spacer or insert, or a part flagged or named as one (F30). */
export function isHardwareInstance(doc: Document, inst: Pick<Instance, "name" | "source">, props?: Record<string, unknown>): boolean {
  if (!isLinked(inst.source)) {
    const fam = libraryMeta(doc as never, inst.source.tab)?.family;
    if (fam) return FASTENER_FAMILIES.has(fam);
  }
  return isHardware(props, inst.name);
}

/**
 * A part's material and density for the URDF: its material's (or its own)
 * density, else a library part's datasheet mass spread over its volume (a
 * servo), else unknown (the export then assumes PLA and says so).
 */
export function exportDensity(doc: Document, inst: Pick<Instance, "source">, props: Record<string, unknown> | undefined, volumeMm3: number | null | undefined): { material: string; density: number | null } {
  const linked = isLinked(inst.source);
  const key = linked ? bomPartKey(inst.source as never) : `${inst.source.tab}:${inst.source.part}`;
  const m = partMaterial(doc, key, props);
  if (m.density != null) return { material: m.material, density: m.density };
  const kg = Number(props?.mass) > 0 ? Number(props?.mass) : !linked ? libraryInfo(doc as never, inst.source.tab, inst.source.configuration)?.mass : undefined;
  if (kg && volumeMm3 && volumeMm3 > 0) return { material: m.material || "bought part", density: (kg * 1e6) / volumeMm3 };
  return { material: m.material, density: null };
}
