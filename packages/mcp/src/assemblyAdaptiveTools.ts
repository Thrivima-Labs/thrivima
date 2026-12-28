/**
 * MCP tools for associative in-context adaptive assembly references:
 *  - `project_assembly_reference`: computes exact 4×4 relative transform
 *    `M_rel = inv(T_target) * T_source`, projects points/circles/lines from
 *    `source_instance` onto `target_instance`'s sketch plane, creates or updates
 *    a pinned sketch in the target Component, and stores an associative link in
 *    `collections["adaptive_refs"]`.
 *  - `update_adaptive_references`: re-evaluates all stored adaptive links in an
 *    assembly after instances move/re-solve and updates target sketches in place.
 */
import {
  IDENT,
  applyM,
  assemblyData,
  dot,
  mulM,
  norm,
  orderedFeatures,
  rotateM,
  sub,
  type AssemblyData,
  type Document,
  type Feature,
  type Frame,
  type Instance,
  type JsonSchema,
  type M16,
  type Op,
  type PartStudio,
  type SConstraint,
  type SEntity,
  type SPoint,
  type Sketch,
  type Tab,
  type ToolDef,
  type Vec3,
} from "@graphicad/ai-core";
import { ADAPTIVE_REFS_COLLECTION } from "@graphicad/ai-core/src/configurator";

export interface AdaptiveLoadedDocument {
  doc: Document;
  branch: string;
  role?: string | null;
}

export interface AdaptiveAssemblyHost {
  loadDocument(documentId: string, branch?: string): Promise<AdaptiveLoadedDocument>;
  applyOp(
    documentId: string,
    branch: string,
    op: Op,
    label: string,
  ): Promise<{ ok: true; seq?: number } | { ok: false; error: string }>;
  newId(prefix: string): string;
  orderKeyBetween(a: string | null, b: string | null): string;
  /** Optional assembly solver hook so updates can use solved world transforms when available. */
  solveTransforms?(asm: AssemblyData): Promise<Record<string, M16> | null>;
}

export type AdaptiveSourceItem =
  | { id: string; type: "point"; position: Vec3 }
  | { id: string; type: "circle"; center: Vec3; radius: number; normal?: Vec3 }
  | { id: string; type: "line"; start: Vec3; end: Vec3 };

export interface Projected2DItem {
  id: string;
  type: "point" | "circle" | "line";
  /** Point or circle center in target sketch 2D coordinates (mm). */
  at?: [number, number];
  /** Line start/end in target sketch 2D coordinates (mm). */
  start?: [number, number];
  end?: [number, number];
  radius?: number;
  /** Signed distance of the transformed 3D point from the target sketch plane (mm). */
  plane_offset_mm: number;
  /** Warning if e.g. a projected circle's normal is not parallel to the target plane normal. */
  warning?: string;
}

export interface AdaptiveReferenceLink {
  id: string;
  name: string;
  assembly_tab: string;
  source_instance: string;
  target_instance: string;
  target_tab: string;
  target_sketch_feature: string;
  plane: string;
  frame?: Frame;
  construction: boolean;
  items: AdaptiveSourceItem[];
  last_relative_matrix: M16;
  last_projected: Projected2DItem[];
}

// ------------------------------------------------------------------ exact 4×4 matrix & projection math

const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * Exact 4×4 row-major matrix inversion via Gauss-Jordan elimination with partial pivoting.
 * Works identically to `invRigid` for rigid transforms and also supports general affine matrices.
 */
export function invertMatrix4(m: M16): M16 {
  if (m.length !== 16) throw new Error(`Expected 16-element 4x4 matrix, got ${m.length}`);
  const a: number[][] = [
    [m[0], m[1], m[2], m[3], 1, 0, 0, 0],
    [m[4], m[5], m[6], m[7], 0, 1, 0, 0],
    [m[8], m[9], m[10], m[11], 0, 0, 1, 0],
    [m[12], m[13], m[14], m[15], 0, 0, 0, 1],
  ];

  for (let col = 0; col < 4; col++) {
    let pivot = col;
    let best = Math.abs(a[col][col]);
    for (let row = col + 1; row < 4; row++) {
      const mag = Math.abs(a[row][col]);
      if (mag > best) {
        best = mag;
        pivot = row;
      }
    }
    if (best < 1e-12) {
      throw new Error("Singular 4x4 instance transform matrix cannot be inverted.");
    }
    if (pivot !== col) {
      const tmp = a[col];
      a[col] = a[pivot];
      a[pivot] = tmp;
    }
    const diag = a[col][col];
    for (let j = 0; j < 8; j++) a[col][j] /= diag;
    for (let row = 0; row < 4; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let j = 0; j < 8; j++) a[row][j] -= factor * a[col][j];
    }
  }

  const out: number[] = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 4; col < 8; col++) {
      out.push(a[row][col]);
    }
  }
  return out;
}

/** Computes `M_rel = inv(T_target) * T_source` in row-major 4×4 layout. */
export function computeRelativeMatrix(sourceTransform: M16, targetTransform: M16): M16 {
  return mulM(invertMatrix4(targetTransform), sourceTransform);
}

const PRINCIPAL_FRAMES: Record<string, Frame> = {
  "plane:top": { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  "plane:front": { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
  "plane:right": { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] },
};

export function resolveSketchFrame(plane: string, customFrame?: Frame): Frame {
  if (customFrame) {
    return {
      origin: [...customFrame.origin],
      x: norm(customFrame.x),
      y: norm(customFrame.y),
      n: norm(customFrame.n),
    };
  }
  return PRINCIPAL_FRAMES[plane] ?? PRINCIPAL_FRAMES["plane:top"];
}

function projectPointToFrame(p: Vec3, frame: Frame): { uv: [number, number]; offset: number } {
  const d = sub(p, frame.origin);
  return {
    uv: [r6(dot(d, frame.x)), r6(dot(d, frame.y))],
    offset: r6(dot(d, frame.n)),
  };
}

/** Projects source-local geometry items through `M_rel` onto a target sketch plane frame. */
export function projectItemsThroughMatrix(
  items: readonly AdaptiveSourceItem[],
  mRel: M16,
  frame: Frame,
): { projected: Projected2DItem[]; sketch: Sketch; constructionIds: string[]; warnings: string[] } {
  const projected: Projected2DItem[] = [];
  const points: SPoint[] = [];
  const entities: SEntity[] = [];
  const constraints: SConstraint[] = [];
  const constructionIds: string[] = [];
  const warnings: string[] = [];

  for (const item of items) {
    if (item.type === "point") {
      const pTarget = applyM(mRel, item.position);
      const { uv, offset } = projectPointToFrame(pTarget, frame);
      const ptId = `ap_${item.id}`;
      points.push({ id: ptId, x: uv[0], y: uv[1], fixed: true });
      constraints.push({ type: "fix", p: ptId, x: uv[0], y: uv[1] });
      projected.push({ id: item.id, type: "point", at: uv, plane_offset_mm: offset });
    } else if (item.type === "circle") {
      const cTarget = applyM(mRel, item.center);
      const { uv, offset } = projectPointToFrame(cTarget, frame);
      const centerId = `ac_${item.id}_c`;
      const entId = `ac_${item.id}`;
      // Measure uniform linear scale along X axis of M_rel
      const scaleX = Math.hypot(mRel[0], mRel[4], mRel[8]) || 1;
      const radius = r6(item.radius * scaleX);
      let warning: string | undefined;
      if (item.normal) {
        const nTarget = norm(rotateM(mRel, item.normal));
        const align = Math.abs(dot(nTarget, frame.n));
        if (align < 0.996) {
          warning = `Circle "${item.id}" normal is tilted ${(Math.acos(Math.min(1, align)) * (180 / Math.PI)).toFixed(1)}° from sketch plane; projected as circular approximation.`;
          warnings.push(warning);
        }
      }
      points.push({ id: centerId, x: uv[0], y: uv[1], fixed: true });
      entities.push({ type: "circle", id: entId, center: centerId, r: radius });
      constraints.push(
        { type: "fix", p: centerId, x: uv[0], y: uv[1] },
        { type: "radius", circle: entId, r: radius, name: `${item.id}_r` },
      );
      constructionIds.push(entId);
      projected.push({
        id: item.id,
        type: "circle",
        at: uv,
        radius,
        plane_offset_mm: offset,
        ...(warning ? { warning } : {}),
      });
    } else if (item.type === "line") {
      const sTarget = applyM(mRel, item.start);
      const eTarget = applyM(mRel, item.end);
      const sProj = projectPointToFrame(sTarget, frame);
      const eProj = projectPointToFrame(eTarget, frame);
      const p1Id = `al_${item.id}_1`;
      const p2Id = `al_${item.id}_2`;
      const entId = `al_${item.id}`;
      points.push(
        { id: p1Id, x: sProj.uv[0], y: sProj.uv[1], fixed: true },
        { id: p2Id, x: eProj.uv[0], y: eProj.uv[1], fixed: true },
      );
      entities.push({ type: "line", id: entId, p1: p1Id, p2: p2Id });
      constraints.push(
        { type: "fix", p: p1Id, x: sProj.uv[0], y: sProj.uv[1] },
        { type: "fix", p: p2Id, x: eProj.uv[0], y: eProj.uv[1] },
      );
      constructionIds.push(entId);
      projected.push({
        id: item.id,
        type: "line",
        start: sProj.uv,
        end: eProj.uv,
        plane_offset_mm: r6((sProj.offset + eProj.offset) / 2),
      });
    }
  }

  return {
    projected,
    sketch: { points, entities, constraints },
    constructionIds,
    warnings,
  };
}

// ------------------------------------------------------------------ lookup helpers

function resolveAssemblyTab(doc: Document, tabKey?: unknown): { tab: Tab; asm: AssemblyData } | { error: string } {
  const assemblies = Object.values(doc.tabs).filter((t) => t.kind.type === "assembly");
  if (assemblies.length === 0) return { error: "Document has no assembly tabs." };
  let tab: Tab | undefined;
  if (typeof tabKey === "string" && tabKey.trim()) {
    const k = tabKey.trim();
    tab = assemblies.find((t) => t.id === k || t.name.toLowerCase() === k.toLowerCase());
    if (!tab) {
      return {
        error: `No assembly tab "${k}". Available: ${assemblies.map((a) => `${a.name} (${a.id})`).join(", ")}.`,
      };
    }
  } else {
    tab = assemblies[0];
  }
  const collections = tab.kind.type === "assembly" ? tab.kind.collections : undefined;
  return { tab, asm: assemblyData(collections) };
}

function resolveInstance(asm: AssemblyData, key: unknown, label: string): { instance: Instance } | { error: string } {
  if (typeof key !== "string" || !key.trim()) return { error: `${label} is required.` };
  const k = key.trim();
  const list = Object.values(asm.instances);
  const hit = asm.instances[k] ?? list.find((i) => i.name.toLowerCase() === k.toLowerCase());
  if (!hit) {
    return {
      error: `No instance "${k}" for ${label}. Available: ${list.map((i) => `${i.name} (${i.id})`).join(", ") || "none"}.`,
    };
  }
  return { instance: hit };
}

function sameM16(a: M16, b: M16, eps = 1e-6): boolean {
  return a.length === 16 && b.length === 16 && a.every((v, i) => Math.abs(v - b[i]) <= eps);
}

const DOC_PROP: JsonSchema = { type: "string", minLength: 1, description: "Document id" };
const BRANCH_PROP: JsonSchema = { type: "string", minLength: 1, description: "Branch name (default main)" };
const ASM_TAB_PROP: JsonSchema = { type: "string", minLength: 1, description: "Assembly tab id or name (defaults to first assembly tab)" };
const VEC3_SCHEMA: JsonSchema = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 };

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

// ------------------------------------------------------------------ MCP tools

export function assemblyAdaptiveMcpTools(host: AdaptiveAssemblyHost): ToolDef[] {
  return [
    {
      name: "project_assembly_reference",
      description:
        "Project points, hole circles, or edges from source_instance onto target_instance's sketch plane using M_rel = inv(T_target) * T_source, creating an associative adaptive sketch and link in collections['adaptive_refs'].",
      parameters: obj(
        {
          document_id: DOC_PROP,
          branch: BRANCH_PROP,
          assembly_tab: ASM_TAB_PROP,
          source_instance: { type: "string", minLength: 1, description: "Source instance id or name" },
          target_instance: { type: "string", minLength: 1, description: "Target instance id or name" },
          plane: { type: "string", description: "Target sketch plane ref (default plane:top)" },
          frame: {
            type: "object",
            description: "Optional explicit target sketch plane frame { origin, x, y, n }",
            properties: { origin: VEC3_SCHEMA, x: VEC3_SCHEMA, y: VEC3_SCHEMA, n: VEC3_SCHEMA },
            required: ["origin", "x", "y", "n"],
          },
          sketch_name: { type: "string", description: "Optional name for the generated adaptive sketch" },
          construction: { type: "boolean", description: "Mark projected curves as construction geometry (default false)" },
          points_or_circles: {
            type: "array",
            minItems: 1,
            description:
              "Geometry in source_instance local space (mm): { id, type: 'point', position: [x,y,z] } | { id, type: 'circle', center: [x,y,z], radius, normal? } | { id, type: 'line', start: [x,y,z], end: [x,y,z] }",
          },
        },
        ["document_id", "source_instance", "target_instance", "points_or_circles"],
      ),
      mutates: true,
      async run(args) {
        const documentId = String(args.document_id).trim();
        const loaded = await host.loadDocument(documentId, args.branch as string | undefined);
        if (loaded.role === "viewer" || loaded.role === "commenter") {
          return { ok: false, error: `You have ${loaded.role} access to this document.` };
        }

        const asmRes = resolveAssemblyTab(loaded.doc, args.assembly_tab);
        if ("error" in asmRes) return { ok: false, error: asmRes.error };

        const srcRes = resolveInstance(asmRes.asm, args.source_instance, "source_instance");
        if ("error" in srcRes) return { ok: false, error: srcRes.error };

        const tgtRes = resolveInstance(asmRes.asm, args.target_instance, "target_instance");
        if ("error" in tgtRes) return { ok: false, error: tgtRes.error };

        const targetTab = loaded.doc.tabs[tgtRes.instance.source.tab];
        if (!targetTab || targetTab.kind.type !== "part_studio") {
          return {
            ok: false,
            error: `Target instance "${tgtRes.instance.name}" does not point to a local Component tab.`,
          };
        }
        const studio: PartStudio = targetTab.kind;

        const items = args.points_or_circles as AdaptiveSourceItem[];
        if (!Array.isArray(items) || items.length === 0) {
          return { ok: false, error: "points_or_circles must be a non-empty array." };
        }

        const solved = host.solveTransforms ? await host.solveTransforms(asmRes.asm) : null;
        const tSource = solved?.[srcRes.instance.id] ?? srcRes.instance.transform ?? IDENT;
        const tTarget = solved?.[tgtRes.instance.id] ?? tgtRes.instance.transform ?? IDENT;
        const mRel = computeRelativeMatrix(tSource, tTarget);

        const plane = typeof args.plane === "string" && args.plane.trim() ? args.plane.trim() : "plane:top";
        const customFrame = args.frame as Frame | undefined;
        const frame = resolveSketchFrame(plane, customFrame);
        const asConstruction = Boolean(args.construction);

        const { projected, sketch, constructionIds, warnings } = projectItemsThroughMatrix(items, mRel, frame);

        const existingFeatures = orderedFeatures(studio);
        const lastOrder = existingFeatures.length ? existingFeatures[existingFeatures.length - 1].order : null;
        const sketchId = host.newId("f");
        const linkId = host.newId("aref");
        const sketchName =
          typeof args.sketch_name === "string" && args.sketch_name.trim()
            ? args.sketch_name.trim()
            : `Adaptive Ref from ${srcRes.instance.name}`;

        const feature: Feature = {
          id: sketchId,
          name: sketchName,
          order: host.orderKeyBetween(lastOrder, null),
          kind: "sketch",
          suppressed: false,
          params: {
            plane: { t: "refs", v: [plane] },
            geometry: { t: "json", v: sketch },
            construction: { t: "json", v: asConstruction ? constructionIds : [] },
          },
        };

        const link: AdaptiveReferenceLink = {
          id: linkId,
          name: sketchName,
          assembly_tab: asmRes.tab.id,
          source_instance: srcRes.instance.id,
          target_instance: tgtRes.instance.id,
          target_tab: targetTab.id,
          target_sketch_feature: sketchId,
          plane,
          ...(customFrame ? { frame } : {}),
          construction: asConstruction,
          items,
          last_relative_matrix: mRel,
          last_projected: projected,
        };

        const batch: Op = {
          op: "batch",
          ops: [
            { op: "add_feature", tab: targetTab.id, feature },
            {
              op: "set_entry",
              tab: asmRes.tab.id,
              collection: ADAPTIVE_REFS_COLLECTION,
              id: linkId,
              value: link,
            },
          ],
        };

        const applied = await host.applyOp(
          documentId,
          loaded.branch,
          batch,
          `Project adaptive reference ${srcRes.instance.name} -> ${tgtRes.instance.name}`,
        );
        if (!applied.ok) return { ok: false, error: applied.error };

        return {
          ok: true,
          link_id: linkId,
          target_tab: targetTab.id,
          target_sketch_feature: sketchId,
          relative_matrix: mRel,
          projected,
          warnings,
          document: { id: documentId, branch: loaded.branch },
        };
      },
    },
    {
      name: "update_adaptive_references",
      description:
        "Re-evaluate all associative adaptive links stored in collections['adaptive_refs'] of an assembly after instances move or resize, updating their target Component sketches in place.",
      parameters: obj(
        {
          document_id: DOC_PROP,
          branch: BRANCH_PROP,
          assembly_tab: ASM_TAB_PROP,
          force: { type: "boolean", description: "Re-project even when M_rel has not changed (default false)" },
        },
        ["document_id"],
      ),
      mutates: true,
      async run(args) {
        const documentId = String(args.document_id).trim();
        const force = Boolean(args.force);
        const loaded = await host.loadDocument(documentId, args.branch as string | undefined);
        if (loaded.role === "viewer" || loaded.role === "commenter") {
          return { ok: false, error: `You have ${loaded.role} access to this document.` };
        }

        const asmRes = resolveAssemblyTab(loaded.doc, args.assembly_tab);
        if ("error" in asmRes) return { ok: false, error: asmRes.error };

        const collections = asmRes.tab.kind.type === "assembly" ? asmRes.tab.kind.collections : {};
        const refBag = (collections?.[ADAPTIVE_REFS_COLLECTION] ?? {}) as Record<string, AdaptiveReferenceLink>;
        const links = Object.values(refBag);

        if (links.length === 0) {
          return {
            ok: true,
            updated: [],
            unchanged: [],
            broken: [],
            document: { id: documentId, branch: loaded.branch },
          };
        }

        const solved = host.solveTransforms ? await host.solveTransforms(asmRes.asm) : null;
        const ops: Op[] = [];
        const updated: Array<{ link_id: string; target_sketch_feature: string; projected: Projected2DItem[]; warnings: string[] }> = [];
        const unchanged: string[] = [];
        const broken: Array<{ link_id: string; reason: string }> = [];

        for (const link of links) {
          const src = asmRes.asm.instances[link.source_instance];
          const tgt = asmRes.asm.instances[link.target_instance];
          if (!src || !tgt) {
            broken.push({
              link_id: link.id,
              reason: !src
                ? `Source instance "${link.source_instance}" no longer exists.`
                : `Target instance "${link.target_instance}" no longer exists.`,
            });
            continue;
          }
          const targetTab = loaded.doc.tabs[link.target_tab];
          if (!targetTab || targetTab.kind.type !== "part_studio" || !targetTab.kind.features[link.target_sketch_feature]) {
            broken.push({
              link_id: link.id,
              reason: `Target sketch feature "${link.target_sketch_feature}" in tab "${link.target_tab}" was deleted.`,
            });
            continue;
          }

          const tSource = solved?.[src.id] ?? src.transform ?? IDENT;
          const tTarget = solved?.[tgt.id] ?? tgt.transform ?? IDENT;
          const mRel = computeRelativeMatrix(tSource, tTarget);

          if (!force && sameM16(mRel, link.last_relative_matrix)) {
            unchanged.push(link.id);
            continue;
          }

          const frame = resolveSketchFrame(link.plane, link.frame);
          const { projected, sketch, constructionIds, warnings } = projectItemsThroughMatrix(link.items, mRel, frame);

          ops.push(
            {
              op: "set_param",
              tab: link.target_tab,
              feature: link.target_sketch_feature,
              key: "geometry",
              value: { t: "json", v: sketch },
            },
            {
              op: "set_param",
              tab: link.target_tab,
              feature: link.target_sketch_feature,
              key: "construction",
              value: { t: "json", v: link.construction ? constructionIds : [] },
            },
            {
              op: "set_entry",
              tab: asmRes.tab.id,
              collection: ADAPTIVE_REFS_COLLECTION,
              id: link.id,
              value: {
                ...link,
                last_relative_matrix: mRel,
                last_projected: projected,
              },
            },
          );
          updated.push({
            link_id: link.id,
            target_sketch_feature: link.target_sketch_feature,
            projected,
            warnings,
          });
        }

        if (ops.length > 0) {
          const applied = await host.applyOp(
            documentId,
            loaded.branch,
            ops.length === 1 ? ops[0] : { op: "batch", ops },
            `Update ${updated.length} adaptive assembly reference(s)`,
          );
          if (!applied.ok) return { ok: false, error: applied.error };
        }

        return {
          ok: true,
          updated,
          unchanged,
          broken,
          document: { id: documentId, branch: loaded.branch },
        };
      },
    },
  ];
}
