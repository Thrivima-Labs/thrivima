/**
 * R8-A: thread and hole standards for agents. `lookup_thread` and
 * `list_hole_sizes` read gc-core's tables through the same WASM functions the
 * Hole dialog uses (crates/gc-core/src/standards/api.rs), so an agent gets the
 * rows, drills, classes and error messages the user sees; `get_hole_callouts`
 * lists every hole's callout and every thread's note from the rebuild.
 */
import type { ToolDef, ToolResult } from "./engine";
import type { JsonSchema } from "./schema";
import type { Document, RegenView } from "./types";

/** gc-core `standards::api` (gc-wasm-drawing `standards_*`). */
export interface StandardsKernel {
  lookupThread(designation: string, standard: string): Record<string, unknown>;
  listSizes(filter: Record<string, unknown>): { count: number; rows: Record<string, unknown>[] };
  resolveHole(request: Record<string, unknown>, depth: number | null, through: boolean): Record<string, unknown>;
  catalog(): Record<string, unknown>;
}

export interface HoleToolsHost {
  doc(): Document;
  regenTab(tab: string, configuration?: string | null): Promise<RegenView | null>;
  /** The standards module (loaded on first use). */
  standards?(): Promise<StandardsKernel>;
}

export const NEEDS_STANDARDS = "The thread and hole tables are not loaded in this session.";

const str = (description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "string", description, ...extra });
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });

/** Wrap the WASM functions (JSON strings in, JSON strings out). */
export function standardsKernel(m: {
  standards_lookup_thread(designation: string, standard: string): string;
  standards_list_sizes(filter: string): string;
  standards_resolve_hole(request: string, depth: number, through: boolean): string;
  standards_catalog(): string;
}): StandardsKernel {
  return {
    lookupThread: (d, s) => JSON.parse(m.standards_lookup_thread(d, s)),
    listSizes: (f) => JSON.parse(m.standards_list_sizes(JSON.stringify(f ?? {}))),
    resolveHole: (r, depth, through) => JSON.parse(m.standards_resolve_hole(JSON.stringify(r), depth ?? -1, through)),
    catalog: () => JSON.parse(m.standards_catalog()),
  };
}

const STANDARD = str("Hole standard: iso, ansi_inch, bsp, npt, ba or bsf", { enum: ["iso", "ansi_inch", "bsp", "npt", "ba", "bsf"] });

export function holeTools(host: HoleToolsHost): ToolDef[] {
  const kernel = async (): Promise<StandardsKernel | null> => (host.standards ? await host.standards().catch(() => null) : null);
  return [
    {
      name: "lookup_thread",
      description:
        "Look up a thread designation in the standards tables (ISO 261/262 + ISO 965 metric coarse and fine M1–M64, ASME B1.1 UNC/UNF/UNEF #0–1-1/2, ISO 228-1 G, ISO 7-1 R/Rc/Rp, ASME B1.20.1 NPT and B1.20.3 NPTF): canonical designation, family, major/minor diameters, pitch and TPI, flank angle, taper, hand, class (validated) and default classes, tap drill (with its drill name) and the thread-forming drill, clearance holes (close/normal/loose), head sizes per fastener (ISO 4762, ISO 7380, ISO 10642, ISO 4032, ASME B18.3), taper engagement lengths, and the hole_standard/hole_size to pass to add_hole. Accepts M8, M8x1, M8x1.25-6H, M8x1-6g LH, 1/4-20 UNC 2B, 1/4-28 UNF-2A, #10-32, G1/4, R1/4, Rc1/4, NPT 1/8, 1/8-27 NPT, NPTF 1/4. A size the tables do not cover comes back as an error naming the nearest sizes (the same message add_hole and add_thread give).",
      parameters: obj({ designation: str("The thread, e.g. M8x1.25-6H or 1/4-20 UNC"), standard: { ...STANDARD, description: "Read a bare size in this hole standard (1/8 with npt is 1/8-27 NPT); optional" } }, ["designation"]),
      async run(a): Promise<ToolResult> {
        const k = await kernel();
        if (!k) return { ok: false, error: NEEDS_STANDARDS };
        const r = k.lookupThread(String(a.designation ?? ""), a.standard ? String(a.standard) : "");
        if (!r.ok) return { ok: false, error: String(r.error), nearest: r.nearest ?? [] };
        return { ok: true, ...r };
      },
    },
    {
      name: "list_hole_sizes",
      description:
        "List standard hole sizes from Thrivima's fastener & thread tables: by hole standard (iso, ansi_inch, bsp, npt), thread family (iso_metric, unified, bspp, bspt, npt, nptf), series (coarse, fine, UNC, UNF, UNEF, G, Rc, Rp, R, NPT, NPTF) and fastener (iso4762, iso7380, iso10642, iso4032, asme_shcs, asme_flat82: only sizes whose head that table covers). Each row has the designation, hole_size (what add_hole's size takes), diameters, pitch, tap and forming drills, clearance holes, classes and head sizes. Also returns the fasteners and the standards.",
      parameters: obj({
        standard: STANDARD,
        family: str("Thread family", { enum: ["iso_metric", "unified", "bspp", "bspt", "npt", "nptf", "ba", "bsf", "me_tpi"] }),
        series: str("Series, e.g. coarse, fine, UNC, UNF, UNEF, NPT"),
        fastener: str("Only sizes with a head for this fastener", { enum: ["iso4762", "iso7380", "iso10642", "iso4032", "asme_shcs", "asme_flat82"] }),
        compact: { type: "boolean", description: "Only designation, hole_size, major, pitch, tap_drill and clearance per row (default true when more than 40 rows)" },
      }),
      async run(a): Promise<ToolResult> {
        const k = await kernel();
        if (!k) return { ok: false, error: NEEDS_STANDARDS };
        const filter: Record<string, unknown> = {};
        for (const key of ["standard", "family", "series", "fastener"]) if (a[key]) filter[key] = String(a[key]);
        const out = k.listSizes(filter);
        const compact = a.compact === undefined ? out.count > 40 : a.compact === true;
        const rows = compact ? out.rows.map((r) => ({ designation: r.designation, hole_size: r.hole_size, major: r.major, pitch: r.pitch, tap_drill: r.tap_drill, tap_drill_label: r.tap_drill_label, clearance: r.clearance })) : out.rows;
        const cat = k.catalog();
        return { ok: true, count: out.count, rows, fasteners: cat.fasteners, ...(compact ? { note: "compact rows: lookup_thread gives a row in full" } : {}) };
      },
    },
    {
      name: "get_hole_callouts",
      description:
        "Every hole's callout in a Component, as its Hole feature wrote it (ISO 129-1 / ISO 15786 symbols ⌀ ⌴ ⌵ ↧, one line per row and on one line): feature, location, axis, part (hole series segments), thread as written, drill diameter; plus every cosmetic thread's note (M6x1-6H ↧ 10), including the ones tapped holes register. Drawings and STEP PMI notes use the same text.",
      parameters: obj({ tab: str("Component id or name; default the current one") }),
      async run(a): Promise<ToolResult> {
        const doc = host.doc();
        const tabs = Object.values(doc.tabs).filter((t) => t.kind.type === "part_studio");
        const want = a.tab ? String(a.tab) : null;
        const tab = want ? tabs.find((t) => t.id === want || t.name === want) : tabs[0];
        if (!tab) return { ok: false, error: want ? `No Component ${JSON.stringify(want)}: ${tabs.map((t) => t.name).join(", ")}` : "This document has no Component." };
        const rg = await host.regenTab(tab.id).catch(() => null);
        if (!rg) return { ok: false, error: "Hole callouts come from the rebuild, which needs a GraphiCAD server (its geometry kernel)." };
        const names = tab.kind.type === "part_studio" ? tab.kind.features : {};
        const holes = (rg.holes ?? []).map((h) => ({
          feature: h.feature,
          feature_name: names[h.feature]?.name ?? h.feature,
          callout: h.callout,
          lines: h.callout_lines ?? (h.callout ? [h.callout] : []),
          point: h.point,
          axis: h.axis,
          ...(h.body ? { part: h.body } : {}),
          ...(h.thread ? { thread: h.thread } : {}),
          ...(h.drill != null ? { drill: h.drill } : {}),
        }));
        const threads = (rg.threads ?? []).map((t) => ({ feature: t.feature, feature_name: names[t.feature]?.name ?? t.feature, part: t.body, face: t.face, note: t.note, designation: t.designation, class: t.class, internal: t.internal, length: t.length }));
        const warnings = Object.entries(rg.features ?? {})
          .filter(([id, s]) => names[id]?.kind === "hole" && s.status !== "ok" && s.message)
          .map(([id, s]) => ({ feature: id, feature_name: names[id]?.name ?? id, status: s.status, message: s.message }));
        // Plain round cuts carry no callout of their own: say where they do show, so a caller does not stop here.
        const note = holes.length ? undefined : "Only holes made with the Hole feature are listed here. Plain round cuts (an extrude cut, sheet metal, an imported part) still get callouts and rows in a drawing: add_hole_table and auto_dimension find them in the view; find_faces lists their cylindrical faces.";
        return { ok: true, tab: tab.id, holes, threads, ...(warnings.length ? { warnings } : {}), ...(note ? { note } : {}) };
      },
    },
  ];
}
