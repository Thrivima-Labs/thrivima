/**
 * "Conveyor belt" and "Chain on rail" from the parts picked, in the order
 * picked: one node per part (a library pulley, idler, sprocket or extrusion
 * is known by its family; any other part by its size across its own Z axis),
 * each turning on the revolute its part has. The path plane is square to the
 * driving joint's axis. No React, so it is tested in Node.
 */
import { pathSite, type PathSite } from "@graphicad/ai-core/src/library/pathSite";
import { CHAIN_PITCH, resolvePath, rimOf, type PathDrive, type PathDriveKind, type PathNode, type PathNodeKind } from "@graphicad/ai-core/src/pathDrive";
import type { Document } from "../../doc/types";
import { rotateM, type Box, type Connector, type Instance, type Mate } from "./model";

export interface PathPick {
  instance: Instance;
  /** The part's box in its own frame, for parts the library does not know. */
  box: Box | null;
  /** Its faces: a round face about its own Z axis gives the rim exactly. */
  faces?: readonly { type?: string; radius?: number | null; axis?: { origin: readonly number[]; dir: readonly number[] } | null }[];
}

/** The revolute (or cylindrical) mate a part turns on. */
export function turnsOn(mates: readonly Mate[], connectors: Record<string, Connector>, instance: string): Mate | undefined {
  return mates.find((m) => !m.suppressed && (m.kind === "revolute" || m.kind === "cylindrical") && (connectors[m.a]?.instance === instance || connectors[m.b]?.instance === instance));
}

/** A new drive through `picks`, or why it cannot be made. */
export function planPathDrive(
  kind: PathDriveKind,
  picks: readonly PathPick[],
  ctx: { doc: Document | null; mates: readonly Mate[]; connectors: Record<string, Connector>; instances: readonly Instance[]; id: string; name: string },
): { drive: PathDrive } | { error: string } {
  if (picks.length < 2 && !(picks.length === 1 && picks[0].box && ctx.doc && pathSite(ctx.doc as never, picks[0].instance)?.kind === "rail")) {
    return { error: kind === "chain" ? "Select the sprockets, idlers and rails in order first (ctrl-click), two or more" : "Select the pulleys in order first (ctrl-click), two or more" };
  }
  const nodes: PathNode[] = [];
  let tensioner: string | null = null;
  for (const [k, p] of picks.entries()) {
    const site: PathSite | null = ctx.doc ? pathSite(ctx.doc as never, p.instance) : null;
    const mate = turnsOn(ctx.mates, ctx.connectors, p.instance.id);
    let nk: PathNodeKind = site?.kind ?? (mate ? (kind === "chain" ? "sprocket" : "pulley") : "idler");
    // A chain's first free-turning idler takes up the slack, like a derailleur's jockey wheel.
    if (kind === "chain" && !tensioner && !mate && (nk === "idler" || nk === "pulley")) {
      nk = "tensioner";
      tensioner = `n${k + 1}`;
    }
    const b = p.box;
    if (!site && !b) return { error: `${p.instance.name} has no geometry yet: wait for it to load` };
    const rim = nk === "rail" ? null : rimOf(p.faces, b);
    const radius = site?.radius ?? rim?.radius ?? (b ? Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 2 : 0);
    const center = site?.center ?? rim?.center ?? (b ? [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2]] : [0, 0, 0]);
    const end = site?.end ?? (nk === "rail" && b ? [center[0], center[1], b.max[2]] : undefined);
    nodes.push({
      id: `n${k + 1}`, kind: nk, instance: p.instance.id, center: center as PathNode["center"], radius,
      ...(mate && nk !== "rail" ? { mate: mate.id } : {}),
      ...(site?.teeth && (kind === "chain" || nk === "sprocket") ? { teeth: site.teeth } : {}),
      ...(end ? { end: end as PathNode["end"] } : {}),
    });
  }
  const di = nodes.findIndex((n) => n.mate);
  const m = di >= 0 ? ctx.mates.find((x) => x.id === nodes[di].mate) : undefined;
  const ca = m ? ctx.connectors[m.a] : undefined;
  const ia = ca ? ctx.instances.find((i) => i.id === ca.instance) ?? picks.find((p) => p.instance.id === ca.instance)?.instance : undefined;
  const normal = ca && ia ? rotateM(ia.transform, ca.z_axis) : undefined;
  const gt2 = nodes.every((n) => n.kind === "rail" || (n.teeth && n.kind !== "sprocket"));
  const drive: PathDrive = {
    id: ctx.id, name: ctx.name, kind, closed: true, nodes,
    pitch: CHAIN_PITCH,
    width: kind === "chain" ? 5 : gt2 ? 6 : 30,
    thickness: kind === "chain" ? 0 : gt2 ? 1.4 : 2,
    phase: 0, attached: [],
    ...(tensioner ? { tensioner } : {}),
    ...(normal ? { normal } : {}),
  };
  try {
    resolvePath(drive, (id) => picks.find((p) => p.instance.id === id)?.instance.transform, (i) => picks[i]?.instance.name ?? nodes[i].id);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { drive };
}
