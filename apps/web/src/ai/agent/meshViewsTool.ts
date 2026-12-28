/**
 * Visual-inspection AI tools for both Components and Assemblies:
 *
 * - `capture_mesh_views`: 6-angle shaded PNG contact sheet + exact millimeter
 *   geometric blueprint for reverse-engineering imported STL meshes.
 * - `inspect_design_views`: 6-angle colored studio visual-review contact sheet
 *   for ANY Component or full Assembly, plus an aesthetic self-critique summary
 *   (overall bounds, uncolored default-grey parts, edge-break check) so the AI
 *   can visually inspect and refine proportions, details, and CMF finishes
 *   before replying to the user.
 */
import { hexToSrgb, lookIn, PRESETS, presetFor, type RenderAppearance, type ToolDef, type ToolResult } from "@graphicad/ai-core";
import { analyzeMeshBlueprint, computeMeshesBbox, renderDesignContactSheet, renderMeshContactSheet, type ColoredMesh } from "./meshViews";
import type { AgentTransaction } from "./transaction";

const DEFAULT_RGB: [number, number, number] = [152, 162, 174]; // --part-default #98a2ae

function rgbFromLook(look: RenderAppearance | null, bodyColor?: readonly number[] | null): { rgb: [number, number, number]; metalness: number; isDefaultGrey: boolean } {
  const presetKey = look?.preset ? presetFor(look.preset) : null;
  const def = presetKey ? PRESETS[presetKey] : null;
  const metalness = def?.metalness ?? 0;
  if (look?.tint) {
    return {
      rgb: [Math.round(look.tint[0] * 255), Math.round(look.tint[1] * 255), Math.round(look.tint[2] * 255)],
      metalness,
      isDefaultGrey: false,
    };
  }
  if (def && presetKey !== "cad-satin" && presetKey !== "scad-color") {
    const s = hexToSrgb(def.hex);
    return {
      rgb: [Math.round(s[0] * 255), Math.round(s[1] * 255), Math.round(s[2] * 255)],
      metalness,
      isDefaultGrey: false,
    };
  }
  if (bodyColor && bodyColor.length >= 3) {
    return {
      rgb: [Math.round(bodyColor[0] * 255), Math.round(bodyColor[1] * 255), Math.round(bodyColor[2] * 255)],
      metalness,
      isDefaultGrey: false,
    };
  }
  return { rgb: DEFAULT_RGB, metalness: 0, isDefaultGrey: true };
}

const EDGE_BREAK_KINDS = new Set(["fillet", "chamfer", "face_fillet", "full_round"]);

export function meshViewTools(tx: AgentTransaction): ToolDef[] {
  return [
    {
      name: "inspect_design_views",
      description:
        "Render a 6-angle colored studio contact sheet (Hero Isometric, Front-Left 3/4, Top +Z, Front -Y, Right +X, Back-Right 3/4) of the current Component OR Assembly (including all visible parts, assembly placements, and CMF material/colour finishes) along with an aesthetic quality audit (overall bbox, uncolored default-grey parts, edge-break check). Call this before finishing any consumer product, industrial design, enclosure, or multi-part assembly so you can visually inspect silhouette, proportions, floating/clipping parts, edge breaks, and color harmony and polish any flaws.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: [],
        properties: {
          tab: { type: "string", minLength: 1, description: "Optional Component or Assembly tab id or name (default: current tab)" },
        },
      },
      async run(args): Promise<ToolResult> {
        const doc = tx.doc();
        let tabId = tx.tabId();
        if (typeof args.tab === "string" && args.tab.trim()) {
          const want = args.tab.trim().toLowerCase();
          const hit = Object.values(doc.tabs).find((t) => t.id === args.tab || t.name.toLowerCase() === want);
          if (!hit || (hit.kind.type !== "part_studio" && hit.kind.type !== "assembly")) {
            return { ok: false, error: `No Component or Assembly tab ${JSON.stringify(args.tab)}.` };
          }
          tabId = hit.id;
        }
        const tab = doc.tabs[tabId];
        if (!tab || (tab.kind.type !== "part_studio" && tab.kind.type !== "assembly")) {
          return { ok: false, error: "inspect_design_views works on a Component or Assembly tab." };
        }

        const resolveLook = lookIn(doc as never);
        const meshes: ColoredMesh[] = [];
        const uncoloredParts: string[] = [];
        let hasEdgeBreaks: boolean | undefined;

        if (tab.kind.type === "part_studio") {
          const full =
            tabId === tx.tabId()
              ? (tx.snapshot().result ?? (await tx.regenFull(tabId, null)))
              : await tx.regenFull(tabId, null);
          const bodies = full?.bodies ?? [];
          if (!bodies.length) {
            return { ok: false, error: "This Component has no rebuilt 3D bodies yet to inspect." };
          }
          const feats = Object.values((tab.kind as { features?: Record<string, { kind?: string; suppressed?: boolean }> }).features ?? {});
          hasEdgeBreaks = feats.some((f) => !f.suppressed && !!f.kind && EDGE_BREAK_KINDS.has(f.kind));
          const partMeta = ((tab.kind as { collections?: { parts?: Record<string, { name?: string }> } }).collections?.parts ?? {});
          for (const b of bodies) {
            if (!b.positions || b.positions.length < 9) continue;
            const look = resolveLook({ tab: tabId, part: b.id });
            const { rgb, metalness, isDefaultGrey } = rgbFromLook(look, b.color);
            const displayName = partMeta[b.id]?.name || b.name || b.id;
            if (isDefaultGrey) uncoloredParts.push(displayName);
            meshes.push({ name: displayName, positions: b.positions, indices: b.indices, rgb, metalness });
          }
        } else {
          // Assembly tab: gather all visible non-suppressed instances with their world transforms and CMF looks.
          const colls = (tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections ?? {};
          const insts = Object.values(colls.instances ?? {}) as {
            id: string;
            name?: string;
            kind?: string;
            suppressed?: boolean;
            hidden?: boolean;
            transform?: number[];
            source?: { document?: string; tab?: string; part?: string; configuration?: string | null; version?: string | null };
          }[];
          const regenCache = new Map<string, Awaited<ReturnType<AgentTransaction["regenFull"]>>>();
          for (const inst of insts) {
            if (inst.suppressed || inst.hidden || !inst.source?.tab || !inst.source?.part) continue;
            const cacheKey = `${inst.source.tab}::${inst.source.configuration ?? ""}`;
            let res = regenCache.get(cacheKey);
            if (res === undefined) {
              res = await tx.regenFull(inst.source.tab, inst.source.configuration ?? null);
              regenCache.set(cacheKey, res);
            }
            const body = res?.bodies?.find((b) => b.id === inst.source!.part);
            if (!body || !body.positions || body.positions.length < 9) continue;
            const look = resolveLook({ tab: inst.source.tab, part: inst.source.part, version: inst.source.version });
            const { rgb, metalness, isDefaultGrey } = rgbFromLook(look, body.color);
            const label = inst.name || body.name || inst.id;
            if (isDefaultGrey && uncoloredParts.length < 12) uncoloredParts.push(label);
            meshes.push({
              name: label,
              positions: body.positions,
              indices: body.indices,
              rgb,
              metalness,
              transform: inst.transform ?? null,
            });
          }
          if (!meshes.length) {
            return { ok: false, error: "This Assembly has no visible 3D parts yet to inspect." };
          }
        }

        const stats = computeMeshesBbox(meshes);
        const image = renderDesignContactSheet(meshes, {
          title: tab.name,
          sizeMm: stats.size,
        });

        const checklist: string[] = [];
        if (uncoloredParts.length > 0) {
          checklist.push(
            `${uncoloredParts.length} part(s) still use default flat grey (${uncoloredParts.slice(0, 6).join(", ")}). Consider applying a cohesive 60-30-10 CMF finish via set_part { finish }.`,
          );
        }
        if (hasEdgeBreaks === false) {
          checklist.push("No fillets or chamfers detected yet; adding subtle edge breaks (0.5-1.5 mm chamfer/fillet) dramatically improves studio lighting and realism.");
        }

        return {
          ok: true,
          summary: `Captured 6-angle colored visual review of "${tab.name}" (${meshes.length} part(s), ${stats.size.join(" × ")} mm).`,
          tab: { id: tabId, name: tab.name, type: tab.kind.type },
          visual_audit: {
            rendered_parts: meshes.length,
            triangles: stats.triangles,
            bbox_mm: { min: stats.min, max: stats.max, size: stats.size },
            uncolored_default_grey_parts: uncoloredParts,
            ...(hasEdgeBreaks !== undefined ? { has_edge_breaks: hasEdgeBreaks } : {}),
            ...(checklist.length ? { polish_suggestions: checklist } : { aesthetic_check: "Colors and edge breaks present; verify proportions, silhouette, and alignment in the 6-angle image." }),
          },
          ...(image ? { image } : { image_note: "Offscreen PNG rendering unavailable in this environment; review visual_audit metrics above." }),
        };
      },
    },
    {
      name: "capture_mesh_views",
      description:
        "Capture a 6-angle orthographic & isometric PNG contact sheet (Isometric, Top +Z, Front -Y, Back-Left, Right +X, Bottom -Z) AND extract an exact millimeter geometric blueprint (bounding box, volume, dominant planar levels along X/Y/Z, horizontal Z cross-sections, detected circular holes/bosses with exact [x, y] centers & diameters, and prismatic vs organic score) of any body (especially an imported STL mesh). Use this first whenever reverse-engineering or cloning an STL mesh into a clean, editable parametric CAD / STEP model.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: [],
        properties: {
          body: { type: "string", minLength: 1, description: "Body id or name (default: the first or largest body in the Component)" },
          tab: { type: "string", minLength: 1, description: "Component tab id or name (default: current Component)" },
          slice_heights_z: {
            type: "array",
            items: { type: "number" },
            maxItems: 8,
            description: "Optional custom Z heights (mm) to slice the mesh for exact 2D contour & hole coordinates",
          },
        },
      },
      async run(args): Promise<ToolResult> {
        const doc = tx.doc();
        let tabId = tx.tabId();
        if (typeof args.tab === "string" && args.tab.trim()) {
          const want = args.tab.trim().toLowerCase();
          const hit = Object.values(doc.tabs).find((t) => t.id === args.tab || t.name.toLowerCase() === want);
          if (!hit || hit.kind.type !== "part_studio") {
            return { ok: false, error: `No Component tab ${JSON.stringify(args.tab)}.` };
          }
          tabId = hit.id;
        }

        // Load full RegenResult (with raw Float32Array positions + Uint32Array indices) for the target Component.
        const full =
          tabId === tx.tabId()
            ? (tx.snapshot().result ?? (await tx.regenFull(tabId, null)))
            : await tx.regenFull(tabId, null);
        const bodies = full?.bodies ?? [];
        if (!bodies.length) {
          return { ok: false, error: "This Component has no rebuilt 3D body yet to capture." };
        }

        const wantBody = typeof args.body === "string" ? args.body.trim().toLowerCase() : "";
        const body = wantBody
          ? bodies.find((b) => b.id.toLowerCase() === wantBody || (b.name ?? "").toLowerCase() === wantBody)
          : bodies.reduce((best, cur) => (cur.positions.length > best.positions.length ? cur : best), bodies[0]);
        if (!body) {
          return { ok: false, error: `No body ${JSON.stringify(args.body)}. Bodies: ${bodies.map((b) => `${b.name} (${b.id})`).join(", ")}.` };
        }
        if (!body.positions || body.positions.length < 9) {
          return { ok: false, error: `Body "${body.name}" has no mesh triangles to capture.` };
        }

        const customZ = Array.isArray(args.slice_heights_z) ? (args.slice_heights_z as number[]) : undefined;
        const blueprint = analyzeMeshBlueprint(body.positions, body.indices, customZ);
        const tabName = doc.tabs[tabId]?.name ?? tabId;
        const image = renderMeshContactSheet(body.positions, body.indices, {
          title: `${tabName} · ${body.name}`,
          sizeMm: blueprint.bbox_mm.size,
        });

        return {
          ok: true,
          summary: `Captured 6-angle contact sheet and geometric blueprint of "${body.name}" (${blueprint.bbox_mm.size.join(" × ")} mm, ${blueprint.triangles} triangles, ${blueprint.detected_circles.length} circular feature(s)).`,
          component: { id: tabId, name: tabName },
          body: { id: body.id, name: body.name, kind: body.kind },
          blueprint,
          ...(image ? { image } : { image_note: "Offscreen PNG rendering unavailable in this environment; use the exact millimeter blueprint above." }),
          workflow_hint:
            "Rebuild this part cleanly in a new Component (work_in_component { create }) using exact blueprint coordinates, planar levels, and detected hole diameters, then compare volume/bbox or run deviation_analysis.",
        };
      },
    },
  ];
}
