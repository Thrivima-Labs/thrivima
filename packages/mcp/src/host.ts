/**
 * The ai-core EngineHost for one Component tab of a server document. Each
 * change is checked three ways before it is saved: it must apply to the
 * document (gc-wasm, as the server will), the rebuild of the document with
 * the change on top must not break any feature (a regenerate preview the
 * server never stores), and only then is it posted as an op. A change that
 * fails comes back with the kernel's message and nothing is saved.
 */
import { judge, MATERIALS, partStudio, type ApplyOutcome, type BodyView, type ChangeInfo, type Document, type EngineHost, type FeatureDef, type MeshQuality, type Op, type RegenView, type RelOptions, type Vec3 } from "@graphicad/ai-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { kernel } from "./kernel";
import { localPath } from "./localFiles";
import { mediaImageInfo, mediaRender } from "./mediaTools";
import { relationOptionsFor } from "./relationOptions";
import type { RegenResponse, Rest } from "./rest";

export function decodeF32(b64: string | undefined): Float32Array {
  if (!b64) return new Float32Array(0);
  const buf = Buffer.from(b64, "base64");
  const out = new Float32Array(buf.byteLength / 4);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

export function decodeU32(b64: string | undefined): Uint32Array {
  if (!b64) return new Uint32Array(0);
  const buf = Buffer.from(b64, "base64");
  const out = new Uint32Array(buf.byteLength / 4);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0; i < out.length; i++) out[i] = view.getUint32(i * 4, true);
  return out;
}

function bbox(p: Float32Array): { min: Vec3; max: Vec3 } | undefined {
  if (p.length < 3) return undefined;
  const min: Vec3 = [p[0], p[1], p[2]];
  const max: Vec3 = [p[0], p[1], p[2]];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) {
    if (p[i + k] < min[k]) min[k] = p[i + k];
    if (p[i + k] > max[k]) max[k] = p[i + k];
  }
  return { min, max };
}

/** The server's regenerate JSON as ai-core sees it; null when the server has no kernel. */
export function toRegenView(r: RegenResponse): RegenView | null {
  if (r.status === "not_configured") return null;
  const bodies: BodyView[] = (r.bodies ?? []).map((b) => {
    const positions = decodeF32(b.positions);
    return {
      id: b.id,
      name: b.name,
      kind: b.kind,
      faces: b.faces ?? [],
      edges: (b.edges ?? []).map((e) => ({ ref: e.ref, points: decodeF32(e.points), ...(e.free ? { free: true } : {}) })),
      bbox: b.bbox ?? bbox(positions),
      volume: b.mass?.volume,
      ...(b.sheet ? { sheet: b.sheet as BodyView["sheet"] } : {}), // R7-B
      area: b.mass?.area,
      com: b.mass?.com,
      // Kept for interference checks and smart fasteners (assembly tools).
      mesh: { positions, indices: decodeU32(b.indices), ...(b.normals ? { normals: decodeF32(b.normals) } : {}) },
      ...(b.mesh_stats ? { meshStats: b.mesh_stats } : {}),
    };
  });
  return { bodies, features: r.features ?? {}, planes: r.planes ?? {}, ...(r.holes?.length ? { holes: r.holes } : {}), ...(r.threads?.length ? { threads: r.threads } : {}) /* R8-A */, ...(r.thread_models?.length ? { thread_models: r.thread_models as RegenView["thread_models"] } : {}) /* R8-B */, ...(r.members && Object.keys(r.members).length ? { members: r.members as RegenView["members"] } : {}) };
}

/**
 * The configuration shown per document/branch/tab, across MCP calls (set_active_configuration). Kept per
 * connection (one Rest per MCP session), so on the hosted endpoint one user's choice never shows for another.
 */
const ACTIVE_BY_CLIENT = new WeakMap<Rest, Map<string, string>>();
const active = (rest: Rest): Map<string, string> => {
  let m = ACTIVE_BY_CLIENT.get(rest);
  if (!m) ACTIVE_BY_CLIENT.set(rest, (m = new Map()));
  return m;
};

export interface Target {
  document: string;
  branch: string;
  tab: string;
}

export class RemoteHost implements EngineHost {
  private working: Document;
  private last: RegenView | null;
  private kernelMissing: string | null;
  private n = 0;
  /** Changes saved through this host, in order. */
  readonly saved: { op: Op; change: ChangeInfo; seq: number }[] = [];

  private readonly rest: Rest;
  readonly target: Target;
  private readonly role: string | null;

  private constructor(rest: Rest, target: Target, doc: Document, regen: RegenResponse, role: string | null) {
    this.rest = rest;
    this.target = target;
    this.role = role;
    this.working = doc;
    this.last = toRegenView(regen);
    this.lastTimings = regen.timings ?? null;
    this.kernelMissing = regen.status === "not_configured" ? "This Thrivima server has no geometry kernel configured, so solids cannot be built." : null;
  }

  /** `meshQuality`: how finely the server meshes the bodies for display (default standard). */
  static async open(rest: Rest, document: string, branch: string | undefined, tab: string | undefined, meshQuality?: MeshQuality): Promise<RemoteHost> {
    const info = await rest.document(document);
    const b = branch ?? info.default_branch ?? "main";
    const head = await rest.head(document, b);
    const tabs = Object.values(head.doc.tabs);
    const ps = tab
      ? tabs.find((t) => t.id === tab || t.name.toLowerCase() === tab.toLowerCase())
      : tabs.filter((t) => t.kind.type === "part_studio").sort((a, c) => (a.order < c.order ? -1 : 1))[0];
    if (!ps) {
      throw new Error(tab
        ? `No tab ${JSON.stringify(tab)} in this document; tabs: ${tabs.map((t) => `${t.name} (${t.id}, ${t.kind.type})`).join(", ")}.`
        : "This document has no Component tab. Add one with apply_ops (create_tab) first.");
    }
    if (ps.kind.type !== "part_studio") throw new Error(`${ps.name} is a ${ps.kind.type} tab; these tools work on Components (use set_scad_source for OpenSCAD tabs).`);
    const regen = await rest.regenerate(document, b, ps.id, meshQuality ? { mesh_quality: meshQuality } : {});
    const host = new RemoteHost(rest, { document, branch: b, tab: ps.id }, head.doc, regen, info.role);
    const shown = active(rest).get(`${document}/${b}/${ps.id}`);
    if (shown && ps.kind.configurations?.[shown]) await host.setConfiguration(shown);
    return host;
  }

  doc = () => this.working;
  tabId = () => this.target.tab;
  catalog = (): readonly FeatureDef[] => kernel.catalog();
  regen = () => (this.config ? this.shown : this.last);
  /** The server's `timings` for what `regen()` returns: a headless run sees the wait for a worker too. */
  timings = () => (this.config ? this.shownTimings : this.lastTimings);
  private lastTimings: RegenResponse["timings"] | null;
  private shownTimings: RegenResponse["timings"] | null = null;
  // R7-C: configurations. Edits are verified in Default (`last`); with a
  // configuration shown, read tools see that configuration's rebuild.
  private config: string | null = null;
  private shown: RegenView | null = null;
  configuration = () => this.config;
  regenConfig = async (configuration: string | null, pending?: Op | null): Promise<RegenView | null> => {
    if (this.kernelMissing) return null;
    const { document, branch, tab } = this.target;
    return toRegenView(await this.rest.regenerate(document, branch, tab, { ...(configuration ? { configuration } : {}), ...(pending ? { preview: [pending] } : {}) }));
  };
  setConfiguration = async (configuration: string | null): Promise<void> => {
    this.config = configuration;
    const key = `${this.target.document}/${this.target.branch}/${this.target.tab}`;
    if (configuration) active(this.rest).set(key, configuration);
    else active(this.rest).delete(key);
    await this.refreshShown();
  };
  private refreshShown = async (): Promise<void> => {
    if (!this.config || this.kernelMissing) {
      this.shown = null;
      this.shownTimings = null;
      return;
    }
    const { document, branch, tab } = this.target;
    const r = await this.rest.regenerate(document, branch, tab, { configuration: this.config });
    this.shown = toRegenView(r);
    this.shownTimings = r.timings ?? null;
  };
  writeFile(path: string, bytes: Uint8Array): string {
    const p = localPath(path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, bytes);
    return p;
  }
  solve = kernel.solve;
  regions = kernel.regions;
  evaluate = kernel.evaluate;
  orderKeyBetween = kernel.orderKeyBetween;
  newId = () => `f${Date.now().toString(36)}${(++this.n).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  /** Linked documents' versions and who uses this one, for get_dependencies' document scope (relationOptions.ts). */
  relationOptions = (doc: Document): Promise<RelOptions> => relationOptionsFor(this.rest, doc);
  readOnlyReason = () => (this.role === "viewer" || this.role === "commenter" ? `You have ${this.role} access to this document, so it cannot be changed.` : null);
  kernelReason = () => this.kernelMissing;
  // R7-G: images uploaded to the document (canvas, decal; ai-core media.ts).
  imageInfo = (hash: string) => mediaImageInfo(this.rest, this.target.document, hash);
  renderImage = (hash: string, req: Parameters<NonNullable<EngineHost["renderImage"]>>[1]) => mediaRender(this.rest, this.target.document, hash, req);
  density = (bodyId: string): number | undefined => {
    const v = partStudio(this.working, this.target.tab)?.collections?.parts?.[bodyId] as { density?: number; material?: string } | undefined;
    // A material without its own density has the standard one, as the Parts list shows it.
    return typeof v?.density === "number" && v.density > 0 ? v.density : v?.material ? MATERIALS[v.material] : undefined;
  };
  /** The model up to a feature (the rollback bar), for checking a feature inserted or edited mid-tree. */
  regenUpTo = async (lastFeature: string): Promise<RegenView | null> => {
    if (this.kernelMissing) return null;
    const { document, branch, tab } = this.target;
    return toRegenView(await this.rest.regenerate(document, branch, tab, { rollback: lastFeature }));
  };

  /** R7-B: the server's flat-pattern file (same writer as the Export menu). */
  exportFlat = async (format: "dxf" | "svg", part?: string): Promise<{ text: string; filename?: string }> => {
    const { document, branch, tab } = this.target;
    const f = await this.rest.exportFile(document, branch, tab, format === "svg" ? "flat_svg" : "dxf", part);
    return { text: new TextDecoder().decode(f.bytes), filename: f.filename };
  };

  async apply(op: Op, change: ChangeInfo): Promise<ApplyOutcome> {
    let next: Document;
    try {
      next = kernel.docApply(this.working, op);
    } catch (e) {
      return { ok: false, error: `The change does not apply to the document: ${e instanceof Error ? e.message : String(e)}` };
    }
    const { document, branch, tab } = this.target;
    let after: RegenView | null = null;
    if (!this.kernelMissing) {
      const preview = await this.rest.regenerate(document, branch, tab, { preview: [op] });
      after = toRegenView(preview);
      if (after) {
        const verdict = judge(this.last?.features ?? {}, after.features, next, tab);
        if (verdict.failures.length) return { ok: false, error: "rebuild failed", failures: verdict.failures };
        const applied = await this.rest.postOp(document, branch, op, `Agent: ${change.label}`);
        this.saved.push({ op, change, seq: applied.seq });
        this.working = next;
        this.last = after;
        this.lastTimings = preview.timings ?? null;
        if (this.config && !partStudio(next, tab)?.configurations?.[this.config]) this.config = null;
        await this.refreshShown();
        return { ok: true, statuses: after.features, warnings: verdict.warnings, verified: true };
      }
    }
    const applied = await this.rest.postOp(document, branch, op, `Agent: ${change.label}`);
    this.saved.push({ op, change, seq: applied.seq });
    this.working = next;
    return { ok: true, statuses: {}, warnings: [], verified: false };
  }
}
