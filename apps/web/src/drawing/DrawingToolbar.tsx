/**
 * The Drawing tab's toolbar on the shared Toolbar (DT-1): grouped tools that
 * collapse instead of scrolling, and Radix menus that are portalled, so
 * nothing is clipped. The zoom controls sit at the end and never collapse.
 * Exports are the tab's export commands, listed by the header Export menu
 * (C6, D-17).
 */
import { phrase } from "../i18n";
import { AlignVerticalSpaceAround, ClipboardCheck, Crop, Scissors, ListOrdered, Maximize, RulerDimensionLine, TableProperties, Type, WandSparkles, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useState } from "react";
import type { RegenResult } from "../partstudio/regen";
import { effectiveShortcut, Menu, Toolbar, ToolbarButton, useKeymap, type MenuItem, type ToolbarGroup, type ToolbarItem } from "../ui";
import { AssemblyTab, Part } from "../ui/icons/cad/core";
import { offWhen } from "../tabs/offWhen";
import { AlignedSection, Balloon, DatumSymbol, DetailView, GdtFrame, HoleCallout, ProjectedView, SectionView, StandardViews, SteppedSection, SurfaceFinish } from "./icons";
import type { SourceRef, Tool } from "./model";
import { MAX_ZOOM, MIN_ZOOM, PX_PER_MM, type SheetViewApi } from "./SheetCanvas";

export const TOOLS: { tool: Exclude<Tool, "select">; label: string; shortcut?: string; description: string }[] = [
  { tool: "projected", label: "Projected", description: "Unfold a view beside the selected one" },
  { tool: "auxiliary", label: "Auxiliary", description: "A view looking square onto a slanted face: pick the edge it shows as a line, then where the view goes" },
  { tool: "section", label: "Section", description: "Cut a view along a line" },
  { tool: "stepped_section", label: "Stepped section", description: "Cut a view along a line that jogs across to pass through several features" },
  { tool: "aligned_section", label: "Aligned section", description: "Cut along two arms through a centre; the second is revolved into the first" },
  { tool: "detail", label: "Detail", description: "Enlarge a circled region of a view; its properties make it a rectangle" },
  { tool: "crop", label: "Crop", description: "Keep only a region of a view: click two corners for a rectangle, or the corners of an outline" },
  { tool: "broken_out", label: "Broken-out section", description: "Cut away a region of a view to a depth, so the inside shows hatched" },
  { tool: "dimension", label: "Dimension", shortcut: "D", description: "Dimension edges, circles and vertices" },
  { tool: "note", label: "Note", shortcut: "N", description: "A note; part properties fill {{fields}}" },
  { tool: "balloon", label: "Balloon", description: "An item number on a leader" },
  { tool: "gdt", label: "GD&T", description: "Feature control frame (ISO 1101, ASME Y14.5)" },
  { tool: "datum", label: "Datum", description: "Datum feature symbol" },
  { tool: "finish", label: "Surface finish", description: "Surface texture symbol" },
];

/** Each tool's glyph, shared with its command (UX-A) and the armed-tool chip. */
export const TOOL_ICONS = {
  projected: ProjectedView, auxiliary: ProjectedView, section: SectionView, stepped_section: SteppedSection, aligned_section: AlignedSection, detail: DetailView, crop: Crop, broken_out: Scissors, dimension: RulerDimensionLine, note: Type,
  balloon: Balloon, gdt: GdtFrame, datum: DatumSymbol, finish: SurfaceFinish,
} as const;

// 1 never overflows at 1024 px and wider; the rest collapse, least used first.
const PRIORITY: Partial<Record<Exclude<Tool, "select">, 1 | 2 | 3>> = { auxiliary: 3, dimension: 1, note: 1, projected: 1, section: 1, detail: 1, gdt: 1, datum: 1, balloon: 2, finish: 3, stepped_section: 3, aligned_section: 3, crop: 3, broken_out: 3 };

export interface DrawingToolbarProps {
  tool: Tool;
  onTool: (t: Tool) => void;
  /** Why editing tools are off (read-only access); null when they are on. */
  readOnlyReason: string | null;
  hasViews: boolean;
  autoDimensionReason: string | null;
  holeCalloutReason: string | null;
  bomTableReason: string | null;
  onAutoDimension: () => void;
  onHoleCallouts: () => void;
  /** A hole table (tags and a table of positions) for the selected view; off for the same reasons as hole callouts. */
  onHoleTable?: () => void;
  /** Inspection balloons for the sheet; why they are off, or null. */
  inspectionReason?: string | null;
  onInspection?: () => void;
  /** The part's 3D annotations (PMI) onto the sheet; why it is off, or null. */
  pmiReason?: string | null;
  onPmi?: () => void;
  /** Balloons for every part of the selected view; why they are off, or null. */
  autoBalloonReason?: string | null;
  onAutoBalloons?: () => void;
  /** Section on a model plane (SectionPlaneDialog); why it is off, or null. */
  sectionPlaneReason?: string | null;
  onSectionPlane?: () => void;
  onBomTable: () => void;
  /** R7-C: why the weldment cut-list table can't be inserted; null when it can. */
  cutListReason?: string | null;
  onCutList?: () => void;
  /** Why Arrange annotations is off; null when it is on. */
  arrangeReason?: string | null;
  onArrange?: () => void;
  /** Check drawing (ReviewPanel) is open. */
  checking?: boolean;
  onCheck?: () => void;
  partTabs: { id: string; name: string }[];
  /** Assembly tabs: their views show every instance where it is placed. */
  assemblyTabs?: { id: string; name: string; parts: number }[];
  /** Changes whenever a Component changes, so the parts are listed again. */
  partsVersion: string;
  docId: string;
  regenFor: (tab: string) => Promise<RegenResult>;
  /** `label` names the part in what the tab says afterwards ("Added standard views of Part 1"). */
  onStandardViews: (source: SourceRef, label?: string) => void;
  zoom: SheetViewApi;
}

export function DrawingToolbar(p: DrawingToolbarProps) {
  // Tooltips show the user's own keys (Preferences, Keyboard shortcuts).
  useKeymap();
  const toolItem = (t: (typeof TOOLS)[number], disabledReason: string | null): ToolbarItem => ({
    id: `tool-${t.tool}`,
    label: t.label,
    icon: TOOL_ICONS[t.tool],
    shortcut: effectiveShortcut(`drawing.tool.${t.tool}`, t.shortcut),
    description: t.description,
    priority: PRIORITY[t.tool] ?? 2,
    pressed: p.tool === t.tool,
    ...offWhen(disabledReason),
    onClick: () => p.onTool(p.tool === t.tool ? "select" : t.tool),
  });
  const byTool = Object.fromEntries(TOOLS.map((t) => [t.tool, t])) as Record<Exclude<Tool, "select">, (typeof TOOLS)[number]>;
  const needsViews = p.readOnlyReason ?? (p.hasViews ? null : "Insert standard views first");

  const groups: ToolbarGroup[] = [
    {
      id: "views",
      label: "Views",
      items: [
        {
          id: "standard-views",
          label: "Standard views",
          icon: StandardViews,
          priority: 1,
          // The way into a drawing, like Sketch in the Component: its label goes last.
          keepLabel: true,
          kind: "custom",
          render: (compact) => <StandardViewsMenu {...p} compact={compact} />,
        },
        toolItem(byTool.projected, needsViews),
        toolItem(byTool.auxiliary, needsViews),
        toolItem(byTool.section, needsViews),
        {
          id: "section-plane",
          label: "Section on plane",
          icon: SectionView,
          priority: 2,
          description: "Cut the selected view on a plane of the part (through its centre, or a datum plane), so the section follows the model",
          ...offWhen(p.onSectionPlane ? (p.sectionPlaneReason ?? null) : "Not available here"),
          onClick: () => p.onSectionPlane?.(),
        },
        toolItem(byTool.stepped_section, needsViews),
        toolItem(byTool.aligned_section, needsViews),
        toolItem(byTool.detail, needsViews),
        toolItem(byTool.crop, needsViews),
        toolItem(byTool.broken_out, needsViews),
      ],
    },
    {
      id: "dimensions",
      label: "Dimensions",
      items: [
        toolItem(byTool.dimension, p.readOnlyReason),
        {
          id: "auto-dimension",
          label: "Auto-dimension",
          icon: WandSparkles,
          priority: 1,
          description: "Overall sizes, hole diameters and centre marks for the selected view",
          ...offWhen(p.autoDimensionReason),
          onClick: p.onAutoDimension,
        },
        {
          id: "hole-callouts",
          label: "Hole callouts",
          icon: HoleCallout,
          priority: 2,
          description: "Size, fit, depth and counterbore from the hole features",
          ...offWhen(p.holeCalloutReason),
          onClick: p.onHoleCallouts,
        },
        {
          id: "hole-table",
          label: "Hole table",
          icon: TableProperties,
          priority: 2,
          description: "Tags every hole the selected view looks down (A1, A2…) and lists its position and size in a table",
          ...offWhen(p.onHoleTable ? p.holeCalloutReason : "Not available here"),
          onClick: () => p.onHoleTable?.(),
        },
        {
          id: "arrange",
          label: "Arrange annotations",
          icon: AlignVerticalSpaceAround,
          priority: 2,
          description: "Moves annotations that overlap each other, a view or the title block to the nearest clear spot",
          ...offWhen(p.arrangeReason ?? null),
          onClick: () => p.onArrange?.(),
        },
      ],
    },
    {
      id: "annotations",
      label: "Annotations",
      items: [
        toolItem(byTool.note, p.readOnlyReason),
        toolItem(byTool.balloon, p.readOnlyReason),
        toolItem(byTool.gdt, p.readOnlyReason),
        toolItem(byTool.datum, p.readOnlyReason),
        toolItem(byTool.finish, p.readOnlyReason),
        {
          id: "auto-balloons",
          label: "Auto balloons",
          icon: Balloon,
          priority: 2,
          description: "A balloon on every part the selected view shows, numbered by the BOM's items, placed around the view",
          ...offWhen(p.onAutoBalloons ? (p.autoBalloonReason ?? null) : "Not available here"),
          onClick: () => p.onAutoBalloons?.(),
        },
        {
          id: "from-pmi",
          label: "From 3D annotations",
          icon: GdtFrame,
          priority: 2,
          description: "Places the part's 3D annotations (dimensions, GD&T, datums, finish, notes) on the views that show them, attached to the model",
          ...offWhen(p.onPmi ? (p.pmiReason ?? null) : "Not available here"),
          onClick: () => p.onPmi?.(),
        },
        {
          id: "inspection-balloons",
          label: "Inspection balloons",
          icon: Balloon,
          priority: 3,
          description: "Numbers every dimension, callout, GD&T frame and finish for first-article inspection; the report is in Export",
          ...offWhen(p.onInspection ? (p.inspectionReason ?? null) : "Not available here"),
          onClick: () => p.onInspection?.(),
        },
        {
          id: "bom-table",
          label: "BOM table",
          icon: TableProperties,
          priority: 3,
          description: "The bill of materials of the first assembly",
          ...offWhen(p.bomTableReason),
          onClick: p.onBomTable,
        },
        {
          id: "cut-list-table",
          label: "Cut list table",
          icon: ListOrdered,
          priority: 3,
          description: "The weldment cut list of the Component this sheet shows",
          ...offWhen(p.onCutList ? (p.cutListReason ?? null) : "Not available here"),
          onClick: () => p.onCutList?.(),
        },
      ],
    },
    {
      id: "check",
      label: "Check",
      items: [
        {
          id: "check-drawing",
          label: "Check drawing",
          icon: ClipboardCheck,
          priority: 1,
          keepLabel: true,
          pressed: !!p.checking,
          description: "Checks the sheet against ISO and ASME drawing rules and lists what to fix",
          ...offWhen(p.hasViews ? null : "Insert standard views first"),
          onClick: () => p.onCheck?.(),
        },
      ],
    },
  ];

  return (
    <Toolbar
      aria-label={phrase("Drawing tools")}
      persistKey="drawing"
      className="dt-toolbar"
      groups={groups}
      trailing={<ZoomControls zoom={p.zoom} />}
    />
  );
}

/** Zoom out, the zoom level with its menu, zoom in. */
function ZoomControls({ zoom }: { zoom: SheetViewApi }) {
  const level = (pct: number): MenuItem => ({
    kind: "radio",
    group: "zoom",
    value: String(pct),
    label: `${pct}%`,
    checked: zoom.percent === pct,
    onSelect: () => zoom.zoomTo((pct / 100) * PX_PER_MM),
  });
  const items = (): MenuItem[] => [
    { label: "Fit sheet", icon: Maximize, shortcut: "F", onSelect: () => zoom.fit() },
    { label: "Zoom in", icon: ZoomIn, shortcut: "Plus", onSelect: () => zoom.zoomBy(1.25) },
    { label: "Zoom out", icon: ZoomOut, shortcut: "Minus", onSelect: () => zoom.zoomBy(1 / 1.25) },
    { kind: "separator" },
    ...[25, 50, 100, 200, 400].map(level),
  ];
  const z = zoom.view?.zoom ?? PX_PER_MM;
  return (
    <>
      <ToolbarButton label="Zoom out" icon={ZoomOut} compact shortcut="Minus" stopKey="zoom-out" disabled={z <= MIN_ZOOM * 1.001} disabledReason="Zoomed out as far as it goes" onClick={() => zoom.zoomBy(1 / 1.25)} />
      <Menu
        trigger={<ToolbarButton label={`${zoom.percent}%`} caret className="dt-zoom-level num" stopKey="zoom-level" description="Zoom level. Wheel to zoom at the cursor; drag with the middle button or Space to pan." />}
        items={items}
        align="end"
        label="Zoom"
      />
      <ToolbarButton label="Zoom in" icon={ZoomIn} compact shortcut="Plus" stopKey="zoom-in" disabled={z >= MAX_ZOOM * 0.999} disabledReason="Zoomed in as far as it goes" onClick={() => zoom.zoomBy(1.25)} />
    </>
  );
}

type Bodies = { id: string; name?: string }[];

/**
 * Standard views of a part: one entry per Component and per part in it.
 * The parts are listed when the menu first opens, since that regenerates
 * each Component.
 */
function StandardViewsMenu({ compact, partTabs, assemblyTabs = [], partsVersion, docId, regenFor, onStandardViews, readOnlyReason }: DrawingToolbarProps & { compact: boolean }) {
  const [open, setOpen] = useState(false);
  const [lists, setLists] = useState<Record<string, Bodies | "loading" | "failed">>({});
  // A changed Component may have other parts: list them again on the next open.
  useEffect(() => setLists({}), [partsVersion]);
  useEffect(() => {
    if (!open) return;
    for (const t of partTabs) {
      if (lists[t.id] && lists[t.id] !== "failed") continue;
      setLists((l) => ({ ...l, [t.id]: "loading" }));
      regenFor(t.id).then(
        (r) => setLists((l) => ({ ...l, [t.id]: r.bodies.filter((b) => b.kind !== "surface") })),
        () => setLists((l) => ({ ...l, [t.id]: "failed" })),
      );
    }
    // Only opening the menu loads; the lists themselves are the cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const assemblies: MenuItem[] = assemblyTabs.length
    ? [
        ...(partTabs.length ? [{ kind: "separator" } as const] : []),
        { kind: "label", label: "Assemblies" },
        ...assemblyTabs.map((t): MenuItem => ({
          label: t.name, icon: AssemblyTab,
          ...offWhen(t.parts ? null : "The assembly has no parts yet. Insert a part in it first."),
          onSelect: () => onStandardViews({ document: docId, tab: t.id, part: null }, `the assembly ${t.name}`),
        })),
      ]
    : [];
  const items: MenuItem[] = partTabs.length || assemblyTabs.length
    ? [...partTabs.flatMap((t, i): MenuItem[] => {
        const list = lists[t.id];
        const parts: MenuItem[] =
          list === "loading" || list === undefined
            ? [{ label: "Finding parts…", disabled: true, disabledReason: "Regenerating the Component to list its parts.", onSelect: () => {} }]
            : list === "failed"
              ? [{ label: "Could not list the parts", disabled: true, disabledReason: "The Component did not regenerate. Open it to see why.", onSelect: () => {} }]
              : list.map((b) => ({ label: b.name ?? "Unnamed part", icon: Part, onSelect: () => onStandardViews({ document: docId, tab: t.id, part: b.id }, b.name ?? "the part") }));
        return [
          ...(i ? [{ kind: "separator" } as const] : []),
          { kind: "label", label: t.name },
          { label: "All parts", icon: StandardViews, onSelect: () => onStandardViews({ document: docId, tab: t.id, part: null }, `all parts of ${t.name}`) },
          ...parts,
        ];
      }), ...assemblies]
    : [{ label: "No Component yet", disabled: true, disabledReason: "Add a Component and model a part first.", onSelect: () => {} }];

  const button = (
    <ToolbarButton
      label="Standard views"
      icon={StandardViews}
      compact={compact}
      caret
      stopKey="standard-views"
      description="Front, top, side and isometric views of a part"
      {...offWhen(readOnlyReason)}
    />
  );
  if (readOnlyReason != null) return button;
  return <Menu trigger={button} items={items} open={open} onOpenChange={setOpen} label="Standard views" />;
}
