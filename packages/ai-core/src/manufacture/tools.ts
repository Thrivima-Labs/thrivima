/**
 * The manufacturing hand-off as agent tools: cut_list, nest_sheets,
 * frame_cut_list, print_check, instructions_pdf. Read-only on the document
 * (they never change it); the ones that write files take a path or folder,
 * and `dry_run: true` does all the work and reports what would be written
 * without writing anything. Arguments are validated against the schemas below
 * before anything runs, like every other tool (engine.ts runTool).
 *
 * The host gives the tools the document as the rebuild sees it; the app and
 * the MCP server each supply one.
 */
import type { ToolDef, ToolResult } from "../engine";
import type { JsonSchema } from "../schema";
import { cutList, type CutListOptions, type ManufactureDoc } from "./flat";
import { cutCsv, jobFiles, type OutFile } from "./files";
import { frameCutList } from "./frames";
import { instructionsPdf } from "./instructionsPdf";
import { buildSteps } from "./instructions";
import { nestSheets, type NestSheetsOptions } from "./nestSheets";
import { PRINTERS, printCheck, printSummary, FILAMENTS, type PrintOptions } from "./print";
import { pct } from "./nestSheets";
import { estimateCosts, PROCESSES, type QuoteOptions } from "./quote";
import { preflightDoc, type CutProcess } from "./preflight";

export interface ManufactureHost {
  /** The document's Components as rebuilt (with meshes) and its assemblies; `poses` also solves the assemblies' mates. */
  load(need?: { poses?: boolean }): Promise<ManufactureDoc>;
  /** Writes a file; returns where it went (the MCP server writes on its machine). */
  writeFile?(path: string, bytes: Uint8Array): string;
  /** Joins a folder and a relative path. */
  join?(dir: string, rel: string): string;
  /** Deflates picture data for the PDF (zlib in Node). */
  deflate?: (b: Uint8Array) => Uint8Array;
  /** Fixed in tests. */
  now?(): Date;
}

const o = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const num = (description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "number", description, ...extra });
const str = (description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "string", minLength: 1, description, ...extra });
const list = (description: string): JsonSchema => ({ type: "array", items: { type: "string", minLength: 1 }, description });

const SELECT: Record<string, JsonSchema> = {
  studio: str("Only this Component (tab id or name); default every Component"),
  parts: list("Only these parts (id, name, or \"<studio>/<part>\"); default all"),
};
const FLAT: Record<string, JsonSchema> = {
  projection: { type: "boolean", description: "Use the projected outline of thin plates that are not sheet metal (default true; always with a warning)" },
  thin_max: num("Plates up to this thick (mm) count as thin (default 12)", { exclusiveMinimum: 0 }),
};
const DRY: JsonSchema = { type: "boolean", description: "Do everything but write: report what would be written (default false)" };

const csvPath = (host: ManufactureHost, path: unknown, csv: string, dry: boolean): Record<string, unknown> => {
  if (typeof path !== "string") return {};
  if (dry) return { would_write: path, bytes: csv.length };
  if (!host.writeFile) return { error: "This host cannot write files; use the csv text." };
  return { written: host.writeFile(path, new TextEncoder().encode(csv)) };
};

const fileList = (files: OutFile[]) => files.map((f) => ({ path: f.path, bytes: f.text.length, about: f.about }));

export function manufactureTools(host: ManufactureHost): ToolDef[] {
  return [
    {
      name: "cut_list",
      description:
        "The cut list of the document's flat parts: one row per distinct flat (material, thickness, quantity, length × width, area, holes, bends, mass) from sheet-metal flat patterns, and, with a warning that it is a projection and not a flat pattern, from thin plates that are not sheet metal. Quantities come from the assemblies (a part placed twice is two pieces; a part no assembly places counts once and says so). Frame members are not here: frame_cut_list. CSV text of the list; path writes it. Millimetres.",
      parameters: o({ ...SELECT, ...FLAT, path: str("Write the cut-list CSV to this file"), dry_run: DRY }),
      async run(args): Promise<ToolResult> {
        const doc = await host.load();
        const r = cutList(doc, args as CutListOptions);
        const csv = cutCsv(r.rows);
        const out = csvPath(host, args.path, csv, args.dry_run === true);
        if ("error" in out) return { ok: false, error: String(out.error) };
        return {
          ok: true, rows: r.rows, totals: r.totals, csv, ...out,
          ...(r.skipped.length ? { skipped: r.skipped } : {}), ...(r.warnings.length ? { warnings: [...new Set(r.warnings)] } : {}),
          ...(args.dry_run === true ? { dry_run: true } : {}),
        };
      },
    },
    {
      name: "nest_sheets",
      description:
        "Nest the cut list's flat parts on stock sheets (greedy bottom-left, polygon-exact, 90° rotations unless the part has a grain direction, small parts inside larger parts' cut-outs), one material and thickness per sheet, and report the sheet count and the utilisation of each sheet. With dir, writes one DXF per nested sheet (mm; layers SHEET, CUT_INNER holes first, CUT_OUTER, BEND_UP/BEND_DOWN, LABEL), one DXF per part for hand cutting, cut-list.csv and manifest.json (sheets, placements, parts, files, warnings). Sheet-metal parts nest from their flat patterns; projected plates carry a warning. Parts that fit no sheet are reported as unplaced, never dropped. dry_run lists the files that would be written.",
      parameters: o({
        ...SELECT, ...FLAT,
        sheet: { type: "array", items: { type: "number", exclusiveMinimum: 0 }, minItems: 2, maxItems: 2, description: "Stock sheet [width, height] in mm; default [1220, 2440] (4 × 8 ft)" },
        stock: { type: "array", description: "Sheets for particular materials or thicknesses, first match wins; `sheet` for the rest", items: o({ material: str("Material name, as in the cut list"), thickness: num("Thickness in mm (±0.01)", { exclusiveMinimum: 0 }), width: num("mm", { exclusiveMinimum: 0 }), height: num("mm", { exclusiveMinimum: 0 }) }, ["width", "height"]) },
        margin: num("Clear border on every sheet, mm (default 5)", { minimum: 0 }),
        spacing: num("Least gap between parts, mm (default the thicker of 3 mm and the material)", { minimum: 0 }),
        rotate: { type: "boolean", description: "Turn parts in 90° steps (default true)" },
        part_in_part: { type: "boolean", description: "Nest small parts inside larger parts' cut-outs (default true)" },
        max_sheets: { type: "integer", minimum: 1, description: "Most sheets per material and thickness; the rest is reported unplaced" },
        layers: { type: "string", enum: ["kind", "part"], description: "DXF layers by kind of contour (default) or per part (<PART>_CUT_OUTER…)" },
        dir: str("Folder to write the files to (created)"),
        dry_run: DRY,
      }),
      async run(args): Promise<ToolResult> {
        const doc = await host.load();
        const { layers, dir, dry_run, ...opts } = args as NestSheetsOptions & { layers?: "kind" | "part"; dir?: string; dry_run?: boolean };
        const r = nestSheets(doc, opts);
        const files = jobFiles(r, { layers, document: doc.name, generated: (host.now?.() ?? new Date()).toISOString() });
        const base: ToolResult = {
          ok: true,
          totals: { sheets: r.totals.sheets, pieces: r.totals.pieces, utilisation: pct(r.totals.utilisation), parts: r.cut.totals },
          sheets: r.sheets.map((s) => ({ sheet: s.label, material: s.material, thickness_mm: s.thickness, size_mm: [s.width, s.height], parts: s.placements.length, utilisation: pct(s.utilisation), file: files.find((f) => f.path.includes(`_${s.label}.dxf`))?.path })),
          groups: r.groups.map((g) => ({ material: g.material, thickness_mm: g.thickness, sheet_mm: g.sheet, sheets: g.sheets, pieces: g.pieces, utilisation: pct(g.utilisation) })),
          ...(r.unplaced.length ? { unplaced: r.unplaced } : {}),
          ...(r.cut.skipped.length ? { skipped: r.cut.skipped } : {}),
          warnings: [...new Set(r.warnings)],
          files: fileList(files),
        };
        if (dir == null) return { ...base, note: "Nothing was written: pass dir to write the files." };
        const join = host.join ?? ((d: string, rel: string) => `${d.replace(/\/+$/, "")}/${rel}`);
        if (dry_run) return { ...base, dry_run: true, would_write: files.map((f) => join(dir, f.path)) };
        if (!host.writeFile) return { ok: false, error: "This host cannot write files." };
        const written = files.map((f) => host.writeFile!(join(dir, f.path), new TextEncoder().encode(f.text)));
        return { ...base, written };
      },
    },
    {
      name: "frame_cut_list",
      description:
        "The cut list of the extrusion frame members the Frame and weldment features made: profile, cut length (tip to tip), the angle at each end, quantity, material and mass, end caps and gussets as plates, and stock length per profile. With stock_length it plans the cuts on bars (first fit decreasing, with the saw kerf) and gives bars to buy and waste. Hardware counts are given only when the features record them (they do not today: hardware.recorded says so); assembly_hardware counts the fasteners the assemblies place, by size and type. CSV text; path writes it.",
      parameters: o({ studio: SELECT.studio, stock_length: num("Stock bar length to plan cuts on, mm", { exclusiveMinimum: 0 }), kerf: num("Saw kerf per cut, mm (default 3; with stock_length)", { minimum: 0 }), path: str("Write the cut-list CSV to this file"), dry_run: DRY }),
      async run(args): Promise<ToolResult> {
        const doc = await host.load();
        const r = frameCutList(doc, args as { studio?: string; stock_length?: number; kerf?: number });
        const out = csvPath(host, args.path, r.csv, args.dry_run === true);
        if ("error" in out) return { ok: false, error: String(out.error) };
        return { ok: true, ...r, ...out, ...(args.dry_run === true ? { dry_run: true } : {}) };
      },
    },
    {
      name: "print_check",
      description:
        `Check bodies for 3D printing on a printer: whether each fits the bed (any turn about the vertical, so a long bar can lie on the diagonal), the suggested orientation (the fitting one with the smallest overhang, then the lowest; the part's up direction and the turn), the share of its surface that overhangs past the limit angle, the face area on the bed, and a mass estimate from volume, infill percentage, perimeters and the filament's density. Flags bodies that do not fit and parts whose overhang is above the threshold. Presets: ${PRINTERS.map((p) => `${p.id} (${p.name}, ${p.bed.join("×")} mm)`).join("; ")}; bed and nozzle override them. Filaments: ${Object.keys(FILAMENTS).join(", ")}. Read-only.`,
      parameters: o({
        ...SELECT,
        printer: { type: "string", enum: PRINTERS.map((p) => p.id), description: "Printer preset (default mk4)" },
        bed: { type: "array", items: { type: "number", exclusiveMinimum: 0 }, minItems: 3, maxItems: 3, description: "Bed [x, y, z] in mm; overrides the preset" },
        nozzle: num("Nozzle diameter in mm; overrides the preset", { exclusiveMinimum: 0 }),
        infill: num("Infill, percent (default 20)", { minimum: 0, maximum: 100 }),
        perimeters: { type: "integer", minimum: 1, maximum: 20, description: "Perimeters (default 2)" },
        material: { type: "string", enum: Object.keys(FILAMENTS), description: "Filament (default PLA, or the part's own material when it is one)" },
        overhang_angle: num("Overhang limit from vertical, degrees (default 45)", { exclusiveMinimum: 0, maximum: 89 }),
        max_overhang_pct: num("Flag a part when more than this percent of its surface overhangs (default 5)", { minimum: 0, maximum: 100 }),
        bed_margin: num("Clear border on the bed, mm (default 0)", { minimum: 0 }),
      }),
      async run(args): Promise<ToolResult> {
        const doc = await host.load();
        const r = printCheck(doc, args as PrintOptions);
        return { ok: true, ...r, summary: printSummary(r) };
      },
    },
    {
      name: "instructions_pdf",
      description:
        "Step-by-step assembly instructions from an assembly's explode steps, as a PDF with one page per step: the exploded state (the parts this step moves in colour with an arrow, those already in place in grey), what moves with names and quantities, and the fasteners involved (those that move, and those joined to a part that does). By default the steps run backwards, as the assembly is built; direction disassemble follows the explode steps in order. Pictures are drawn by a built-in renderer, the same in the app and here. path writes the PDF; dry_run builds the step list without drawing or writing. Needs the assembly's explode steps (add_explode_step).",
      parameters: o({
        assembly: str("Assembly tab (id or name); default the first"),
        direction: { type: "string", enum: ["assemble", "disassemble"], description: "Default assemble (the explode steps backwards)" },
        title: str("Title on every page; default the document's name"),
        azimuth: num("Camera azimuth in degrees (default −35)"),
        elevation: num("Camera elevation in degrees (default 28)", { minimum: -89, maximum: 89 }),
        path: str("Write the PDF to this file"),
        dry_run: DRY,
      }),
      async run(args): Promise<ToolResult> {
        const doc = await host.load({ poses: true });
        const { path, dry_run, ...opts } = args as { path?: string; dry_run?: boolean; assembly?: string; direction?: "assemble" | "disassemble"; title?: string; azimuth?: number; elevation?: number };
        const stepsOf = (p: Exclude<ReturnType<typeof buildSteps>, { error: string }>) => p.steps.map((s) => ({ step: s.number, title: s.title, motion: s.motion, parts: s.parts.map((x) => `${x.quantity} × ${x.name}`), fasteners: s.fasteners.map((x) => `${x.quantity} × ${x.name}${x.via === "mated" ? " (joined)" : ""}`), notes: s.notes }));
        if (dry_run) {
          const p = buildSteps(doc, opts);
          if ("error" in p) return { ok: false, error: p.error };
          return { ok: true, dry_run: true, assembly: p.assembly.name, pages: p.steps.length, steps: stepsOf(p), warnings: p.warnings, ...(path ? { would_write: path } : {}) };
        }
        const r = instructionsPdf(doc, { ...opts, deflate: host.deflate, date: (host.now?.() ?? new Date()).toISOString().slice(0, 10) });
        if ("error" in r) return { ok: false, error: r.error };
        const base = { ok: true, assembly: r.plan.assembly.name, direction: r.plan.direction, pages: r.pages, steps: stepsOf(r.plan), warnings: r.warnings, bytes: r.pdf.length };
        if (path == null) return { ...base, note: "Nothing was written: pass path to write the PDF." };
        if (!host.writeFile) return { ok: false, error: "This host cannot write files." };
        return { ...base, written: host.writeFile(path, r.pdf) };
      },
    },
    {
      name: "cut_preflight",
      description:
        "Check the flat parts the way a laser, waterjet or plasma shop checks an uploaded DXF before accepting it: every contour closed, holes no smaller than the process cuts cleanly for the material and thickness (smaller ones are drilled afterwards), webs between cut-outs and to the edge at least the material thickness, parts small enough to tip through the slats (ask for tabs), parts that fit the sheet. Each finding says where (flat mm) and what to do; the thresholds used are listed.",
      parameters: o({
        ...SELECT, ...FLAT,
        process: { type: "string", enum: ["laser", "waterjet", "plasma"], description: "Default laser" },
        sheet: { type: "array", items: { type: "number", exclusiveMinimum: 0 }, minItems: 2, maxItems: 2, description: "Stock sheet [width, height] mm to check the parts fit" },
      }),
      async run(args): Promise<ToolResult> {
        const doc = await host.load();
        const { process, ...opts } = args as CutListOptions & { process?: CutProcess; sheet?: [number, number] };
        const r = preflightDoc(doc, process ?? "laser", opts);
        if (!r.parts.length) return { ok: false, error: "No flat parts to check: the document has no sheet-metal parts or thin plates.", skipped: r.skipped };
        return { ok: true, summary: `${r.totals.ready} of ${r.totals.parts} part(s) ready for ${r.process}; ${r.totals.errors} error(s), ${r.totals.warnings} warning(s)`, ...r };
      },
    },
    {
      name: "estimate_cost",
      description:
        "Instant cost and lead-time estimate for every part (or some), per process, at several quantities, like an online quoting service: sheet parts cut by laser, waterjet or plasma (cut length and pierces at a speed for the material and thickness, bends on a brake), solids milled (stock box, removal and finishing rates, one setup per direction the holes face, CAM programming once) or printed (FDM for PLA/PETG/ABS/TPU, SLS for nylon). Each part says what drives its cost; totals price whole builds with the quantities the assemblies place. Every rate is listed and can be overridden (rates); compare processes with process or processes. An estimate for comparing options, not a supplier's price.",
      parameters: o({
        ...SELECT,
        quantities: { type: "array", items: { type: "integer", minimum: 1, maximum: 100000 }, maxItems: 8, description: "Quantities to price (default [1, 10, 100])" },
        builds: { type: "integer", minimum: 1, description: "Builds of the product the totals assume per quantity (default 1)" },
        process: { type: "string", enum: [...PROCESSES], description: "One process for every part (default chosen per part)" },
        processes: { type: "object", additionalProperties: { type: "string", enum: [...PROCESSES] }, description: "Process per part: part id or name → process" },
        materials: { type: "object", additionalProperties: { type: "string" }, description: "Price a part in another material: part id or name → material" },
        rates: {
          type: "object",
          description: "Override any rate: currency, machine_per_h {process: rate}, setup_h {process: hours}, cam_programming_h, material_per_kg {aluminium, steel, stainless, titanium, copper, plastic, nylon, wood, other}, sheet_yield (0–1), brake_min_per_bend, brake_setup_h, brake_per_h, margin_pct, shop_hours_per_day",
        },
      }),
      async run(args): Promise<ToolResult> {
        const doc = await host.load();
        const r = estimateCosts(doc, args as QuoteOptions);
        if (!r.rows.length) return { ok: false, error: r.warnings[0] ?? "No parts to price.", skipped: r.skipped };
        const cheapest = r.rows.map((x) => `${x.part}: ${x.process} ${r.currency} ${x.breaks[0].unit} at ${x.breaks[0].quantity}`).slice(0, 12);
        return { ok: true, summary: `${r.rows.length} part(s) priced; ${r.totals.map((t) => `${t.builds} build(s) ${r.currency} ${t.cost} in ${t.lead_days} days`).join(", ")}`, parts: cheapest, ...r };
      },
    },
  ];
}

export const MANUFACTURE_TOOL_NAMES = ["cut_list", "nest_sheets", "frame_cut_list", "print_check", "instructions_pdf", "cut_preflight", "estimate_cost"] as const;
