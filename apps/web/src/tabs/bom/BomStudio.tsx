/**
 * Bill of materials: generated live from an assembly, with part properties
 * edited in place and stable item numbers.
 *
 * The table is an ARIA grid (plan 4.9 task 14; keys in grid.ts): one cell at
 * a time is in the tab order, the arrows, Tab, Home, End and the page keys
 * move, Enter, F2 or typing edits in place, Esc puts the value back, Space
 * toggles or opens, Delete clears. The header row is part of the grid, so
 * sorting and the column menu work from the keyboard too. Numbers are
 * right-aligned in tabular figures, costs read as money in the BOM's
 * currency, and a part's mass is its volume times its material's density
 * unless one is entered (marked with a glyph and words, not colour alone).
 *
 * A part's name and material belong to the part (its Component's
 * `collections.parts`, S2's partProps.ts), so editing them here writes them
 * there and the Parts list, the Assembly and drawings agree. Part number,
 * description, vendor, cost, mass and Purchased are BOM properties.
 *
 * Standard hardware (F30): a part whose name is a fastener's ("Pan Head Screw
 * DIN EN ISO 7045 - M3 x 6 …", hardware.ts) or that is marked as hardware is
 * typed Hardware (a Type column, a bolt glyph and words in the Name cell),
 * named by its standard description unless the user names it, and purchased
 * unless unticked. The `hardware` BOM property marks a part either way.
 */
import { phrase } from "../../i18n";
import {
  ArrowDown, ArrowDownNarrowWide, ArrowUp, ArrowUpDown, ArrowUpNarrowWide, Bolt, Boxes, Calculator, ChevronRight, Layers, ClipboardCopy, Coins, Columns3, Eye, EyeOff, Hash, ListRestart,
  Factory, Package, PackageCheck, Pencil, PencilLine, Redo2, RotateCcw, Shapes, Undo2,
} from "lucide-react";
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { DocSession } from "../../doc/session";
import { orderedTabs, type Document as CadDocument, type Op, type PartStudio } from "../../doc/types";
import { local } from "../../kernel/local";
import { openHelp } from "../../learn/help";
import { renamePartOp } from "../../partstudio/partNames";
import { partsMap, PARTS_COLLECTION, serializePartProps, withMaterial } from "../../partstudio/partProps";
import { serverRegen } from "../../partstudio/serverRegen";
import { useRoute } from "../../shell/router";
import { newTab } from "../../shell/tabs";
import {
  Badge, Checkbox, contextMenuItems, decodeSegment, EmptyState, friendlyError, IconButton, Input, openContextMenuAt, plural, Select, standardItems, StatusBar, StatusItem, StudioLayout, Table, Toolbar,
  useCommands, type Command, type MenuItem, type ToolbarGroup,
} from "../../ui";
import { AssemblyTab as AssemblyGlyph, BomTab as BomGlyph } from "../../ui/icons/cad/core";
import { BOM_COLUMNS, buildBom, MATERIALS, massEntered, massOf, partMaterial, splitPartKey, type Bom, type BomFilter, type BomSettings } from "../bomData";
import { download, MIME, safeFileName, useExportCommands } from "../exports";
import { CutListSection } from "./CutListSection";
import { rollupParts } from "./dfmRollupData";

// R7-I: the manufacturability roll-up loads when first asked for.
const DfmRollup = lazy(() => import("./DfmRollup"));
import { HARDWARE_PROP } from "../hardware";
import { copyText } from "../menus";
import { offWhen } from "../offWhen";
import { CURRENCIES, currencySymbol, DEFAULT_CURRENCY, formatMoney, massText, parseMass, parseNumber } from "./format";
import { afterCommit, gridKey, type GridSize } from "./grid";
import { nextSort, sortLines, type BomSort } from "./sort";
import { linkedNeeded, partConfigsUsed, visibleLines } from "./structure";
import { linkedDocument } from "../assembly/crossDoc";
import { bomJson } from "@graphicad/ai-core/src/bom";
import { linkedDocKey } from "@graphicad/ai-core/src/bomRows";
import { useAgentSurfacePanel } from "../../ai/AssistantPanel";
import { bomSurface, type BomSurfaceHost } from "../../ai/agent/bom/surface";
import { VoiceLauncher } from "../../ai/voice/VoiceLauncher";
import "./bom.css";

const TEXT_CELLS = new Set(["part_number", "name", "description", "vendor"]);
const NUMBER_CELLS = new Set(["cost", "mass"]);
const COLUMN_LABEL: Record<string, string> = Object.fromEntries(BOM_COLUMNS.map((c) => [c.key, c.label ?? "Item"]));
const READ_ONLY = "You can view this document but not change it.";
const STRUCTURED = "Sorting would break up the structure. Switch View to Flattened to sort.";
/** Why a read-only cell cannot be typed in, said in the status bar when someone tries. */
const COMPUTED_CELL: Record<string, string> = {
  item: "Item numbers are given by the BOM and stay with each part.",
  qty: "Quantities are counted from the assembly's instances.",
  ext_cost: "Extended cost is quantity × unit cost.",
};

export interface BomTabProps {
  session: DocSession;
  tabId: string;
}

type Line = Bom["lines"][number];
type CellKind = "text" | "money" | "mass" | "material" | "toggle" | "type" | "computed";
const isNumeric = (key: string, numeric: boolean) => numeric || NUMBER_CELLS.has(key) || key === "ext_cost";
const cellKind = (key: string): CellKind =>
  TEXT_CELLS.has(key) ? "text" : key === "cost" ? "money" : key === "mass" ? "mass" : key === "material" ? "material" : key === "purchased" ? "toggle" : key === "type" ? "type" : "computed";
/** Whether a line is hardware, as the BOM decided it (by name or by the `hardware` property). */
const isHardwareLine = (l: Line) => l.kind === "part" && l.properties?.type === "Hardware";
/** The Show control's choices, and what an empty table says for each. */
const FILTERS: { value: BomFilter; label: string; none: string; why: string }[] = [
  { value: "all", label: "All parts", none: "", why: "" },
  { value: "purchased", label: "Purchased", none: "purchased parts", why: "is marked as purchased" },
  { value: "manufactured", label: "Made in-house", none: "made in-house parts", why: "is made in-house" },
  { value: "hardware", label: "Hardware only", none: "hardware", why: "is hardware such as screws, nuts or spacers. Mark a part as hardware from its row's menu" },
  { value: "parts", label: "Parts without hardware", none: "parts other than hardware", why: "is a made part: every part is hardware" },
];

export function BomStudio({ session, tabId }: BomTabProps) {
  const [, force] = useState(0);
  useEffect(() => session.subscribe(() => force((n) => n + 1)), [session]);
  const doc = session.doc();
  const tab = doc.tabs[tabId];
  const data = (tab?.kind as { collections?: Record<string, Record<string, unknown>> })?.collections ?? {};
  const settings = (data.settings?.main ?? {}) as BomSettings;
  const props = (data.properties ?? {}) as Record<string, Record<string, unknown>>;
  const readOnly = session.role() === "viewer" || session.role() === "commenter";
  const roReason = readOnly ? READ_ONLY : null;
  const tabs = orderedTabs(doc);
  const assemblies = tabs.filter((t) => t.kind.type === "assembly");
  const asmId = settings.assembly ?? assemblies[0]?.id;
  const asm = asmId ? doc.tabs[asmId] : undefined;
  const instances = Object.values(((asm?.kind as { collections?: Record<string, Record<string, { id: string; name: string; source: { tab: string; part: string }; suppressed: boolean }>> })?.collections?.instances) ?? {});
  const currency = settings.currency ?? DEFAULT_CURRENCY;
  const [route, go] = useRoute();
  const docId = route[0] === "d" ? route[1] : null;
  const branch = route[0] === "d" && route[2] ? decodeSegment(route[2]) : "main";
  const hintId = useId();

  const apply = (ops: Op[]) => !readOnly && ops.length > 0 && session.apply(ops.length === 1 ? ops[0] : { op: "batch", ops });
  const entryOp = (collection: string, id: string, value: unknown): Op => ({ op: "set_entry", tab: tabId, collection, id, value } as Op);
  const setSettings = (patch: Partial<BomSettings>) => apply([entryOp("settings", "main", { ...settings, ...patch })]);
  const propOp = (key: string, patch: Record<string, unknown>) => entryOp("properties", key, { ...(props[key] ?? {}), ...patch });
  const setProp = (key: string, patch: Record<string, unknown>) => apply([propOp(key, patch)]);
  /** The part's own Component, when the line is a part of one. */
  const studioOf = (key: string) => {
    const parsed = splitPartKey(key);
    if (parsed.linked || parsed.path || !parsed.tab) return null;
    const ps = doc.tabs[parsed.tab];
    return ps?.kind.type === "part_studio" ? { tab: parsed.tab, part: parsed.part, ps: ps.kind as PartStudio } : null;
  };
  /** Material belongs to the part: one undoable step writes it there and drops a BOM-only material. */
  const setMaterial = (key: string, material: string) => {
    const s = studioOf(key);
    if (!s) return setProp(key, { material });
    const value = serializePartProps(withMaterial(partsMap(s.ps)[s.part] ?? {}, material || undefined));
    const base = key.split("@")[0];
    apply([
      { op: "set_entry", tab: s.tab, collection: PARTS_COLLECTION, id: s.part, value } as Op,
      ...(props[base]?.material ? [propOp(base, { material: null })] : []),
    ]);
  };
  /**
   * So does the name, except for a configuration's line, whose name is the
   * BOM's, and hardware's: its file name is what says it is a screw, so a name
   * typed here is the BOM's and clearing it brings back the standard one.
   */
  const setName = (key: string, name: string, hardware = false) => {
    const s = studioOf(key);
    if (!s || hardware || splitPartKey(key).configuration) return setProp(key, { name: name || null });
    const op = renamePartOp(s.ps, s.tab, s.part, name);
    apply([...(op ? [op] : []), ...(props[key]?.name != null ? [propOp(key, { name: null })] : [])]);
  };

  // ---------------------------------------------------------------- volumes, for mass = volume × density
  const [volumes, setVolumes] = useState<Record<string, number>>({});
  const [volumeNote, setVolumeNote] = useState<string | null>(null);
  const [fileColors, setFileColors] = useState<Record<string, number[]>>({});
  // The (Component, configuration) pairs of every part, its own sub-assemblies' included.
  const sourceConfigs = asmId ? partConfigsUsed(doc, asmId) : [];
  const sourceKey = JSON.stringify([sourceConfigs.map(({ tab: t, configuration: cfg }) => [t, cfg, doc.tabs[t]?.kind]), doc.variables]);
  useEffect(() => {
    if (!docId || !sourceConfigs.length) {
      setVolumes({});
      setFileColors({});
      setVolumeNote(null);
      return;
    }
    let alive = true;
    const regen = serverRegen(docId, branch);
    const nextVolumes: Record<string, number> = {};
    const nextColors: Record<string, number[]> = {};
    let offline = false;
    let failed = false;
    void Promise.all(
      sourceConfigs.map(({ tab: t, configuration: cfg }) =>
        // Volumes and colours only: no mesh is drawn here.
        regen.regen(session.doc(), t, null, cfg, { meshQuality: "draft" }).then((r) => {
          if (!alive) return;
          if (r.offline) {
            offline = true;
            return;
          }
          for (const b of r.bodies) {
            if (b.mass?.volume) nextVolumes[cfg ? `${t}:${b.id}@${cfg}` : `${t}:${b.id}`] = b.mass.volume;
            if (!cfg && b.color) nextColors[`${t}:${b.id}`] = b.color.slice(0, 3);
          }
        }).catch(() => {
          failed = true;
        }),
      ),
    ).then(() => {
      if (!alive) return;
      setVolumes(nextVolumes);
      setFileColors(nextColors);
      setVolumeNote(
        offline
          ? "Masses are not computed: this server has no geometry kernel. Type them in."
          : failed
            ? "Masses could not be computed: a Component did not rebuild."
            : null,
      );
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, branch, sourceKey]);
  const propsFor = (key: string): Record<string, unknown> | undefined => {
    const base = key.includes("@") ? key.slice(0, key.indexOf("@")) : key;
    return base !== key ? { ...(props[base] ?? {}), ...(props[key] ?? {}) } : props[key];
  };
  const computedMass = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [key, vol] of Object.entries(volumes)) {
      const m = massOf(vol, null, partMaterial(doc, key, propsFor(key)).density);
      if (m != null) out[key] = m;
    }
    return out;
    // Materials live in the BOM's properties and the Components' parts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [volumes, JSON.stringify(props), sourceKey]);

  // Other documents linked sub-assemblies are read from, at their pinned versions (loaded once; a sub-assembly of
  // theirs can link further, so the list is asked again after each load).
  const [linked, setLinked] = useState<Record<string, CadDocument>>({});
  const needed = asmId ? linkedNeeded(doc, asmId, linked) : [];
  const neededKey = needed.map((n) => linkedDocKey(n.document, n.version)).join("|");
  useEffect(() => {
    if (!needed.length) return;
    let alive = true;
    for (const n of needed) {
      linkedDocument(n.document, n.version).then((d) => alive && setLinked((m) => ({ ...m, [linkedDocKey(n.document, n.version)]: d })), () => undefined);
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [neededKey]);
  // Sub-assembly tabs of this document change the BOM too.
  const subTabsKey = JSON.stringify(Object.values(doc.tabs).filter((t) => t.kind.type === "assembly" && t.id !== asmId).map((t) => [t.id, t.name, (t.kind as { collections?: Record<string, unknown> }).collections?.instances ?? null]));
  const bom = useMemo(() => buildBom(doc, tabId, { mass: computedMass }, linked),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [asm, JSON.stringify(instances), JSON.stringify(props), JSON.stringify(settings), computedMass, sourceKey, subTabsKey, linked]);

  // Persist newly assigned item numbers so numbering stays stable, without re-applying right after Undo or clobbering Redo.
  const lastPersistedItems = useRef<string | null>(null);
  useEffect(() => {
    if (!bom || "error" in bom || readOnly) return;
    const canon = (m: Record<string, number>) => JSON.stringify(Object.keys(m).sort().map((k) => [k, m[k]]));
    const next = canon(bom.item_numbers);
    const saved = canon(settings.item_numbers ?? {});
    if (next === saved) {
      lastPersistedItems.current = next;
      return;
    }
    if (lastPersistedItems.current === next || session.canRedo()) return;
    lastPersistedItems.current = next;
    setSettings({ item_numbers: bom.item_numbers });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bom]);

  // ---------------------------------------------------------------- sorting (this view only)
  const [sortState, setSort] = useState<BomSort | null>(null);
  const structured = (settings.view ?? "flattened") === "structured";
  const sort = structured ? null : sortState;
  const sortReason = structured ? STRUCTURED : null;
  const ok = bom && !("error" in bom) ? bom : null;
  const cols = ok?.columns ?? [];
  const colOf = (key: string) => cols.findIndex((c) => c.key === key);
  // Sub-assembly lines open and close in the structured view (open by default; this view only).
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const toggleCollapsed = (path: string) => setCollapsed((c) => {
    const n = new Set(c);
    if (n.has(path)) n.delete(path);
    else n.add(path);
    return n;
  });
  const lines = useMemo(() => (ok && sort ? sortLines(ok.lines, ok.columns.findIndex((c) => c.key === sort.key), sort.dir) : visibleLines(ok?.lines ?? [], structured ? collapsed : new Set())), [ok, sort, structured, collapsed]);
  const hasSubassemblies = !!ok?.lines.some((l) => l.kind === "assembly") || (asmId ? Object.values(doc.tabs).some((t) => t.id === asmId && JSON.stringify((t.kind as { collections?: unknown }).collections ?? {}).includes('"kind":"assembly"')) : false);
  const nameOf = (l: Line) => String(l.cells[colOf("name")] ?? l.key);
  const sortBy = (key: string, dir: 1 | -1 | null) => !sortReason && setSort(dir ? { key, dir } : null);

  // ---------------------------------------------------------------- commands (C4, C6; UX-A, UX-D)
  const csvReason = !assemblies.length
    ? "Add an Assembly tab first: the BOM is generated from it."
    : !bom ? "The BOM is still being built." : "error" in bom ? friendlyError(new Error(bom.error)) : null;
  // Listed by the header Export menu (C6, D-17).
  useExportCommands([
    {
      id: "export.csv", label: "CSV", keywords: ["bom", "spreadsheet", "excel", "bill of materials"], disabledReason: csvReason,
      // Every column the table shows, Purchased included, with the totals row.
      // The table shows mass with its unit in each cell; the CSV has plain numbers, so its header says kg.
      // The structured view keeps its tree: sub-levels numbered under their assembly (1.1, 1.2) and indented.
      run: () => bom && !("error" in bom) && download(new Blob([local.bomCsv({ ...bom, columns: bom.columns.map((c) => (c.key === "mass" ? { ...c, label: "Mass (kg)" } : c)) }, { indent: structured })], { type: MIME.csv }), `${safeFileName(tab?.name ?? "BOM", "BOM")}.csv`),
    },
    {
      id: "export.bomJson", label: "JSON", keywords: ["bom", "json", "structure", "tree", "bill of materials"], disabledReason: csvReason,
      // Sub-assemblies hold their lines (children), with quantities per parent and in total.
      run: () => bom && !("error" in bom) && download(new Blob([bomJson(bom as never, tab?.name ?? "BOM")], { type: MIME.json }), `${safeFileName(tab?.name ?? "BOM", "BOM")}.json`),
    },
  ]);
  const createAssembly = () => {
    const t = newTab("assembly", tabs, local.orderKeyBetween);
    if (session.apply({ op: "create_tab", tab: t }) && docId) go(`d/${docId}/${encodeURIComponent(branch)}/${t.id}`);
  };
  const openAssembly = () => {
    if (asmId && docId) go(`d/${docId}/${encodeURIComponent(branch)}/${asmId}`);
  };
  const hidden = settings.hidden_columns ?? [];
  const toggleColumn = (key: string) => setSettings({ hidden_columns: hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key] });
  const resetMass = (key: string) => setProp(key, { mass: null });
  /** Marks a part as hardware (true), a made part (false) or as its name says (null): one undoable step. */
  const setHardware = (key: string, on: boolean | null) => setProp(key, { [HARDWARE_PROP]: on });
  const lineOf = (key: string) => ok?.lines.find((l) => l.key === key);
  const sortable = BOM_COLUMNS.map((c) => c.key);
  // R7-I: manufacturability of every made part (purchased, library and hardware lines skipped).
  const [dfmOpen, setDfmOpen] = useState(false);
  const rollup = useMemo(() => (ok ? rollupParts(doc, ok.lines, ok.columns.findIndex((c) => c.key === "name"), props) : { parts: [], skipped: 0 }), [ok, doc, props]);
  const dfmReason = !docId ? "Requires a Thrivima server: the checks run on its geometry kernel." : !ok ? (csvReason ?? "The BOM is still being built.") : !rollup.parts.length ? "No part in this BOM is made in this document's Components." : null;
  const commands: Command[] = [
    {
      id: "bom.dfm", label: dfmOpen ? "Hide manufacturability" : "Check manufacturability", group: "view", icon: Factory, keywords: ["dfm", "manufacturability", "roll-up", "which parts fail"],
      description: "Checks every made part of the BOM against its process and lists a verdict per part (purchased, library and hardware parts are skipped)",
      enabled: () => !dfmReason, disabledReason: () => dfmReason, run: () => setDfmOpen((o) => !o),
    },
    { id: "edit.undo", label: "Undo", group: "edit", icon: Undo2, description: "Undoes the last change to the document", shortcut: "Mod+Z", enabled: () => !readOnly && session.canUndo(), run: () => session.undo() },
    { id: "edit.redo", label: "Redo", group: "edit", icon: Redo2, description: "Does the last undone change again", shortcut: "Mod+Shift+Z", keys: ["Mod+Y"], enabled: () => !readOnly && session.canRedo(), run: () => session.redo() },
    {
      id: "bom.createAssembly", label: "Create an assembly", group: "feature", icon: AssemblyGlyph, description: "Adds an Assembly tab to build the bill of materials from",
      enabled: () => !readOnly, disabledReason: () => roReason, run: createAssembly,
    },
    {
      id: "bom.column", label: "Show or hide a column", group: "view", icon: Columns3, description: "Shows or hides a column in the table and the CSV",
      params: { column: { type: "string", description: "Column key", enum: BOM_COLUMNS.map((c) => c.key).filter((k) => k !== "item") } },
      enabled: () => !readOnly, disabledReason: () => roReason,
      run: (args) => {
        const key = (args as { column?: unknown })?.column;
        if (typeof key === "string" && key !== "item") toggleColumn(key);
      },
    },
    {
      id: "bom.showAllColumns", label: "Show all columns", group: "view", icon: Eye, description: "Shows every column in the table and the CSV",
      enabled: () => !readOnly && hidden.length > 0, disabledReason: () => roReason ?? (hidden.length ? null : "Every column is showing"), run: () => setSettings({ hidden_columns: [] }),
    },
    {
      id: "bom.sort", label: "Sort the BOM", group: "view", icon: ArrowUpDown, description: "Sorts the table by a column, or puts it back in item order",
      params: {
        column: { type: "string", description: "Column key", enum: sortable },
        direction: { type: "string", description: "ascending, descending, or none for item order", enum: ["ascending", "descending", "none"] },
      },
      enabled: () => !sortReason, disabledReason: () => sortReason,
      run: (args) => {
        const a = args as { column?: string; direction?: string } | undefined;
        if (!a?.column || !sortable.includes(a.column)) return;
        sortBy(a.column, a.direction === "descending" ? -1 : a.direction === "none" ? null : 1);
      },
    },
    {
      id: "bom.currency", label: "Set the currency", group: "edit", icon: Coins, description: "Sets the currency the unit and extended costs are shown in",
      params: { currency: { type: "string", description: "ISO 4217 code", enum: [...CURRENCIES] } },
      enabled: () => !readOnly, disabledReason: () => roReason,
      run: (args) => {
        const c = (args as { currency?: string } | undefined)?.currency;
        if (c && (CURRENCIES as readonly string[]).includes(c)) setSettings({ currency: c });
      },
    },
    {
      id: "bom.setProperty", label: "Set a part property", group: "edit", icon: Pencil,
      description: "Sets a part's part number, name, description, material, vendor, unit cost, mass (kg), purchased flag or hardware flag",
      params: {
        part: { type: "string", description: "Part key, \"<Component tab id>:<part id>\"" },
        property: { type: "string", description: "Property", enum: ["part_number", "name", "description", "material", "vendor", "cost", "mass", "purchased", "hardware"] },
        value: { type: "string", description: "New value: a number for cost and mass (kg; empty mass uses the computed one), true or false for purchased and hardware (empty hardware goes by the part's name), a material name from the list" },
      },
      enabled: () => !readOnly, disabledReason: () => roReason,
      run: (args) => {
        const a = args as { part?: string; property?: string; value?: unknown } | undefined;
        if (!a?.part || !a.property) return;
        if (a.property === "material") return setMaterial(a.part, String(a.value ?? ""));
        if (a.property === "name") return setName(a.part, String(a.value ?? ""), !!lineOf(a.part) && isHardwareLine(lineOf(a.part)!));
        if (a.property === "hardware") return setHardware(a.part, a.value === true || a.value === "true" ? true : a.value === false || a.value === "false" ? false : null);
        if (NUMBER_CELLS.has(a.property)) {
          if (a.value === "" || a.value == null) return setProp(a.part, { [a.property]: null });
          const n = Number(a.value);
          if (!Number.isFinite(n)) return;
          return setProp(a.part, { [a.property]: n });
        }
        const v = a.property === "purchased" ? a.value === true || a.value === "true" : a.value;
        setProp(a.part, { [a.property]: v });
      },
    },
    {
      id: "bom.resetMass", label: "Use the computed mass", group: "edit", icon: RotateCcw, description: "Clears a part's entered mass, so it is its volume times its material's density again",
      params: { part: { type: "string", description: "Part key, \"<Component tab id>:<part id>\"" } },
      enabled: () => !readOnly, disabledReason: () => roReason,
      run: (args) => {
        const part = (args as { part?: string } | undefined)?.part;
        if (part) resetMass(part);
      },
    },
  ];
  useCommands("tab", commands, [readOnly, JSON.stringify(settings), JSON.stringify(props), asmId, docId, sortReason, ok, dfmOpen, dfmReason]);

  // ---------------------------------------------------------------- the grid: one focusable cell at a time
  const bodyRef = useRef<HTMLDivElement>(null);
  /** Row 0 is the header; line i is row i + 1. */
  const [focus, setFocus] = useState<[number, number]>([1, 0]);
  const [editing, setEditing] = useState<{ path: string; key: string; initial?: string } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  // Set once an edit is kept or dropped by a key, so the field's blur as it goes away does not keep it a second time.
  const settled = useRef(false);
  const [materialOpen, setMaterialOpen] = useState<string | null>(null);
  /** A sentence for the status bar after a key did nothing visible ("Quantities are counted from the assembly"). */
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);
  const size: GridSize = { rows: lines.length + 1, cols: cols.length };
  const fr = Math.min(focus[0], Math.max(0, size.rows - 1)), fc = Math.min(focus[1], Math.max(0, size.cols - 1));
  const cellEl = (r: number, c: number) => bodyRef.current?.querySelector<HTMLElement>(`[data-cell="${r}:${c}"]`);
  // Focus moves at once, not a frame later: keys typed in between would go to
  // the page and be lost (a fast "12.5" after Esc read "2.5"). The cell's <td>
  // stays the same element when its editor closes, so focus survives the
  // re-render; the frame-later call covers cells that are not in the page yet.
  const focusCell = (r: number, c: number) => {
    setFocus([r, c]);
    cellEl(r, c)?.focus();
    requestAnimationFrame(() => {
      const el = cellEl(r, c);
      if (el && !el.contains(document.activeElement)) el.focus();
    });
  };
  /** Keys typed onto a cell while its field is still opening, given to the field when it takes focus. */
  const typed = useRef<string | null>(null);
  const editable = (l: Line | undefined, key: string) => !!l && !readOnly && l.kind === "part" && cellKind(key) !== "computed";
  const whyNot = (l: Line | undefined, key: string) =>
    readOnly ? READ_ONLY : !l ? null : l.kind !== "part" ? "Sub-assembly rows add up their parts; edit the parts instead." : COMPUTED_CELL[key] ?? "This column is computed from the others.";

  const activate = (l: Line, key: string, initial?: string) => {
    const kind = cellKind(key);
    if (!editable(l, key)) return setNotice(whyNot(l, key));
    if (kind === "material") return setMaterialOpen(l.path);
    if (kind === "toggle") return setProp(l.key, { purchased: !l.purchased });
    if (kind === "type") {
      const on = !isHardwareLine(l);
      setNotice(on ? `${nameOf(l)} is hardware: purchased, named by its standard description.` : `${nameOf(l)} is a made part.`);
      return setHardware(l.key, on);
    }
    setEditError(null);
    settled.current = false;
    // Type-to-edit: what is typed before the field takes focus collects here (see onGridKey).
    typed.current = initial ?? null;
    setEditing({ path: l.path, key, initial });
  };
  const clearCell = (l: Line, key: string) => {
    if (!editable(l, key)) return setNotice(whyNot(l, key));
    const kind = cellKind(key);
    if (key === "name") setName(l.key, "", isHardwareLine(l));
    else if (kind === "text") setProp(l.key, { [key]: "" });
    else if (kind === "money") setProp(l.key, { cost: null });
    else if (kind === "mass") resetMass(l.key);
    else if (kind === "material") setMaterial(l.key, "");
    else if (kind === "toggle") setProp(l.key, { purchased: false });
    // Back to what the part's name says.
    else if (kind === "type") setHardware(l.key, null);
  };
  const onGridKey = (e: KeyboardEvent<HTMLTableElement>) => {
    const t = e.target as HTMLElement;
    // A field is opening from typed keys but has no focus yet: more typing belongs to it.
    if (typed.current != null && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !t.closest("input, textarea")) {
      e.preventDefault();
      typed.current += e.key;
      const input = bodyRef.current?.querySelector<HTMLInputElement>("td.is-editing input");
      if (input) input.focus();
      return;
    }
    // Fields own their keys; a checkbox or choice the mouse focused owns Space and Enter.
    if (editing || t.closest("input:not([type=checkbox]), textarea, [role=listbox]")) return;
    if (t.closest("input[type=checkbox], button") && (e.key === " " || e.key === "Enter")) return;
    const [r, c] = [fr, fc];
    const key = cols[c]?.key;
    if (!key) return;
    const l = r > 0 ? lines[r - 1] : undefined;
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const b = (cellEl(r, c) ?? t).getBoundingClientRect();
      const at = { x: Math.round(b.left + 8), y: Math.round(b.bottom) };
      return r === 0 ? headerMenu(key, at) : l && rowMenu(l, at);
    }
    const action = gridKey(e, [r, c], size);
    if (!action) return;
    e.preventDefault();
    if (action.type === "move") return focusCell(action.to[0], action.to[1]);
    if (r === 0) {
      // The header: Enter, F2 or Space sorts; typing does nothing.
      if (action.type === "activate" || (action.type === "edit" && action.initial == null)) {
        if (sortReason) setNotice(sortReason);
        else setSort(nextSort(sort, key));
      }
      return;
    }
    if (!l) return;
    if (action.type === "clear") return clearCell(l, key);
    const chooser = cellKind(key) === "toggle" || cellKind(key) === "material" || cellKind(key) === "type";
    if (action.type === "activate") return chooser ? activate(l, key) : undefined;
    if (action.initial != null && chooser) return;
    activate(l, key, action.initial);
  };
  /** Keeps a typed value; false when it is not one, so the field stays open and says why. */
  const commit = (l: Line, key: string, text: string): boolean => {
    const old = l.cells[colOf(key)];
    const kind = cellKind(key);
    if (kind === "money") {
      const n = parseNumber(text);
      if (Number.isNaN(n)) return setEditError(`"${text}" is not an amount. Type a number such as 12.50, or leave it empty.`), false;
      const prev = props[l.key]?.cost;
      const prevVal = prev == null || prev === "" ? null : Number(prev);
      if ((n ?? null) !== prevVal) setProp(l.key, { cost: n });
    } else if (kind === "mass") {
      const kg = parseMass(text);
      if (Number.isNaN(kg)) return setEditError(`"${text}" is not a mass. Type one such as 56.7 g or 1.2 kg, or leave it empty to compute it.`), false;
      if (kg == null) {
        if (massEntered(props[l.key])) resetMass(l.key);
      } else if (kg !== Number(props[l.key]?.mass ?? NaN)) setProp(l.key, { mass: kg });
    } else if (key === "name") {
      if (text.trim() !== String(old ?? "")) setName(l.key, text.trim(), isHardwareLine(l));
    } else if (text !== String(old ?? "")) {
      setProp(l.key, { [key]: text });
    }
    setEditError(null);
    setEditing(null);
    return true;
  };
  /** Drops the edit; `refocus` puts focus back on the cell (Esc), not after a click elsewhere. */
  const cancelEdit = (refocus: boolean) => {
    settled.current = true;
    typed.current = null;
    setEditing(null);
    setEditError(null);
    if (refocus) focusCell(fr, fc);
  };

  // ---------------------------------------------------------------- context menus (UX-B)
  const materialItems = (l: Line): MenuItem[] => {
    const current = String(l.cells[colOf("material")] ?? partMaterial(doc, l.key, props[l.key]).material);
    return [{ value: "", label: "No material" }, ...Object.keys(MATERIALS).map((m) => ({ value: m, label: m }))].map((m) => ({
      kind: "radio" as const, group: "material", value: m.value, label: m.label, checked: current === m.value, onSelect: () => setMaterial(l.key, m.value), ...offWhen(roReason),
    }));
  };
  const startEdit = (l: Line, key: string) => {
    const r = lines.findIndex((x) => x.path === l.path), c = colOf(key);
    if (r < 0 || c < 0) return;
    setFocus([r + 1, c]);
    activate(l, key);
  };
  const rowMenu = (l: Line, at: { x: number; y: number }) => {
    const p = props[l.key] ?? {};
    const part = l.kind === "part";
    const material = partMaterial(doc, l.key, p).material;
    const entered = part && massEntered(p);
    const computedKg = computedMass[l.key];
    const hw = isHardwareLine(l);
    const suggested: MenuItem[] = [];
    if (part && !readOnly && !material) suggested.push({ kind: "submenu", label: "Set material", icon: Boxes, items: materialItems(l) });
    if (part && !readOnly && !p.part_number && colOf("part_number") >= 0) suggested.push({ label: "Add a part number", icon: Hash, onSelect: () => startEdit(l, "part_number") });
    const massReason = roReason ?? (colOf("mass") >= 0 ? null : "The Mass column is hidden");
    openContextMenuAt(at.x, at.y, contextMenuItems({
      actions: [
        ...(suggested.length ? [{ kind: "label" as const, label: "Suggested" }, ...suggested, { kind: "separator" as const }] : []),
        part && material ? { kind: "submenu" as const, label: "Material", icon: Boxes, items: materialItems(l) } : null,
        part ? { label: hw ? "Mark as made part" : "Mark as hardware", icon: hw ? Shapes : Bolt, onSelect: () => setHardware(l.key, !hw), ...offWhen(roReason) } : null,
        part && p[HARDWARE_PROP] != null
          ? { label: "Type from the part's name", icon: RotateCcw, onSelect: () => setHardware(l.key, null), ...offWhen(roReason) }
          : null,
        // "Not purchased" rather than "made in-house", so it does not read like "Mark as made part" beside it.
        part ? { label: l.purchased ? "Mark as not purchased" : "Mark as purchased", icon: l.purchased ? Package : PackageCheck, onSelect: () => setProp(l.key, { purchased: !l.purchased }), ...offWhen(roReason) } : null,
        part ? { label: "Edit the description", icon: Pencil, onSelect: () => startEdit(l, "description"), ...offWhen(roReason ?? (colOf("description") >= 0 ? null : "The Description column is hidden")) } : null,
        entered
          ? { label: computedKg != null ? `Use the computed mass (${massText(computedKg)})` : "Clear the entered mass", icon: RotateCcw, onSelect: () => resetMass(l.key), ...offWhen(roReason) }
          : part ? { label: "Enter a mass", icon: PencilLine, onSelect: () => startEdit(l, "mass"), ...offWhen(massReason) } : null,
        { label: "Copy row", icon: ClipboardCopy, onSelect: () => copyText(l.cells.map((v) => v ?? "").join("\t")) },
        asmId ? { label: `Open ${asm?.name ?? "the assembly"}`, icon: AssemblyGlyph, onSelect: openAssembly } : null,
      ],
      standard: standardItems({ copyName: nameOf(l), help: () => openHelp("tool:bom") }),
    }));
  };
  const columnItems = (): MenuItem[] => [
    ...BOM_COLUMNS.filter((c) => c.key !== "item").map((c) => ({
      kind: "checkbox" as const, label: c.label ?? c.key, checked: !hidden.includes(c.key), onCheckedChange: () => toggleColumn(c.key), ...offWhen(roReason),
    })),
    { kind: "separator" as const },
    { label: "Show all columns", icon: Eye, onSelect: () => setSettings({ hidden_columns: [] }), ...offWhen(roReason ?? (hidden.length ? null : "Every column is showing")) },
  ];
  const headerMenu = (key: string, at: { x: number; y: number }) => {
    const sorted = sort?.key === key ? sort.dir : 0;
    openContextMenuAt(at.x, at.y, contextMenuItems({
      actions: [
        { label: "Sort ascending", icon: ArrowUpNarrowWide, onSelect: () => sortBy(key, 1), ...offWhen(sortReason ?? (sorted === 1 ? "Already sorted this way" : null)) },
        { label: "Sort descending", icon: ArrowDownNarrowWide, onSelect: () => sortBy(key, -1), ...offWhen(sortReason ?? (sorted === -1 ? "Already sorted this way" : null)) },
        { label: "Item order", icon: ListRestart, onSelect: () => setSort(null), ...offWhen(sort ? null : "The table is in item order") },
        { kind: "separator" },
        { label: `Hide ${COLUMN_LABEL[key] ?? key}`, icon: EyeOff, onSelect: () => toggleColumn(key), ...offWhen(key === "item" ? "The item number always shows" : roReason) },
        { kind: "submenu", label: "Columns", icon: Columns3, items: columnItems() },
        { label: "Copy column", icon: ClipboardCopy, onSelect: () => copyText(lines.map((l) => l.cells[colOf(key)] ?? "").join("\n")) },
      ],
      standard: standardItems({ help: () => openHelp("tool:bom") }),
    }));
  };

  const partCount = ok ? ok.lines.filter((l) => l.kind === "part").reduce((n, l) => n + (l.total_quantity || l.quantity || 0), 0) : 0;
  const hardwareCount = ok ? ok.lines.filter(isHardwareLine).reduce((n, l) => n + (l.total_quantity || l.quantity || 0), 0) : 0;

  // AI Assistant surface for Bill of Materials (BOM) tabs.
  const bomLive = useRef({ doc, tab, ok, lines, props, settings, currency, readOnly, docId, branch, session, setDfmOpen, colOf, nameOf, partCount });
  bomLive.current = { doc, tab, ok, lines, props, settings, currency, readOnly, docId, branch, session, setDfmOpen, colOf, nameOf, partCount };
  const bomLineCount = ok?.lines.length ?? 0;
  const bomAgentSurface = useMemo(() => {
    const h: BomSurfaceHost = {
      tabId,
      tabName: () => bomLive.current.tab?.name ?? "Bill of materials",
      doc: () => bomLive.current.doc,
      apply: (op, label) => bomLive.current.session.apply(op, label ? { label } : undefined),
      undo: () => bomLive.current.session.undo(),
      readOnlyReason: () => (bomLive.current.readOnly ? READ_ONLY : null),
      regenTab: async (t, cfg) => {
        const cur = bomLive.current;
        if (!cur.docId) return { bodies: [], features: {}, planes: {}, offline: true };
        return serverRegen(cur.docId, cur.branch).regen(cur.doc, t, null, cfg);
      },
      bomSnapshot: () => {
        const cur = bomLive.current;
        return {
          settings: cur.settings,
          currency: cur.currency,
          lines: cur.ok ? bomJson(cur.ok) : [],
        };
      },
      nextId: () => Math.random().toString(36).slice(2, 10),
      onToggleDfm: () => bomLive.current.setDfmOpen((o) => !o),
      mentions: () => {
        const cur = bomLive.current;
        return (cur.ok?.lines ?? []).slice(0, 80).map((l) => ({
          ref: `bom:${l.key}`,
          label: cur.nameOf(l),
          kind: l.kind === "assembly" ? "Sub-assembly" : isHardwareLine(l) ? "Hardware" : "Part",
          group: "BOM items",
          detail: `Qty ${l.total_quantity || l.quantity || 1}`,
        }));
      },
      stats: () => ({
        items: bomLive.current.ok?.lines.length ?? 0,
        totalQty: bomLive.current.partCount,
        currency: bomLive.current.currency,
      }),
    };
    return bomSurface(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, bomLineCount, partCount, currency, readOnly]);
  useAgentSurfacePanel(bomAgentSurface, [tabId, bomLineCount, partCount, currency, readOnly], {
    description: "Open the BOM Assistant: assign part numbers, materials, vendors, unit costs, summarize mass/cost, or place BOM tables on drawings",
  });

  // ---------------------------------------------------------------- empty state: nothing to list yet
  if (!assemblies.length) {
    return (
      <div className="bom-page dt-bom dt-bom-empty">
        <EmptyState icon={BomGlyph} title={phrase("No assembly to list yet")}
          description={readOnly
            ? "A bill of materials lists the parts of an assembly in this document. Someone who can edit the document needs to create one."
            : "A bill of materials lists the parts of an assembly in this document. Create one, insert parts into it, and they appear here."}
          primary={readOnly ? undefined : { label: "Create an assembly", icon: AssemblyGlyph, onClick: createAssembly }} />
        {/* A weldment's cut list needs no assembly (R6). */}
        <CutListSection doc={doc} docId={docId} branch={branch} />
        <VoiceLauncher drawing={false} ptt={false} />
      </div>
    );
  }

  // ---------------------------------------------------------------- toolbar, cells and status
  const field = (id: string, label: string, control: ReactNode) => (
    <div className="dt-bom-field"><span id={`${tabId}-${id}`}>{label}</span>{control}</div>
  );
  const groups: ToolbarGroup[] = [
    {
      id: "source", label: "Source", items: [{
        id: "assembly", label: "Assembly", kind: "custom", priority: 1, render: () => field("asm", "Assembly",
          <Select size={28} aria-labelledby={`${tabId}-asm`} value={asmId ?? ""} disabled={readOnly} options={assemblies.map((a) => ({ value: a.id, label: a.name, icon: AssemblyGlyph }))} onValueChange={(v) => setSettings({ assembly: v })} />),
      }],
    },
    {
      id: "view", label: "View", items: [
        {
          id: "structure", label: "View", kind: "custom", priority: 1, render: () => field("view", "View",
            <Select size={28} aria-labelledby={`${tabId}-view`} value={settings.view ?? "flattened"} disabled={readOnly} onValueChange={(v) => setSettings({ view: v })}
              options={[{ value: "flattened", label: "Flattened" }, { value: "structured", label: "Structured" }, { value: "parts_only", label: "Parts only" }, { value: "top_level", label: "Top level" }]} />),
        },
        {
          id: "flatten", label: "Flatten", icon: Layers, priority: 2, kind: "button",
          description: "Flatten sub-assemblies: list every part once with its total quantity. Off shows the tree, with quantities per sub-assembly.",
          pressed: (settings.view ?? "flattened") === "parts_only" || (settings.view ?? "flattened") === "flattened",
          ...offWhen(readOnly ? READ_ONLY : hasSubassemblies ? null : "The assembly has no sub-assemblies"),
          onClick: () => setSettings({ view: (settings.view ?? "flattened") === "structured" || settings.view === "top_level" ? "parts_only" : "structured" }),
        },
        {
          id: "filter", label: "Show", kind: "custom", priority: 2, render: () => field("show", "Show",
            <Select size={28} aria-labelledby={`${tabId}-show`} value={settings.filter ?? "all"} disabled={readOnly} onValueChange={(v) => setSettings({ filter: v })}
              options={FILTERS.map((f) => ({ value: f.value, label: f.label, icon: f.value === "hardware" ? Bolt : undefined }))} />),
        },
        {
          id: "currency", label: "Currency", kind: "custom", priority: 3, render: () => field("cur", "Currency",
            <Select size={28} aria-labelledby={`${tabId}-cur`} value={currency} disabled={readOnly} className="dt-bom-currency" onValueChange={(v) => setSettings({ currency: v })}
              options={CURRENCIES.map((c) => ({ value: c, label: `${c} ${currencySymbol(c)}` }))} />),
        },
      ],
    },
    {
      id: "check", label: "Check", items: [{
        id: "dfm", label: "Check manufacturability", icon: Factory, priority: 2, pressed: dfmOpen, onClick: () => setDfmOpen((o) => !o),
        description: "A verdict per made part: checked against its process by its Component", ...offWhen(dfmReason),
      }],
    },
    {
      id: "columns", label: "Columns", items: [{
        id: "columns", label: hidden.length ? `Columns (${plural(hidden.length, "hidden", "hidden")})` : "Columns", icon: Columns3, kind: "menu", priority: 2,
        description: "Show or hide columns in the table and the CSV", items: columnItems(),
      }],
    },
  ];
  const isComputed = (l: Line) => l.kind === "part" && !massEntered(props[l.key]) && computedMass[l.key] != null;
  const computedCount = ok ? ok.lines.filter(isComputed).length : 0;
  const enteredCount = ok ? ok.lines.filter((l) => l.kind === "part" && massEntered(props[l.key])).length : 0;

  const massCell = (l: Line | null, kg: number): ReactNode => {
    if (!kg) return "";
    if (!l || l.kind !== "part") return massText(kg);
    const vol = volumes[l.key];
    const m = partMaterial(doc, l.key, propsFor(l.key));
    if (isComputed(l)) {
      return (
        <span className="dt-bom-mass dt-bom-computed" title={`Computed: ${((vol ?? 0) / 1000).toFixed(1)} cm³ of ${m.material} at ${m.density} g/cm³. Type a mass to override it.`}>
          <Calculator size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-bom-mass-glyph" />
          {massText(kg)}<span className="ui-sr-only"> (computed)</span>
        </span>
      );
    }
    const computedKg = computedMass[l.key];
    return (
      <span className="dt-bom-mass dt-bom-entered" title={computedKg != null ? `Entered. Computed from the volume it would be ${massText(computedKg)}.` : "Entered"}>
        {computedKg != null && !readOnly && (
          <IconButton className="dt-bom-reset" icon={RotateCcw} size={24} tabIndex={-1} label={`Use the computed mass of ${nameOf(l)}, ${massText(computedKg)}`}
            onClick={(e) => { e.stopPropagation(); resetMass(l.key); }} />
        )}
        <PencilLine size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-bom-mass-glyph" />
        {massText(kg)}<span className="ui-sr-only"> (entered)</span>
      </span>
    );
  };
  /** A part's colour: the one its Component gave it, else its file's (imports). */
  const colourOf = (l: Line): number[] | undefined => {
    const parsed = splitPartKey(l.key);
    if (parsed.linked || parsed.path || !parsed.tab) return undefined;
    const kind = doc.tabs[parsed.tab]?.kind;
    const own = kind?.type === "part_studio" ? partsMap(kind as PartStudio)[parsed.part]?.color : undefined;
    return own ?? fileColors[`${parsed.tab}:${parsed.part}`];
  };
  const display = (l: Line | null, key: string, v: string | number | null): ReactNode => {
    if (v == null || v === "") return "";
    if (key === "type" && l?.kind === "part") {
      return isHardwareLine(l) ? <Badge icon={Bolt} variant="outline" className="dt-bom-type">{phrase("Hardware")}</Badge> : <span className="dt-bom-type-part">{phrase("Part")}</span>;
    }
    if (key === "name" && l?.kind === "part") {
      const rgb = colourOf(l);
      const hw = isHardwareLine(l);
      const original = typeof l.properties?.original === "string" ? l.properties.original : null;
      if (rgb || hw) {
        return (
          <span className="dt-bom-named" title={hw ? (original ? `Hardware. In the file: ${original}` : "Hardware") : undefined}>
            {rgb && <span className="dt-bom-swatch" style={{ background: `rgb(${rgb.map((x) => Math.round(x * 255)).join(" ")})` }} aria-hidden="true" />}
            {hw && <Bolt size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-bom-hw-glyph" />}
            {hw && <span className="ui-sr-only">{phrase("Hardware:")} </span>}
            {v}
          </span>
        );
      }
    }
    if (key === "cost" || key === "ext_cost") return typeof v === "number" ? formatMoney(v, currency) : v;
    if (key === "mass") return massCell(l, Number(v));
    return typeof v === "number" ? new Intl.NumberFormat().format(v) : v;
  };
  const editorValue = (l: Line, key: string, v: string | number | null) => {
    if (key === "mass") return massEntered(props[l.key]) ? massText(Number(props[l.key]?.mass)) : "";
    if (key === "cost") {
      const stored = props[l.key]?.cost;
      if (stored != null && stored !== "") return String(stored);
      return v != null && v !== "" && Number(v) !== 0 ? String(v) : "";
    }
    return v == null ? "" : String(v);
  };

  const renderCell = (l: Line, r: number, c: { key: string; label: string; numeric: boolean }, k: number) => {
    const v = l.cells[k];
    const numeric = isNumeric(c.key, c.numeric);
    const name = nameOf(l);
    const kind = cellKind(c.key);
    const can = editable(l, c.key);
    const active = fr === r && fc === k;
    const base = {
      role: "gridcell",
      "aria-colindex": k + 1,
      "data-cell": `${r}:${k}`,
      "data-col": c.key,
      "aria-readonly": can ? undefined : true,
      tabIndex: active && !editing ? 0 : -1,
      onFocus: () => setFocus([r, k]),
      onContextMenu: (e: React.MouseEvent) => {
        e.preventDefault();
        setFocus([r, k]);
        rowMenu(l, { x: e.clientX, y: e.clientY });
      },
    } as const;
    const cls = (...extra: (string | false)[]) => [numeric && "num", c.key === "item" && "dt-bom-item", can && "is-editable", ...extra].filter(Boolean).join(" ") || undefined;
    if (editing && editing.path === l.path && editing.key === c.key) {
      const keep = (how: "down" | "up" | "next" | "previous", value: string) => {
        if (!commit(l, c.key, value)) return;
        settled.current = true;
        typed.current = null;
        const to = afterCommit([r, k], how, size);
        focusCell(to[0], to[1]);
      };
      return (
        <td key={c.key} {...base} tabIndex={-1} className={cls("is-editing")}>
          {/* The value stays in the flow, unseen, so the column keeps its width and nothing shifts while the field floats over it. */}
          <span className="dt-bom-ghost" aria-hidden="true">{display(l, c.key, v)}</span>
          <Input size={24} autoFocus className="dt-bom-editor" aria-label={`${c.label} of ${name}`} invalid={!!editError} aria-describedby={editError ? `${hintId}-err` : undefined}
            defaultValue={editing.initial ?? editorValue(l, c.key, v)} inputClassName={numeric ? "num" : undefined}
            prefix={kind === "money" ? <span className="dt-bom-affix" aria-hidden="true">{currencySymbol(currency)}</span> : undefined}
            placeholder={kind === "mass" ? (isComputed(l) ? `${massText(computedMass[l.key])} computed` : "e.g. 56.7 g") : undefined}
            onFocus={(e) => {
              const input = e.currentTarget;
              if (typed.current != null) {
                input.value = typed.current;
                typed.current = null;
              }
              if (editing.initial == null) input.select();
              else input.setSelectionRange(input.value.length, input.value.length);
            }}
            onBlur={(e) => {
              // Focus went elsewhere: keep a valid value and leave focus where the person put it.
              if (settled.current) return;
              if (!commit(l, c.key, e.currentTarget.value)) cancelEdit(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                cancelEdit(true);
              } else if (e.key === "Enter") {
                e.preventDefault();
                keep(e.shiftKey ? "up" : "down", e.currentTarget.value);
              } else if (e.key === "Tab") {
                e.preventDefault();
                keep(e.shiftKey ? "previous" : "next", e.currentTarget.value);
              }
            }} />
        </td>
      );
    }
    if (kind === "toggle" && l.kind === "part") {
      return (
        <td key={c.key} {...base} className={cls("dt-bom-check")}>
          <Checkbox checked={Boolean(l.purchased ?? props[l.key]?.purchased)} disabled={readOnly} hideLabel label={`Purchased: ${name}`} tabIndex={-1}
            onCheckedChange={(on) => { setProp(l.key, { purchased: on }); focusCell(r, k); }} />
        </td>
      );
    }
    if (kind === "material" && l.kind === "part") {
      return (
        <td key={c.key} {...base} className={cls()}>
          <Select size={24} aria-label={`Material of ${name}`} value={String(v ?? "")} disabled={readOnly} className="dt-bom-select"
            open={materialOpen === l.path} onOpenChange={(o) => { setMaterialOpen(o ? l.path : null); if (!o) focusCell(r, k); }}
            ref={(el) => { if (el) el.tabIndex = -1; }}
            options={[{ value: "", label: "No material" }, ...Object.keys(MATERIALS).map((m) => ({ value: m, label: m }))]}
            onValueChange={(m) => setMaterial(l.key, m)} />
        </td>
      );
    }
    return (
      <td key={c.key} {...base} className={cls()} style={c.key === "name" && l.level ? { paddingLeft: `calc(var(--sp-3) + ${l.level * 14}px)` } : undefined}
        onDoubleClick={() => (can ? activate(l, c.key) : setNotice(whyNot(l, c.key)))}>
        {c.key === "name" && structured && l.kind === "assembly" && (
          <IconButton className="dt-bom-disclosure" size={24} icon={ChevronRight} label={`${collapsed.has(l.path) ? "Open" : "Close"} ${String(v ?? "sub-assembly")}`}
            aria-expanded={!collapsed.has(l.path)} onClick={(e) => { e.stopPropagation(); toggleCollapsed(l.path); }} />
        )}
        {display(l, c.key, v)}
      </td>
    );
  };

  const sortIcon = (key: string) => (sort?.key === key ? (sort.dir === 1 ? ArrowUp : ArrowDown) : ArrowUpDown);
  const statusLeft = editError ?? notice;
  const filterInfo = FILTERS.find((f) => f.value === (settings.filter ?? "all")) ?? FILTERS[0];
  return (
    <StudioLayout
      className="bom-page dt-bom"
      toolbar={<Toolbar aria-label={phrase("Bill of materials tools")} persistKey="bom" groups={groups} />}
      canvas={
        <>
        <div className="dt-bom-body" ref={bodyRef}>
          {bom && "error" in bom && <p className="dt-bom-error" role="alert">{friendlyError(new Error(bom.error))}</p>}
          {ok && !ok.lines.length && (
            instances.length && filterInfo.value !== "all" ? (
              <EmptyState icon={filterInfo.value === "hardware" ? Bolt : BomGlyph} title={`No ${filterInfo.none}`}
                description={`${asm?.name ?? "The assembly"} has parts, but none ${filterInfo.why}.`}
                primary={readOnly ? undefined : { label: "Show all parts", icon: Eye, onClick: () => setSettings({ filter: "all" }) }} />
            ) : (
              <EmptyState icon={AssemblyGlyph} title={`${asm?.name ?? "The assembly"} has no parts yet`} description="Insert parts into the assembly and they are listed here with their quantities, materials and masses."
                primary={{ label: `Insert parts into ${asm?.name ?? "the assembly"}`, icon: AssemblyGlyph, onClick: openAssembly }} />
            )
          )}
          {ok && ok.lines.length > 0 && (
            <>
              <p id={hintId} className="ui-sr-only">
                Arrow keys move between cells. Enter, F2 or typing edits a cell; Escape cancels and Enter keeps it. Space toggles Purchased, opens Material, or switches Type between Part and Hardware. Delete clears a cell. On a column header, Enter sorts and Shift+F10 opens its menu.
              </p>
              <Table flush className="bom-table" wrapClassName="dt-bom-scroll" role="grid" aria-label={phrase("Bill of materials")} aria-describedby={hintId}
                aria-rowcount={lines.length + 2} aria-colcount={cols.length} aria-readonly={readOnly || undefined} onKeyDown={onGridKey}>
                <thead>
                  <tr aria-rowindex={1}>
                    {cols.map((c, k) => {
                      const Icon = sortIcon(c.key);
                      const sorted = sort?.key === c.key;
                      return (
                        <th key={c.key} scope="col" role="columnheader" aria-colindex={k + 1} data-cell={`0:${k}`} data-col={c.key}
                          className={[isNumeric(c.key, c.numeric) && "num", "dt-bom-th", sorted && "is-sorted", sortReason && "is-unsortable"].filter(Boolean).join(" ")}
                          tabIndex={fr === 0 && fc === k && !editing ? 0 : -1}
                          aria-sort={sorted ? (sort.dir === 1 ? "ascending" : "descending") : undefined}
                          title={sortReason ?? `Sort by ${c.label}`}
                          onFocus={() => setFocus([0, k])}
                          onClick={() => (sortReason ? setNotice(sortReason) : setSort(nextSort(sort, c.key)))}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setFocus([0, k]);
                            headerMenu(c.key, { x: e.clientX, y: e.clientY });
                          }}>
                          <span className="dt-bom-th-in">
                            <span>{c.label}</span>
                            <Icon size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-bom-sort" />
                          </span>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={l.path} aria-rowindex={i + 2} aria-selected={fr === i + 1} className={l.kind === "part" ? undefined : "dt-bom-group"}>
                      {cols.map((c, k) => renderCell(l, i + 1, c, k))}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr aria-rowindex={lines.length + 2}>
                    {cols.map((c, k) => (
                      <td key={c.key} role="gridcell" aria-colindex={k + 1} aria-readonly className={[isNumeric(c.key, c.numeric) && "num", c.key === "item" && "dt-bom-item"].filter(Boolean).join(" ") || undefined}>
                        {c.key === "item" ? "Total" : ok.totals[c.key] != null ? display(null, c.key, Number(ok.totals[c.key].toFixed(4))) : ""}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              </Table>
            </>
          )}
          {!!ok?.warnings?.length && <p className="dt-bom-note">{ok.warnings.join(" · ")}</p>}
          <CutListSection doc={doc} docId={docId} branch={branch} />
          {dfmOpen && docId && <Suspense fallback={null}><DfmRollup doc={doc} docId={docId} branch={branch} parts={rollup.parts} skipped={rollup.skipped} /></Suspense>}
        </div>
        <VoiceLauncher drawing={false} ptt={false} />
        </>
      }
      status={
        <StatusBar
          aria-label={phrase("Bill of materials status")}
          left={
            <StatusItem live tone={editError ? "danger" : notice ? "warning" : undefined}>
              {statusLeft ? <span id={editError ? `${hintId}-err` : undefined}>{statusLeft}</span>
                : ok ? `${plural(ok.lines.length, "line", "lines")} · ${plural(partCount, "part", "parts")}${hardwareCount ? ` (${hardwareCount} hardware)` : ""}${sort ? ` · sorted by ${COLUMN_LABEL[sort.key] ?? sort.key}` : ""}`
                  : bom && "error" in bom ? "The BOM could not be built" : "Building the BOM…"}
            </StatusItem>
          }
          right={
            <>
              {volumeNote && <StatusItem tone="warning">{volumeNote}</StatusItem>}
              {computedCount > 0 && (
                <StatusItem icon={Calculator} title={phrase("A part's mass is its volume times its material's density, unless you type one")}>
                  {`${plural(computedCount, "mass", "masses")} from volume × density`}
                </StatusItem>
              )}
              {enteredCount > 0 && (
                <StatusItem icon={PencilLine} title={phrase("Masses typed in. Delete a mass cell, or use its menu, to compute it again.")}>
                  {`${enteredCount} entered`}
                </StatusItem>
              )}
            </>
          }
        />
      }
    />
  );
}
