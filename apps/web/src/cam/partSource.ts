/**
 * Where a setup's part comes from: a Component part rebuilt by the
 * server's exact kernel (server mode), or an OpenSCAD tab's mesh evaluated
 * in the browser (both modes). Exact sections for 2.5D operations come from
 * the server's cam-geometry endpoint; local mode slices the mesh in gc-cam.
 */
import type { CamSetup, PartGeometry } from "@graphicad/ai-core";
import { api } from "../api/http";
import type { Document } from "../doc/types";
import type { RegenBody, RegenProvider } from "../partstudio/regen";

export interface SourceGeometry {
  geometry: PartGeometry;
  /** Model-space body for drawing the part (faces pickable for the WCS). */
  body: { id: string; positions: Float32Array; indices: Uint32Array; normals?: Float32Array; faces?: RegenBody["faces"]; edges?: RegenBody["edges"]; name: string };
  /** Exact sections can be asked for (a Component on a server with a kernel). */
  exact: boolean;
}

export const LOCAL_PART_STUDIO = "Component parts need a Thrivima server (its geometry kernel). Pick an OpenSCAD tab, or open the document on a server.";

let scadClient: Promise<import("../kernel/client").KernelClient> | null = null;
const scadCache = new Map<string, Promise<{ positions: Float32Array; indices: Uint32Array }>>();

/** Mesh of an OpenSCAD tab's model (all parts merged), cached by source text and Customizer overrides. */
export function scadMesh(source: string, overrides: Record<string, unknown> = {}): Promise<{ positions: Float32Array; indices: Uint32Array }> {
  const key = JSON.stringify([source, overrides]);
  let p = scadCache.get(key);
  if (!p) {
    scadClient ??= import("../kernel/client").then((m) => new m.KernelClient());
    p = scadClient.then(async (c) => {
      await c.ready;
      const r = await c.evaluate(source, overrides);
      if (!r.ok) throw new Error(r.diagnostics.map((d) => d.message).join("; ") || "The OpenSCAD model has errors");
      const parts = r.parts.filter((x) => !x.is2d);
      const total = parts.reduce((n, x) => n + x.positions.length, 0);
      const positions = new Float32Array(total);
      const indices = new Uint32Array(parts.reduce((n, x) => n + x.indices.length, 0));
      let pv = 0;
      let pi = 0;
      for (const x of parts) {
        positions.set(x.positions, pv);
        for (let i = 0; i < x.indices.length; i++) indices[pi + i] = x.indices[i] + pv / 3;
        pv += x.positions.length;
        pi += x.indices.length;
      }
      return { positions, indices };
    }).catch((err) => {
      if (scadCache.get(key) === p) scadCache.delete(key);
      throw err;
    });
    scadCache.set(key, p);
    if (scadCache.size > 8) scadCache.delete(scadCache.keys().next().value!);
  }
  return p;
}

export async function sourceGeometry(
  doc: Document,
  setup: CamSetup,
  regen: RegenProvider | null,
  scadOverrides?: Record<string, unknown>,
): Promise<SourceGeometry> {
  const tab = doc.tabs[setup.source.tab];
  if (!tab) throw new Error("The setup's part source tab no longer exists. Choose another part in the setup.");
  if (tab.kind.type === "scad") {
    const m = await scadMesh(tab.kind.source, scadOverrides ?? {});
    return { geometry: m, body: { id: `scad:${tab.id}`, name: tab.name, ...m }, exact: false };
  }
  if (tab.kind.type !== "part_studio") throw new Error(`${tab.name} is not a Component or an OpenSCAD tab.`);
  if (!regen || regen.noKernel) throw new Error(LOCAL_PART_STUDIO);
  const r = await regen.regen(doc, tab.id, null, setup.source.configuration ?? null);
  if (r.offline) throw new Error(r.message ?? LOCAL_PART_STUDIO);
  const b = setup.source.part ? r.bodies.find((x) => x.id === setup.source.part || x.name === setup.source.part) : r.bodies.find((x) => x.kind === "solid");
  if (!b) throw new Error(`The part is no longer in ${tab.name}. Choose another part in the setup.`);
  return {
    geometry: {
      positions: b.positions,
      indices: b.indices,
      faces: b.faceInfo.map((f) => ({ ref: f.ref, type: f.type, normal: f.normal ?? null, origin: f.origin ?? null })),
      edges: (b.edges ?? []).map((e) => ({ ref: e.ref, points: e.points })),
    },
    body: { id: b.id, name: b.name ?? "Part", positions: b.positions, indices: b.indices, normals: b.normals, faces: b.faces, edges: b.edges },
    exact: true,
  };
}

/** Exact sections of a Component part at WCS heights (server). */
export async function exactSections(docId: string, branch: string, req: { tab: string; part: string; configuration?: string | null; wcs: { origin: number[]; x: number[]; z: number[] }; levels: number[] }): Promise<{ z: number; loops: number[][] }[]> {
  const r = await api<{ sections: { z: number; loops: number[][] }[] }>("POST", `/documents/${docId}/branches/${encodeURIComponent(branch)}/cam-geometry`, req);
  return r.sections;
}
