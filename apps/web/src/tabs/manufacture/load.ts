/**
 * The document as the manufacturing tools read it (ai-core manufacture/): the
 * Components as the server rebuilds them, with meshes and sheet-metal flat
 * patterns, and the assemblies with their mates solved. Needs a server: the
 * exact kernel makes the flat patterns and the frame members.
 */
import { assemblyData, solverInput, type AssemblySolve, type BodyView, type RegenView } from "@graphicad/ai-core";
import type { ManufactureDoc } from "@graphicad/ai-core/src/manufacture";
import type { DocSession } from "../../doc/session";
import { orderedTabs, type Document } from "../../doc/types";
import { local } from "../../kernel/local";
import type { RegenResult } from "../../partstudio/regen";
import { serverRegen } from "../../partstudio/serverRegen";

/** A rebuild as the manufacturing tools read it. */
export function toRegenView(r: Pick<RegenResult, "bodies" | "features" | "members">): RegenView {
  const bodies: BodyView[] = r.bodies.map((b) => ({
    id: b.id,
    name: b.name,
    kind: b.kind,
    faces: (b.faceInfo ?? []).map((f) => ({ ref: f.ref, type: f.type, area: f.area, origin: f.origin, normal: f.normal, axis: f.axis, radius: f.radius })),
    edges: [],
    volume: b.mass?.volume,
    area: b.mass?.area,
    com: b.mass?.com,
    ...(b.sheet ? { sheet: b.sheet } : {}),
    mesh: { positions: b.positions, indices: b.indices },
  }));
  return { bodies, features: r.features as RegenView["features"], ...(r.members ? { members: r.members as unknown as RegenView["members"] } : {}) };
}

export interface LoadOptions {
  docId: string;
  branch: string;
  /** Solve the assemblies' mates for instance poses (instruction pictures). */
  poses?: boolean;
  signal?: AbortSignal;
}

export async function loadManufactureDoc(session: DocSession, o: LoadOptions): Promise<ManufactureDoc> {
  const doc = session.doc() as Document;
  const provider = serverRegen(o.docId, o.branch);
  const tabs = orderedTabs(doc);
  const studios: ManufactureDoc["studios"] = [];
  for (const t of tabs) {
    if (t.kind.type !== "part_studio") continue;
    const { type: _type, ...ps } = t.kind;
    void _type;
    const r = await provider.regen(doc, t.id, null, null, { signal: o.signal });
    studios.push({ id: t.id, name: t.name, ps: ps as ManufactureDoc["studios"][number]["ps"], regen: r.offline ? null : toRegenView(r) });
  }
  const assemblies: ManufactureDoc["assemblies"] = [];
  for (const t of tabs) {
    if (t.kind.type !== "assembly") continue;
    const data = assemblyData(t.kind.collections);
    let poses: Record<string, number[]> | undefined;
    if (o.poses && Object.keys(data.instances).length) {
      try {
        poses = local.assemblySolve<AssemblySolve>(solverInput(data)).transforms;
      } catch {
        poses = undefined;
      }
    }
    assemblies.push({ id: t.id, name: t.name, data, ...(poses ? { poses } : {}) });
  }
  return { name: doc.name || "Document", studios, assemblies };
}
