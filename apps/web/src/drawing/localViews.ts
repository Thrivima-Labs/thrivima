/**
 * Drawings without a server (R6). There is no exact kernel in the browser
 * (OCCT is server-only, ADR 0002), so local mode draws OpenSCAD tabs from
 * their meshes: the tab's code is evaluated in a geometry worker (with the
 * Customizer values the tab shows), the meshes go to the drawing WASM, and
 * crates/gc-drawing/src/meshhlr.rs computes approximate hidden-line views
 * with the same shape as the server's drawing-views response. Local Part
 * Components have no geometry, so they say they need a server.
 */
import type { Part } from "@graphicad/geometry";
import type { DocSession } from "../doc/session";
import { KernelClient } from "../kernel/client";
import type { RegenResult } from "../partstudio/regen";
import { readTabState } from "../tabs/scad/tabState";
import { loadDrawingKernel, meshApi } from "./kernel";
import type { Drawing, SourceRef, ViewsProvider } from "./model";

export const PART_STUDIO_NEEDS_SERVER = "Component views need a Thrivima server. In local mode, drawings show OpenSCAD tabs.";

let client: KernelClient | null = null;
const kernel = () => (client ??= new KernelClient());
// One evaluation at a time: the client keeps only the newest pending request.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(f: () => Promise<T>): Promise<T> {
  const p = queue.then(f, f);
  queue = p.catch(() => undefined);
  return p;
}
const cache = new Map<string, { key: string; parts: Part[] }>();

/** The 3D objects of an OpenSCAD tab, evaluated once per code and Customizer values. */
export function scadParts(session: DocSession, tabId: string): Promise<Part[]> {
  const tab = session.doc().tabs[tabId];
  if (!tab) return Promise.reject(new Error("That tab no longer exists."));
  if (tab.kind.type !== "scad") return Promise.reject(new Error(PART_STUDIO_NEEDS_SERVER));
  const source = tab.kind.source;
  const overrides = readTabState(session, tabId).overrides;
  const key = JSON.stringify([source, overrides]);
  const hit = cache.get(tabId);
  if (hit?.key === key) return Promise.resolve(hit.parts);
  return serial(async () => {
    const again = cache.get(tabId);
    if (again?.key === key) return again.parts;
    const r = await kernel().evaluate(source, overrides);
    if (!r.ok) {
      const err = r.diagnostics.find((d) => d.severity === "error");
      throw new Error(err ? `${tab.name}, line ${err.line}: ${err.message}` : `${tab.name} has errors. Open it to see them.`);
    }
    const parts = r.parts.filter((p) => !p.is2d && p.indices.length > 0);
    if (!parts.length) throw new Error(`${tab.name} has no 3D object to draw.`);
    cache.set(tabId, { key, parts });
    return parts;
  });
}

const partName = (tabName: string, i: number, n: number) => (n === 1 ? tabName : `${tabName} · object ${i + 1}`);

/** What a drawing lists as a tab's parts in local mode: an OpenSCAD tab's objects; a Component has none. */
export function localRegenFor(session: DocSession): (tab: string) => Promise<RegenResult> {
  return async (tabId) => {
    const tab = session.doc().tabs[tabId];
    if (tab?.kind.type !== "scad") return { bodies: [], features: {}, planes: {}, offline: true, message: PART_STUDIO_NEEDS_SERVER };
    const parts = await scadParts(session, tabId);
    return {
      bodies: parts.map((p, i) => ({ id: String(i), name: partName(tab.name, i, parts.length), kind: "solid" as const, positions: p.positions, indices: p.indices, faceInfo: [] })),
      features: {},
      planes: {},
    };
  };
}

/** The sheet's view geometry from meshes, shaped like the server's drawing-views response. */
export function localDrawingViews(session: DocSession): ViewsProvider {
  return async (drawing: Drawing, sheetId: string | null, sources: SourceRef[]) => {
    const m = meshApi(await loadDrawingKernel());
    const sheet = sheetId ? drawing.sheets.find((s) => s.id === sheetId) : undefined;
    const tabs = new Set([...sources.map((s) => s.tab), ...(sheet?.views ?? []).flatMap((v) => (v.kind.type === "base" ? [v.kind.source.tab] : []))]);
    const meshes: [string, Part[]][] = [];
    for (const t of tabs) meshes.push([t, await scadParts(session, t)]);
    m.clear();
    for (const [t, parts] of meshes) parts.forEach((p, i) => m.set(t, String(i), p.positions, p.indices));
    return m.views(drawing, sheetId, sources);
  };
}
