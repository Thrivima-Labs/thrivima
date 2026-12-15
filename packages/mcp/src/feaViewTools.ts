/**
 * `capture_fea_view`: a picture of an FEA field (von Mises, displacement,
 * safety factor or the stress across layers) on the part, with its numeric
 * legend drawn in, and optionally the deformed shape at animation time t.
 * Drawn headless by ai-core's renderer from the server's field (base64 f32
 * arrays, decoded once; the frame is typed-array arithmetic). The reply
 * carries the legend's numbers too, so an agent never has to read pixels.
 */
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import {
  colorize, decodeField, deformedPositions, encodePng, feaSetupOf, formatFieldValue, legendT, rainbow, renderView,
  FEA_FIELDS, FEA_FIELD_INFO, NEEDS_FEA_SERVER,
  type FeaFieldName, type FeaLegend, type JsonSchema, type RenderQuality, type ToolDef, type ViewName,
} from "@graphicad/ai-core";
import { partStudioTab } from "@graphicad/ai-core/src/pmi";
import { RemoteDocHost } from "./docTools";
import { localPath } from "./localFiles";
import type { Rest } from "./rest";

// ------------------------------------------------------------------ a tiny bitmap font (5 × 7) for the legend

const GLYPHS: Record<string, string[]> = {
  "0": [" ### ", "#   #", "#  ##", "# # #", "##  #", "#   #", " ### "],
  "1": ["  #  ", " ##  ", "  #  ", "  #  ", "  #  ", "  #  ", " ### "],
  "2": [" ### ", "#   #", "    #", "   # ", "  #  ", " #   ", "#####"],
  "3": ["#####", "   # ", "  #  ", "   # ", "    #", "#   #", " ### "],
  "4": ["   # ", "  ## ", " # # ", "#  # ", "#####", "   # ", "   # "],
  "5": ["#####", "#    ", "#### ", "    #", "    #", "#   #", " ### "],
  "6": ["  ## ", " #   ", "#    ", "#### ", "#   #", "#   #", " ### "],
  "7": ["#####", "    #", "   # ", "  #  ", " #   ", " #   ", " #   "],
  "8": [" ### ", "#   #", "#   #", " ### ", "#   #", "#   #", " ### "],
  "9": [" ### ", "#   #", "#   #", " ####", "    #", "   # ", " ##  "],
  ".": ["     ", "     ", "     ", "     ", "     ", " ##  ", " ##  "],
  // Thousands separator: legend values are never in scientific notation (verdict.ts plain()).
  ",": ["     ", "     ", "     ", "     ", "     ", " ##  ", " #   "],
  "-": ["     ", "     ", "     ", "#####", "     ", "     ", "     "],
  "−": ["     ", "     ", "     ", "#####", "     ", "     ", "     "],
  "+": ["     ", "  #  ", "  #  ", "#####", "  #  ", "  #  ", "     "],
  "=": ["     ", "     ", "#####", "     ", "#####", "     ", "     "],
  "≥": ["#    ", " ##  ", "   # ", " ##  ", "#    ", "     ", "#####"],
  "×": ["     ", "#   #", " # # ", "  #  ", " # # ", "#   #", "     "],
  " ": ["     ", "     ", "     ", "     ", "     ", "     ", "     "],
  e: ["     ", "     ", " ### ", "#   #", "#####", "#    ", " ### "],
  M: ["#   #", "## ##", "# # #", "# # #", "#   #", "#   #", "#   #"],
  P: ["#### ", "#   #", "#   #", "#### ", "#    ", "#    ", "#    "],
  S: [" ####", "#    ", "#    ", " ### ", "    #", "    #", "#### "],
  F: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#    "],
  a: ["     ", "     ", " ### ", "    #", " ####", "#   #", " ####"],
  m: ["     ", "     ", "## # ", "# # #", "# # #", "# # #", "# # #"],
  t: ["  #  ", "  #  ", "#####", "  #  ", "  #  ", "  #  ", "   ##"],
  v: ["     ", "     ", "#   #", "#   #", "#   #", " # # ", "  #  "],
  z: ["     ", "     ", "#####", "   # ", "  #  ", " #   ", "#####"],
};

/** Characters the legend can print; anything else is drawn as a blank. */
export const LEGEND_CHARS = Object.keys(GLYPHS).join("");

function text(rgba: Uint8Array, W: number, H: number, s: string, x0: number, y0: number, px: number, rgb: [number, number, number]) {
  let x = x0;
  for (const ch of s) {
    const g = GLYPHS[ch] ?? GLYPHS[" "];
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if (g[r][c] !== "#") continue;
        for (let dy = 0; dy < px; dy++) {
          for (let dx = 0; dx < px; dx++) {
            const X = x + c * px + dx, Y = y0 + r * px + dy;
            if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
            const k = (Y * W + X) * 4;
            rgba[k] = rgb[0]; rgba[k + 1] = rgb[1]; rgba[k + 2] = rgb[2]; rgba[k + 3] = 255;
          }
        }
      }
    }
    x += 6 * px;
  }
  return x;
}

function rect(rgba: Uint8Array, W: number, H: number, x0: number, y0: number, w: number, h: number, rgb: [number, number, number], alpha = 1) {
  for (let y = Math.max(0, y0); y < Math.min(H, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(W, x0 + w); x++) {
      const k = (y * W + x) * 4;
      rgba[k] = Math.round(rgba[k] * (1 - alpha) + rgb[0] * alpha);
      rgba[k + 1] = Math.round(rgba[k + 1] * (1 - alpha) + rgb[1] * alpha);
      rgba[k + 2] = Math.round(rgba[k + 2] * (1 - alpha) + rgb[2] * alpha);
      rgba[k + 3] = 255;
    }
  }
}

const SHORT: Record<FeaFieldName, string> = { von_mises: "vM", displacement: "", safety_factor: "SF", layer_stress: "Sz" };

/** A vertical colour bar at the right with five labelled ticks (max at the top). */
export function drawLegend(rgba: Uint8Array, W: number, H: number, field: FeaFieldName, l: FeaLegend, caption?: string): void {
  const px = Math.max(1, Math.round(Math.min(W, H) / 400));
  const barW = 14 * px, barH = Math.round(H * 0.55);
  const labelW = 6 * px * 10;
  const x0 = W - barW - labelW - 24 * px, y0 = Math.round((H - barH) / 2);
  rect(rgba, W, H, x0 - 10 * px, y0 - 28 * px, barW + labelW + 22 * px, barH + 44 * px, [255, 255, 255], 0.85);
  const units = FEA_FIELD_INFO[field].units;
  text(rgba, W, H, [SHORT[field], units].filter(Boolean).join(" "), x0, y0 - 20 * px, px, [30, 30, 30]);
  for (let y = 0; y < barH; y++) {
    // Top of the bar is the legend's max.
    const v = l.max - ((l.max - l.min) * y) / Math.max(1, barH - 1);
    const [r, g, b] = rainbow(legendT(v, l));
    rect(rgba, W, H, x0, y0 + y, barW, 1, [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)]);
  }
  for (let i = 0; i < 5; i++) {
    const v = l.ticks[4 - i];
    const y = y0 + Math.round(((barH - 1) * i) / 4);
    rect(rgba, W, H, x0 + barW, y, 4 * px, px, [30, 30, 30]);
    text(rgba, W, H, formatFieldValue(v, "", field), x0 + barW + 6 * px, y - 3 * px, px, [30, 30, 30]);
  }
  if (caption) text(rgba, W, H, caption, x0, y0 + barH + 8 * px, px, [30, 30, 30]);
}

// ------------------------------------------------------------------ the tool

interface Args {
  document_id: string;
  branch?: string;
  tab?: string;
  field?: FeaFieldName;
  view?: ViewName;
  t?: number;
  scale?: number;
  width?: number;
  height?: number;
  quality?: RenderQuality;
  element_size?: number;
  save_to?: string;
}

const VIEWS: ViewName[] = ["iso", "front", "back", "top", "bottom", "left", "right"];

export function feaViewMcpTools(rest: Rest): ToolDef[] {
  const params: JsonSchema = {
    type: "object",
    properties: {
      document_id: { type: "string", minLength: 1, description: "Document id" },
      branch: { type: "string", minLength: 1, description: "Branch; default main" },
      tab: { type: "string", minLength: 1, description: "Component tab id or name; default the first Component" },
      field: { type: "string", enum: [...FEA_FIELDS], description: "What to colour: von_mises (MPa, default), displacement (mm), safety_factor (red = low), layer_stress (MPa across layers, + pulls them apart)" },
      view: { type: "string", enum: VIEWS, description: "Camera (default iso)" },
      t: { type: "number", minimum: 0, maximum: 1, description: "Animation time: 0 the undeformed part (default), 1 fully deformed at `scale`" },
      scale: { type: "number", exclusiveMinimum: 0, description: "Deformation scale; default shows the largest displacement as 10 % of the bounding-box diagonal" },
      width: { type: "integer", minimum: 64, maximum: 2048, description: "Pixels (default 1024)" },
      height: { type: "integer", minimum: 64, maximum: 2048, description: "Pixels (default 768)" },
      quality: { type: "string", enum: ["draft", "standard", "hero"], description: "Anti-aliasing (default standard)" },
      element_size: { type: "number", exclusiveMinimum: 0, description: "Element edge, mm (as run_fea)" },
      save_to: { type: "string", minLength: 1, description: "Also write the PNG to this local path" },
    },
    required: ["document_id"],
    additionalProperties: false,
  };
  return [
    {
      name: "capture_fea_view",
      description:
        "A picture of the analysis result: the part coloured by a field with its legend (colour bar with five values and units), as PNG image content; the reply also gives the legend's min, max and ticks as numbers and the run's one-line summary. " +
        "t between 0 and 1 draws the deformed shape (exaggerated by scale, default: the largest movement shown as 10 % of the part's size) — two frames, t = 0 and t = 1, show how it bends. Solves first if needed (as run_fea). " +
        'Example: {"document_id": "…", "field": "safety_factor"} or {"document_id": "…", "field": "displacement", "t": 1}.',
      parameters: params,
      example: { document_id: "doc-id", field: "safety_factor", view: "iso" },
      async run(args) {
        const a = args as unknown as Args;
        const field: FeaFieldName = a.field ?? "von_mises";
        const dh = await RemoteDocHost.open(rest, a.document_id, a.branch);
        const { tab, error } = partStudioTab(dh.doc(), a.tab);
        if (!tab) return { ok: false, error: error! };
        let out: Record<string, unknown>;
        try {
          out = await rest.fea(a.document_id, dh.branch, { tab: tab.id, action: "run", mesh: true, setup: feaSetupOf(tab), ...(a.element_size != null ? { element_size: a.element_size } : {}) });
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) || NEEDS_FEA_SERVER };
        }
        const f = decodeField(out.field as Record<string, unknown>);
        const legend = f.legends[field];
        const t = a.t ?? 0;
        const scale = a.scale ?? f.deform.default_scale;
        const positions = t > 0 ? deformedPositions(f.positions, f.displacement, scale, t) : f.positions;
        const colors = colorize(f.channels[field], legend);
        const W = a.width ?? 1024, H = a.height ?? 768;
        const pic = renderView([{ positions, indices: f.indices, normals: f.normals, colors }], { view: a.view ?? "iso", width: W, height: H, quality: a.quality ?? "standard" });
        const caption = t > 0 ? `t=${t.toFixed(2)} ×${formatFieldValue(scale, "")}` : undefined;
        drawLegend(pic.rgba, pic.width, pic.height, field, legend, caption);
        const png = encodePng(pic.rgba, pic.width, pic.height, (raw) => new Uint8Array(deflateSync(raw, { level: 6 })));
        let saved: string | undefined;
        if (a.save_to) {
          saved = localPath(a.save_to);
          writeFileSync(saved, png);
        }
        return {
          ok: true,
          sentence: out.sentence,
          field,
          legend: { label: legend.label, units: legend.units, min: legend.min, max: legend.max, ticks: legend.ticks, colours: "blue (low) → red (high)" + (legend.reversed ? "; reversed for the safety factor: red is the low, unsafe end" : "") },
          frame: { t, scale, largest_shown_mm: f.deform.max_displacement_mm * scale * t, max_displacement_mm: f.deform.max_displacement_mm },
          picture: { width: pic.width, height: pic.height, view: a.view ?? "iso", triangles: pic.stats.triangles, ms: Math.round(pic.stats.ms), png_bytes: png.length, ...(saved ? { saved_to: saved } : {}) },
          image: { media_type: "image/png", data: Buffer.from(png).toString("base64") },
        };
      },
    },
  ];
}
