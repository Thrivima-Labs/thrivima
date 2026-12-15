/**
 * Agent tools for the R7-E form features beyond the generated `add_<kind>`
 * ones: `add_emboss` (Fusion's name for `add_wrap`, defaulting to an
 * emboss) and `spring_properties` (the design numbers of a spring before or
 * without modelling it, and the active coils for a wanted rate).
 */
import type { EngineHost, ToolDef, ToolResult } from "./engine";
import type { JsonSchema } from "./schema";
import { coilsForRate, SPRING_MATERIALS, springProperties, type SpringEnds, type SpringKind } from "./spring";

const num = (description: string): JsonSchema => ({ type: "number", description });

const SPRING_ARGS: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["wire_d", "mean_d"],
  properties: {
    type: { type: "string", enum: ["compression", "extension", "torsion"], description: "Spring type. Default compression." },
    wire_d: num("Wire diameter, mm."),
    mean_d: num("Mean coil diameter (outside diameter − wire), mm."),
    active_coils: num("Active coils. Leave out and give rate to have it solved."),
    rate: num("Wanted rate: N/mm (compression, extension) or N·mm per degree (torsion). Solves active_coils when that is left out."),
    free_length: num("Compression: overall unloaded length, mm."),
    ends: { type: "string", enum: ["closed_ground", "closed", "open_ground", "open"], description: "Compression ends. Default closed_ground." },
    material: { type: "string", enum: SPRING_MATERIALS.map((m) => m.id), description: `Wire material: ${SPRING_MATERIALS.map((m) => `${m.id} (${m.label})`).join(", ")}. Default music_wire.` },
  },
};

const round = (v: unknown): unknown => (typeof v === "number" ? Math.round(v * 10_000) / 10_000 : v);

/** Lines and arcs (not construction) of a sketch feature in the host's Component, as sline refs. */
function sketchCurves(host: Pick<EngineHost, "doc" | "tabId">, id: string): string[] | null {
  const tab = host.doc().tabs[host.tabId()];
  const ps = tab?.kind.type === "part_studio" ? (tab.kind as { features: Record<string, { kind: string; params: Record<string, { t: string; v: unknown }> }> }) : null;
  const f = ps?.features[id];
  if (!f || f.kind !== "sketch") return null;
  const g = f.params.geometry?.v as { entities?: { id: string; type: string }[] } | undefined;
  const construction = new Set((f.params.construction?.v as string[] | undefined) ?? []);
  return (g?.entities ?? []).filter((e) => (e.type === "line" || e.type === "arc") && !construction.has(e.id)).map((e) => `sline:${id}:${e.id}`);
}

/** The extra form tools, given the generated feature tools (for `add_wrap`, `add_rib`). */
export function formTools(catalogTools: ToolDef[], host: Pick<EngineHost, "doc" | "tabId">): ToolDef[] {
  const out: ToolDef[] = [];
  // add_rib takes a whole sketch ("feature:<sketch id>" or its bare id) for every open line and arc in it.
  const rib = catalogTools.findIndex((t) => t.name === "add_rib");
  if (rib >= 0) {
    const base = catalogTools[rib];
    catalogTools[rib] = {
      ...base,
      normalize(args) {
        const a = base.normalize ? base.normalize(args) : args;
        const list = typeof a.profiles === "string" ? [a.profiles] : a.profiles;
        if (!Array.isArray(list)) return a;
        const profiles = list.flatMap((r) => {
          if (typeof r !== "string" || r.startsWith("sline:") || r.startsWith("edge:")) return [r];
          return sketchCurves(host, r.replace(/^(feature|sketch):/, "")) ?? [r];
        });
        return { ...a, profiles };
      },
    };
  }
  const wrap = catalogTools.find((t) => t.name === "add_wrap");
  if (wrap) {
    out.push({
      ...wrap,
      name: "add_emboss",
      description: `${wrap.description} Alias of add_wrap defaulting to raised emboss mode; pass mode deboss to cut in or scribe to split the face.`,
      normalize: (args) => (wrap.normalize ? wrap.normalize({ mode: "emboss", ...args }) : { mode: "emboss", ...args }),
      run: (args) => wrap.run({ mode: "emboss", ...args }),
    });
  }
  out.push({
    name: "spring_properties",
    description:
      "A helical spring's design numbers, the same ones the Spring feature reports: rate (k = G d⁴ / 8 D³ Nₐ; torsion E d⁴ / 64 D Nₐ per radian), index, pitch, total coils, solid height, travel, force and shear stress at solid against the material's allowable, and warnings (buckling, index, overstress). Give rate without active_coils to solve the coils for it. Returns spring_params ready for add_spring.",
    parameters: SPRING_ARGS,
    async run(args): Promise<ToolResult> {
      const type = (args.type as SpringKind | undefined) ?? "compression";
      const wire_d = args.wire_d as number, mean_d = args.mean_d as number;
      let active = args.active_coils as number | undefined;
      let solved = false;
      try {
        if (active == null) {
          if (args.rate == null) return { ok: false, error: "Give active_coils, or rate to solve the active coils for it." };
          active = coilsForRate(type, wire_d, mean_d, args.rate as number, args.material as string | undefined);
          solved = true;
        }
        if (type === "compression" && args.free_length == null) return { ok: false, error: "A compression spring needs free_length (mm)." };
        const p = springProperties({
          type, wire_d, mean_d, active_coils: active,
          free_length: args.free_length as number | undefined,
          ends: args.ends as SpringEnds | undefined,
          material: args.material as string | undefined,
        });
        const properties = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, round(v)]));
        return {
          ok: true,
          properties,
          ...(solved ? { solved_active_coils: round(active) } : {}),
          spring_params: {
            type, wire_d: `${wire_d} mm`, mean_d: `${mean_d} mm`, active_coils: String(active),
            ...(type === "compression" ? { free_length: `${args.free_length} mm`, ends: args.ends ?? "closed_ground" } : {}),
            material: p.material,
          },
          ...(p.warnings.length ? { warnings: p.warnings } : {}),
        };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
  });
  return out;
}
